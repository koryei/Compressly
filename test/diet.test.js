import test from 'node:test';
import assert from 'node:assert';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyDiet, makeDiet, undoDiet } from '../src/diet.js';
import { changeSettings } from '../src/settings.js';
import { readLogs } from '../src/logs.js';
import { priceOf } from '../src/prices.js';

const made = [];
const temp = async () => made[made.push(await mkdtemp(join(tmpdir(), 'compressly-diet-'))) - 1];
test.after(() => Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true }))));
// Nothing here may reach the real home folder, even if the code under test has a bug.
process.env.HOME = await temp();
process.env.COMPRESSLY_HOME = await temp();

const NOW = Date.parse('2026-12-22T12:00:00Z');
const MODEL = 'claude-opus-5-6';

/** A moment on a day of December 2026, so a test's three days are its own. */
const at = (day, seconds = 0) => new Date(Date.UTC(2026, 11, day, 12, 0, seconds)).toISOString();

/** A SKILL.md with the fields a test cares about. */
const skillFile = ({ name, description = '', when, quiet = false } = {}) => [
  '---',
  ...(name ? [`name: ${name}`] : []),
  ...(description ? [`description: ${description}`] : []),
  ...(when ? [`when_to_use: ${when}`] : []),
  ...(quiet ? ['disable-model-invocation: true'] : []),
  '---',
  '',
  'Body that nothing here reads.',
  '',
].join('\n');

/** One logged answer. `context` is everything that went to the model; any other field is written as given. */
const answer = (id, when, { context = 20_000, parts = [], plain = false, output = 5, ...line } = {}) => ({
  type: 'assistant',
  timestamp: when,
  cwd: '/home/someone/work/shop',
  ...line,
  message: {
    id,
    model: MODEL,
    content: parts,
    // Plain input instead of a saved copy, so a test can work out the dollars by hand.
    usage: plain
      ? { input_tokens: context, cache_read_input_tokens: 0, output_tokens: output }
      : { input_tokens: 0, cache_read_input_tokens: context, output_tokens: output },
  },
});

const attaching = (when, attachment) => ({ type: 'attachment', timestamp: when, attachment });
/** A skill list as Claude Code logs it: the text that was sent, and how many names were in it. */
const listingPart = (when, content, count = 0) => attaching(when, {
  type: 'skill_listing',
  content,
  // Only the number of names is used; the names themselves are never read by anything here.
  ...(count ? { names: Array.from({ length: count }, (_, i) => `named-${i}`) } : {}),
});
const rulesPart = (when, files) => attaching(when, { type: 'instructions', files });
const mcpPart = (when, names, blocks) => attaching(when, { type: 'mcp_instructions_delta', addedNames: names, addedBlocks: blocks });
const toolsPart = (when, names, lines) => attaching(when, { type: 'deferred_tools_delta', addedNames: names, addedLines: lines });

const using = (id, when, skill) => answer(id, when, { parts: [{ type: 'tool_use', id: `use-${id}`, name: 'Skill', input: { skill } }] });
const result = (when, id, text) => ({
  type: 'user',
  timestamp: when,
  message: { content: [{ type: 'tool_result', tool_use_id: `use-${id}`, content: text }] },
});

/**
 * A temporary Claude Code setup: its skills, its settings file and the logs of a few days.
 * Every folder is temporary; only `env` says where they are.
 */
/** Skills a test writes are older than its logs unless it says otherwise, as a real library would be. */
const OLD = new Date(Date.UTC(2026, 10, 1, 12, 0, 0));

async function machine(t, { skills = {}, settings = null, logs = {}, inFolder = 'config' } = {}) {
  const parent = await temp();
  const config = join(parent, inFolder);
  await mkdir(join(config, 'skills'), { recursive: true });
  for (const [folder, given] of Object.entries(skills)) {
    // A skill is its text, or `{ text, at }` when a test wants one that is newer than the logs.
    const text = given === null || typeof given === 'string' ? given : given.text;
    const written = given === null || typeof given === 'string' ? OLD : (given.at ?? OLD);
    const file = join(config, 'skills', folder, 'SKILL.md');
    await mkdir(join(config, 'skills', folder), { recursive: true });
    if (text === null) continue;
    await writeFile(file, text);
    await utimes(file, written, written);
  }
  const settingsFile = join(config, 'settings.json');
  if (settings !== null) await writeFile(settingsFile, settings);
  for (const [name, lines] of Object.entries(logs)) {
    await mkdir(join(config, 'projects', name.split('/')[0]), { recursive: true });
    await writeFile(join(config, 'projects', name), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
  }
  const env = { CLAUDE_CONFIG_DIR: config, HOME: await temp(), COMPRESSLY_HOME: await temp() };
  return { config, env, settingsFile, read: () => readFile(settingsFile, 'utf8'), overrides: async () => JSON.parse(await readFile(settingsFile, 'utf8')).skillOverrides };
}

/** The list Claude Code would send, as it writes it: one line per skill, name then description, and a
 * last line break, which is what the sent size is counted from. */
const listingOf = (rows) => `${rows.map(([name, description]) => `- ${name}: ${description}`).join('\n')}\n`;

const namesIn = (listing) => listing.split('\n').filter((line) => line.startsWith('- ')).length;

/**
 * One conversation a day, so a period of three days can be built. `named` says how many names were in
 * the list that was sent; it is the number of lines unless a test needs it to differ.
 */
const dayLog = (day, { listing, named, rules, mcp, tools, context = 20_000, plain = false, skills: used = [] } = {}) => {
  const when = at(day);
  const lines = [];
  if (listing) lines.push(listingPart(when, listing, named ?? namesIn(listing)));
  if (rules) lines.push(rulesPart(when, rules));
  if (mcp) lines.push(mcpPart(when, mcp.names, mcp.blocks));
  if (tools) lines.push(toolsPart(when, tools.names, tools.lines));
  lines.push(answer(`a${day}`, when, { context, plain }));
  used.forEach((name, i) => lines.push(using(`u${day}-${i}`, when, name)));
  return lines;
};

/** Three days of logs, which is what hiding a skill needs. */
const threeDays = (options) => ({ 'shop/one.jsonl': dayLog(2, options), 'shop/two.jsonl': dayLog(3, options), 'shop/three.jsonl': dayLog(4, options) });

/**
 * Answers whose conversation grows by a known amount just after a tool result, so the log reader can
 * measure how many characters this person's logs really fit into a token. A result of 4,000 characters
 * followed by 2,000 more tokens of conversation is 2 characters a token, every time.
 */
const growingLog = (day, { steps = 22, chars = 4_000, growth = 2_000 } = {}) => {
  const when = at(day);
  const lines = [];
  let context = 1_000;
  for (let step = 0; step < steps; step++) {
    // Nothing written, so the whole growth comes from the result and the arithmetic stays exact.
    lines.push(answer(`g${step}`, when, { context, output: 0, parts: [{ type: 'tool_use', id: `use-${step}`, name: 'Bash', input: {} }] }));
    lines.push(result(when, String(step), 'x'.repeat(chars)));
    context += growth;
  }
  lines.push(answer('last', when, { context, output: 0 }));
  return lines;
};

// Two descriptions written to a length a person can check by hand: 400 characters of listing each.
const ALPHA = 'a'.repeat(390); // "- alpha: " and a line break make 400
const BETA = 'b'.repeat(392); // "- beta: " narrower by one, so one character more
const SAID = { alpha: ['alpha', ALPHA], beta: ['beta', BETA], gamma: ['gamma', 'g'.repeat(390)] };

const plainSkills = () => ({
  alpha: skillFile({ description: ALPHA }),
  beta: skillFile({ description: BETA }),
  gamma: skillFile({ description: 'g'.repeat(390) }),
});

test('the plan hides only skills the logs never show in use, and leaves the person their own choices', async (t) => {
  const { env, read } = await machine(t, {
    skills: { ...plainSkills(), delta: skillFile({ description: 'd', quiet: true }), epsilon: skillFile({ description: 'e' }), zeta: skillFile({ description: 'z' }) },
    settings: `${JSON.stringify({ skillOverrides: { epsilon: 'name-only' } }, null, 2)}\n`,
    logs: threeDays({ listing: listingOf(Object.values(SAID)), skills: ['gamma'] }),
  });
  const before = await read();
  const plan = await makeDiet({ now: NOW, env, keep: 'zeta' });

  assert.equal(plan.kind, 'diet');
  assert.equal(plan.mode, 'plan');
  assert.equal(plan.activeDays, 3);
  assert.equal(plan.skills.installed, 6);
  assert.equal(plan.skills.listed, 5, 'the skill that keeps itself out of the list is not listed either');
  assert.deepEqual(plan.skills.used, [{ name: 'gamma', times: 3 }], 'once on each of the three days');
  // Biggest description first; alpha and beta are the same size, so their names break the tie.
  assert.deepEqual(plan.skills.unused, [{ name: 'alpha', tokens: 100 }, { name: 'beta', tokens: 100 }]);
  assert.equal(await read(), before, 'showing the diet changes nothing');
});

// Ten skills whose entries are 400 characters each, so 100 tokens each and 1,000 on disk.
const TEN = Array.from({ length: 10 }, (_, i) => `skill-${String.fromCharCode(97 + i, 97 + i)}`);
const tenSkills = () => Object.fromEntries(TEN.map((name) => [name, skillFile({ description: 'd'.repeat(387) })]));
// What Claude Code sent: the same ten names, cut to 160 characters a line, which is 400 tokens in all.
const CUT = `${TEN.map((name) => `- ${name}: ${'x'.repeat(147)}`).join('\n')}\n`;
const KEEP_TWO = TEN.slice(0, 2).join(',');

test('the saving is what the list shrinks by, and nothing while what stays still fills it', async (t) => {
  const { env } = await machine(t, { skills: tenSkills(), settings: '{}\n', logs: threeDays({ listing: CUT, plain: true }) });

  // Hiding two of ten leaves eight entries of 100 tokens, which is more than the 400-token list can hold,
  // so the descriptions that were dropped simply come back: nothing is freed.
  const few = await makeDiet({ now: NOW, env, keep: TEN.slice(2).join(',') });
  assert.equal(few.skills.listed, 10);
  assert.equal(few.skills.unused.length, 2);
  assert.equal(few.skills.tokens, 400);
  assert.equal(few.skills.saves.tokens, 0, 'what stays still fills the cap');
  assert.equal(few.skills.saves.dollars, 0);

  // Hiding eight of ten leaves two entries of 100 tokens inside a list that holds 400: 200 come off.
  const almost = await makeDiet({ now: NOW, env, keep: KEEP_TWO });
  assert.equal(almost.skills.saves.tokens, 200);
  assert.ok(almost.skills.saves.tokens <= almost.skills.tokens, 'a saving is never more than the whole list');
  // Three requests, each sending the whole start as plain input at $4 a million: 200 tokens, three times.
  assert.equal(almost.skills.saves.dollars.toFixed(9), (3 * 200 * 4 / 1e6).toFixed(9));

  // The list named one skill that isn't on this computer, so that entry stays and keeps its room: 200 - 100.
  const wider = await machine(t, { skills: tenSkills(), logs: threeDays({ listing: CUT, named: 11, plain: true }) });
  const withUnseen = await makeDiet({ now: NOW, env: wider.env, keep: KEEP_TWO });
  assert.equal(withUnseen.skills.saves.tokens, 100, 'a skill we cannot see holds one entry of room');

  // A log from before Claude Code recorded how many names it sent: say so rather than guess.
  const older = await machine(t, { skills: tenSkills(), logs: threeDays({ listing: CUT, named: 0, plain: true }) });
  const unsure = await makeDiet({ now: NOW, env: older.env, keep: KEEP_TWO });
  assert.equal(unsure.skills.saves.tokens, 0);
  assert.equal(unsure.skills.saves.unknown, true);
  assert.equal(unsure.skills.saves.dollars, 0);
});

test('hide then undo gives the settings file back byte for byte, keeping the person own entries', async (t) => {
  const listed = listingOf(Object.values(SAID));
  // Odd on purpose: tabs, a trailing space, no last line break, and an override of the person's own.
  const settings = `{\n\t"model": "claude-opus-4-8", \n\t"skillOverrides": {\n\t\t"gamma": "on"\n\t},\n\t"env": {"A": "1"}\n}`;
  const { env, read, overrides } = await machine(t, { skills: plainSkills(), settings, logs: threeDays({ listing: listed, skills: ['gamma'] }) });
  const applied = await applyDiet({ now: NOW, env });
  assert.equal(applied.mode, 'apply');
  assert.equal(applied.changed, true);
  assert.deepEqual(applied.hidden.sort(), ['alpha', 'beta']);
  assert.equal(applied.applied, 2);
  assert.deepEqual(await overrides(), { gamma: 'on', alpha: 'user-invocable-only', beta: 'user-invocable-only' });

  const undone = await undoDiet({ env });
  assert.equal(undone.changed, true);
  assert.deepEqual(undone.hidden, ['alpha', 'beta']);
  assert.equal(undone.applied, 0);
  assert.equal(await read(), settings, 'their file comes back exactly as it was');

  const again = await undoDiet({ env });
  assert.equal(again.changed, false, 'nothing left to undo');
  assert.deepEqual(again.hidden, []);
  assert.equal(await read(), settings);
});

test('undo leaves a value the person changed after we set it', async (t) => {
  const { env, settingsFile, overrides } = await machine(t, { skills: plainSkills(), settings: '{}\n', logs: threeDays({ listing: listingOf(Object.values(SAID)), skills: ['gamma'] }) });
  await applyDiet({ now: NOW, env });
  // The person opens /skills and sets one of them to "off" themselves.
  await writeFile(settingsFile, `${JSON.stringify({ skillOverrides: { ...(await overrides()), alpha: 'off' } }, null, 2)}\n`);

  const undone = await undoDiet({ env });
  assert.deepEqual(undone.hidden, ['beta'], 'only the one still set to our value is taken back');
  assert.deepEqual(await overrides(), { alpha: 'off' }, 'their own choice stays');
});

test('hiding is refused, and nothing is written, when the logs are too short to judge by', async (t) => {
  const two = { 'shop/one.jsonl': dayLog(2, { listing: listingOf(Object.values(SAID)), skills: ['gamma'] }), 'shop/two.jsonl': dayLog(3, { listing: listingOf(Object.values(SAID)), skills: ['gamma'] }) };
  const { env, read } = await machine(t, { skills: plainSkills(), settings: '{\n  "model": "x"\n}\n', logs: two });
  const before = await read();
  await assert.rejects(() => applyDiet({ now: NOW, env }), /only 2 active days.*needs 3.*Nothing was changed/s);
  assert.equal(await read(), before, 'the settings file is untouched');

  const none = await machine(t, { skills: plainSkills(), settings: '{\n  "model": "x"\n}\n' });
  await assert.rejects(() => applyDiet({ now: NOW, env: none.env }), /no Claude Code sessions.*Nothing was changed/s);
  assert.equal(await none.read(), '{\n  "model": "x"\n}\n', 'and so is this one');
});

test('a skillOverrides that is not a list of skills is refused rather than overwritten', async (t) => {
  const odd = '{\n  "skillOverrides": "name-only"\n}\n';
  const { env, read } = await machine(t, { skills: plainSkills(), settings: odd, logs: threeDays({ listing: listingOf(Object.values(SAID)), skills: ['gamma'] }) });
  await assert.rejects(() => applyDiet({ now: NOW, env }), /"skillOverrides" part of .*isn't a list of skills, so nothing was changed/s);
  assert.equal(await read(), odd);
});

test('a run with nothing to hide changes nothing and leaves no note to chase', async (t) => {
  const settings = '{\n  "model": "claude-opus-4-8"\n}\n';
  const { env, read } = await machine(t, { skills: plainSkills(), settings, logs: threeDays({ listing: listingOf(Object.values(SAID)), skills: ['gamma'] }) });
  // Both skills the logs never show are kept by name, so there is nothing to hide at all.
  const applied = await applyDiet({ now: NOW, env, keep: 'alpha,beta' });
  assert.equal(applied.changed, false);
  assert.deepEqual(applied.hidden, []);
  assert.equal(applied.applied, 0);
  assert.equal(await read(), settings, 'not even an empty skillOverrides was written');

  const undone = await undoDiet({ env });
  assert.equal(undone.changed, false, 'and there is nothing for undo to put back');
  assert.equal(await read(), settings);
});

test('an empty skillOverrides is kept when it was the person own, and gone when it was ours', async (t) => {
  const listed = listingOf(Object.values(SAID));
  const theirs = '{\n  "skillOverrides": {}\n}\n';
  const own = await machine(t, { skills: plainSkills(), settings: theirs, logs: threeDays({ listing: listed, skills: ['gamma'] }) });
  await applyDiet({ now: NOW, env: own.env });
  assert.deepEqual(JSON.parse(await own.read()).skillOverrides, { alpha: 'user-invocable-only', beta: 'user-invocable-only' });
  await undoDiet({ env: own.env });
  assert.equal(await own.read(), theirs, 'their own empty box is still there, and so is the file around it');

  const ours = '{\n  "model": "claude-opus-4-8"\n}\n';
  const made = await machine(t, { skills: plainSkills(), settings: ours, logs: threeDays({ listing: listed, skills: ['gamma'] }) });
  await applyDiet({ now: NOW, env: made.env });
  await undoDiet({ env: made.env });
  assert.equal(await made.read(), ours, 'the box we made goes when its last name does');
});

test('without logs the diet still works from disk, and says so', async (t) => {
  const { env, config } = await machine(t, { skills: plainSkills() });
  await writeFile(join(config, 'CLAUDE.md'), '# House rules\n'.padEnd(400, 'x'));
  const plan = await makeDiet({ now: NOW, env });
  assert.equal(plan.activeDays, 0);
  assert.equal(plan.start, null);
  assert.equal(plan.ratioMeasured, false, 'with no logs the sizes are the old rough rule, and it says so');
  assert.equal(plan.skills.tokens, 300, 'the estimate comes from the files themselves, at 4 characters a token');
  assert.equal(plan.skills.saves.tokens, 300, 'with nothing used, every entry may go');
  assert.equal(plan.skills.saves.dollars, null, 'no requests, so no dollars');
  assert.deepEqual(plan.rules, [{ name: 'CLAUDE.md', scope: '', tokens: 100 }]);
  assert.deepEqual(plan.servers, []);
  assert.deepEqual(plan.skills.unused.map((row) => row.name), ['alpha', 'beta', 'gamma']);
});

test('the same MCP server is counted once, however the logs spell it, and shown the friendly way', async (t) => {
  const { env } = await machine(t, {
    skills: { alpha: skillFile({ description: ALPHA }) },
    logs: {
      'shop/one.jsonl': [
        mcpPart(at(2), ['claude.ai Docs'], ['i'.repeat(200)]),
        toolsPart(at(2), ['mcp__claude_ai_Docs__search'], ['x'.repeat(400)]),
        answer('a', at(2), { parts: [{ type: 'tool_use', id: 'use-1', name: 'mcp__claude_ai_Docs__search', input: {} }] }),
        result(at(2), '1', 'found it '.repeat(2)),
        answer('b', at(2), { parts: [{ type: 'tool_use', id: 'use-2', name: 'mcp__claude_ai_Docs__search', input: {} }] }),
        result(at(2), '2', 'found it '.repeat(2)),
        answer('c', at(2)),
      ],
    },
  });
  const plan = await makeDiet({ now: NOW, env });
  // The instructions' spelling is the friendly one; the tools' and the calls' spellings are the same server.
  assert.deepEqual(plan.servers, [{ name: 'claude.ai Docs', tokens: 150, calls: 2 }]);
});

test('a broken skill file stops neither the others nor the result', async (t) => {
  const { env } = await machine(t, {
    skills: {
      broken: '---\nname: [not closed\ndescription: still going\n---\nbody\n',
      unclosed: '---\ndescription: opens and never closes\n',
      nobody: '# A skill written without frontmatter\n',
      folded: '---\ndescription: >\n  First line\n  and its second\nwhen_to_use: when folding\n---\nbody\n',
      // The skill answers to a shorter name, which the listing shows in brackets: 2 + 5 + (2 + 3) + 2 + 100 + 1
      named: `---\nname: "zz"\ndescription: ${'d'.repeat(100)}\n---\nbody\n`,
      nothing: null, // a folder with no SKILL.md at all
    },
  });
  const plan = await makeDiet({ now: NOW, env });
  assert.equal(plan.skills.installed, 5, 'the folder without a SKILL.md is not a skill');
  // 29 for "zz" in brackets beside a 100-character description, 12 for the folded description and its
  // when_to_use put together, 6 for the broken one's name and its readable description, 3 for the two
  // files whose frontmatter gave nothing at all.
  assert.deepEqual(plan.skills.unused.map((row) => row.tokens).sort((a, b) => b - a), [29, 12, 6, 3, 3]);
  assert.deepEqual(plan.skills.unused.find((row) => row.name === 'named'), { name: 'named', tokens: 29 });
  assert.deepEqual(plan.skills.unused.find((row) => row.name === 'folded'), { name: 'folded', tokens: 12 });
});

test('planted words in a description, a rules file or a folder never reach the result', async (t) => {
  const SECRET = 'PLANTED-PRIVATE-WORDS';
  const listings = listingOf([['alpha', 'a…'], ['beta', 'b…']]);
  // The rules are read from the newest conversation, so every day carries them.
  const rules = [
    { path: `/home/${SECRET}/CLAUDE.md`, type: 'User', content: `${SECRET} `.repeat(50) },
    { path: '/home/someone/work/shop/AGENTS.md', type: 'Project', content: 'short' },
  ];
  const { env } = await machine(t, {
    inFolder: SECRET,
    skills: { alpha: skillFile({ description: `${SECRET} ${'a'.repeat(380)}` }), beta: skillFile({ description: BETA }) },
    settings: `${JSON.stringify({ skillOverrides: { gamma: 'name-only' } })}\n`,
    logs: {
      'shop/one.jsonl': [listingPart(at(2), listings), rulesPart(at(2), rules), answer('a', at(2))],
      'shop/two.jsonl': [listingPart(at(3), listings), rulesPart(at(3), rules), answer('b', at(3))],
      'shop/three.jsonl': [listingPart(at(4), listings), rulesPart(at(4), rules), answer('c', at(4))],
    },
  });
  const plan = await makeDiet({ now: NOW, env });
  const shown = JSON.stringify(plan);
  assert.ok(!shown.includes(SECRET), 'no planted words, and no folder, reach the result');
  assert.ok(!shown.includes('skills/'), 'and no skill folder path either');
  assert.deepEqual(plan.rules.map((row) => row.name), ['CLAUDE.md', 'AGENTS.md']);
  assert.ok(plan.skills.unused.length > 0);
});

test('a second hiding adds what looks unused now and keeps the first note', async (t) => {
  const listed = listingOf(Object.values(SAID));
  const { env, overrides, config, settingsFile } = await machine(t, { skills: plainSkills(), settings: '{}', logs: threeDays({ listing: listed, skills: ['gamma'] }) });
  await applyDiet({ now: NOW, env });
  assert.deepEqual(Object.keys(await overrides()).sort(), ['alpha', 'beta']);

  await mkdir(join(config, 'skills', 'delta'), { recursive: true });
  const later = join(config, 'skills', 'delta', 'SKILL.md');
  await writeFile(later, skillFile({ description: 'd'.repeat(390) }));
  await utimes(later, OLD, OLD); // an old skill, so only being new to the logs isn't what is tested here
  const second = await applyDiet({ now: NOW, env });
  assert.deepEqual(second.hidden.sort(), ['alpha', 'beta', 'delta']);
  assert.equal(second.applied, 3);

  const undone = await undoDiet({ env });
  assert.deepEqual(undone.hidden.sort(), ['alpha', 'beta', 'delta'], 'undo remembers every name it added');
  const left = JSON.parse(await readFile(settingsFile, 'utf8'));
  assert.deepEqual(left, {}, 'the setting we created is gone, and nothing else was ever in the file');
});

test('a skill used only in one earlier day of the period still counts as used', async (t) => {
  const listed = listingOf(Object.values(SAID));
  const { env } = await machine(t, {
    skills: plainSkills(),
    logs: { 'shop/one.jsonl': dayLog(2, { listing: listed, skills: ['alpha'] }), 'shop/two.jsonl': dayLog(3, { listing: listed }), 'shop/three.jsonl': dayLog(4, { listing: listed }) },
  });
  const plan = await makeDiet({ now: NOW, env });
  assert.deepEqual(plan.skills.used, [{ name: 'alpha', times: 1 }]);
  assert.deepEqual(plan.skills.unused.map((row) => row.name), ['beta', 'gamma']);
});

test('sizes on disk use the ratio the person own logs measured, so both sides of a saving agree', async (t) => {
  const { env, config } = await machine(t, { skills: plainSkills(), logs: { 'shop/one.jsonl': growingLog(2) } });
  const folders = [join(config, 'projects')];
  const { charsPerToken, ratioMeasured } = await readLogs({ folders, since: 0, until: Infinity });
  assert.equal(charsPerToken, 2, 'every answer here grows 200 tokens for a 400-character result');
  assert.equal(ratioMeasured, true);

  const plan = await makeDiet({ now: NOW, env });
  assert.equal(plan.ratioMeasured, true, 'the screens can say the sizes are measured rather than guessed');
  // The three entries take 400, 401 and 400 characters in the list ("- alpha: " plus 390, and so on).
  const entry = (chars) => Math.max(1, Math.round(chars / charsPerToken));
  assert.equal(plan.skills.tokens, entry(400) + entry(401) + entry(400));
  assert.ok(plan.skills.tokens > 300, 'the same files read larger than they would at 4 characters a token');
});

test('a skill with two logged days since it arrived is too new; one with three is judged', async (t) => {
  const listed = listingOf([...Object.values(SAID), ['fresh', 'f'.repeat(390)], ['settled', 's'.repeat(390)]]);
  const { env, read, overrides } = await machine(t, {
    skills: {
      ...plainSkills(), // older than every log, so three days of them lie after it arrived
      // Both arrived on the second day, one before that day's request and one after it.
      settled: { text: skillFile({ description: 's'.repeat(390) }), at: new Date('2026-12-02T06:00:00Z') },
      fresh: { text: skillFile({ description: 'f'.repeat(390) }), at: new Date('2026-12-02T18:00:00Z') },
    },
    settings: '{}\n',
    logs: threeDays({ listing: listed, skills: ['gamma'] }),
  });

  const plan = await makeDiet({ now: NOW, env });
  assert.deepEqual(plan.skills.tooNew, ['fresh'], 'only two of the logs\' days came after it arrived');
  // Biggest description first, so the longer folder name "settled" leads by one token.
  assert.deepEqual(plan.skills.unused.map((row) => row.name), ['settled', 'alpha', 'beta']);
  // `fresh` stays in the list, so what the saving is measured against still counts its room: 500 - 200.
  assert.equal(plan.skills.saves.tokens, 300);

  const applied = await applyDiet({ now: NOW, env });
  assert.deepEqual(applied.hidden.sort(), ['alpha', 'beta', 'settled']);
  assert.equal((await overrides()).fresh, undefined, 'the new skill was left alone');
  assert.equal(await undoDiet({ env }).then((undone) => undone.changed), true);
  assert.equal(await read(), '{}\n');
});

test('a skill typed as /name counts as used, and so do the two other ways of saying so', async (t) => {
  const when = at(2);
  const typed = (text) => ({ type: 'user', timestamp: when, promptId: 'p1', message: { content: [{ type: 'text', text }] } });
  const { env } = await machine(t, {
    skills: plainSkills(),
    logs: {
      'shop/one.jsonl': [
        // The person typed the command themselves, and Claude Code logs it as a command line.
        typed('<command-name>/alpha</command-name>\n<command-message>alpha</command-message>'),
        answer('a', when, { attributionSkill: 'beta' }), // the request Claude made for a skill it picked
        attaching(when, { type: 'invoked_skills', skills: [{ name: 'gamma' }] }), // listed again after a compaction
        answer('b', when),
      ],
    },
  });
  const plan = await makeDiet({ now: NOW, env });
  assert.deepEqual(plan.skills.used, [
    { name: 'alpha', times: 1 },
    { name: 'beta', times: 1 },
    { name: 'gamma', times: 1 },
  ]);
  assert.deepEqual(plan.skills.unused, [], 'nothing used is ever offered for hiding');
  assert.deepEqual(plan.skills.tooNew, []);
});

test('a second apply with nothing new preserves the applied count', async (t) => {
  const { env } = await machine(t, { skills: plainSkills(), settings: '{}\n', logs: threeDays({ listing: listingOf(Object.values(SAID)), skills: ['gamma'] }) });
  const first = await applyDiet({ now: NOW, env });
  assert.deepEqual([first.changed, first.applied], [true, 2]);
  const second = await applyDiet({ now: NOW, env });
  assert.equal(second.changed, false);
  assert.deepEqual(second.hidden, []);
  assert.equal(second.applied, 2);
});

test('reserved prototype keys and control characters in skill names are ignored', async (t) => {
  const { env, overrides } = await machine(t, {
    skills: Object.fromEntries([
      ['__proto__', skillFile({ name: '__proto__', description: 'bad' })],
      ['constructor', skillFile({ name: 'constructor', description: 'bad' })],
      ['bad\u202ename', skillFile({ description: 'bidi' })],
      ['alpha', skillFile({ description: ALPHA })],
    ]),
    settings: '{}\n',
    logs: threeDays({ listing: listingOf([SAID.alpha]) }),
  });
  const plan = await makeDiet({ now: NOW, env });
  assert.deepEqual(plan.skills.unused.map((s) => s.name), ['alpha']);
  const applied = await applyDiet({ now: NOW, env });
  assert.deepEqual(await overrides(), { alpha: 'user-invocable-only' });
  assert.equal(applied.applied, 1);
});

test('corrupt guard-settings.json does not break makeDiet, and profiles stay isolated', async (t) => {
  const listed = listingOf(Object.values(SAID));
  const sharedHome = await temp();
  const one = await machine(t, { skills: plainSkills(), settings: '{}\n', logs: threeDays({ listing: listed, skills: ['gamma'] }) });
  const two = await machine(t, { skills: plainSkills(), settings: '{}\n', logs: threeDays({ listing: listed, skills: ['gamma'] }) });
  one.env.COMPRESSLY_HOME = sharedHome;
  two.env.COMPRESSLY_HOME = sharedHome;

  await applyDiet({ now: NOW, env: one.env });
  assert.equal((await makeDiet({ now: NOW, env: one.env })).applied, 2);
  assert.equal((await makeDiet({ now: NOW, env: two.env })).applied, 0, 'another profile does not inherit applied count');

  await writeFile(join(sharedHome, 'guard-settings.json'), '{not valid json');
  const plan = await makeDiet({ now: NOW, env: one.env });
  assert.equal(plan.applied, 0);
});

test('a user override written while applyDiet waits for the lock is never claimed or undone', async (t) => {
  const { env, overrides } = await machine(t, { skills: plainSkills(), settings: '{}\n', logs: threeDays({ listing: listingOf(Object.values(SAID)), skills: ['gamma'] }) });
  const raced = changeSettings({
    env,
    owner: 'guard',
    async change(settings) {
      await new Promise((done) => setTimeout(done, 150));
      settings.skillOverrides = { ...(settings.skillOverrides || {}), alpha: 'off' };
    },
  });
  const [applied] = await Promise.all([applyDiet({ now: NOW, env }), raced]);
  assert.deepEqual(applied.hidden, ['beta']);
  assert.deepEqual(await overrides(), { alpha: 'off', beta: 'user-invocable-only' });
  const undone = await undoDiet({ env });
  assert.deepEqual(undone.hidden, ['beta']);
  assert.deepEqual(await overrides(), { alpha: 'off' });
});
