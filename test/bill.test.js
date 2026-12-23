import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, stat, writeFile, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { runCli } from '../src/cli.js';
import { hotFilesForProject } from '../src/bill.js';
import { planLooks } from '../src/prompts.js';
import { makeProject, makeTempSync, lines } from './helpers.js';

// The one pattern for a claim Compressly must never make. The same pattern is used in test/describe.test.js, so
// no screen can drift away from it.
const BANNED = /sav(e|ed|ing)s? (you|money)|you saved|saved you|change model/i;

process.env.COMPRESSLY_HOME = makeTempSync('compressly-home-');

const HOUR = 60 * 60 * 1000;
const SECRET = 'PLANTED-SECRET';

/** A made-up log folder. Each request is one answer, `daysAgo` days old, with the tokens given. */
async function logs(requests, { project = 'shop', said = SECRET } = {}) {
  const config = makeTempSync('compressly-claude-');
  await mkdir(join(config, 'projects', 'p'), { recursive: true });
  const entries = requests.flatMap(({ daysAgo = 0, model = 'claude-sonnet-5-6', input = 0, write = 0, read = 0, output = 0 }, i) => {
    const timestamp = new Date(Date.now() - daysAgo * 24 * HOUR - (requests.length - i) * 1000).toISOString();
    const cwd = `/work/${project}`;
    return [
      { type: 'user', timestamp, cwd, message: { content: [{ type: 'text', text: said }, { type: 'tool_result', tool_use_id: `t${i}`, content: said }] } },
      { type: 'assistant', timestamp, cwd, message: { id: `m${i}`, model, content: [{ type: 'text', text: said }, { type: 'tool_use', id: `u${i}`, name: 'Bash', input: { command: said } }], usage: { input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output } } },
    ];
  });
  await writeFile(join(config, 'projects', 'p', 'session.jsonl'), lines(...entries));
  return config;
}

async function cli(args, config, standIns, home = makeTempSync('compressly-home-')) {
  const said = { out: '', err: '' };
  const pipe = (name) => ({ write: (text) => { said[name] += text; } });
  // No key and no connected model: these commands must not ask for either. HOME is a throwaway folder, so a
  // bug can't reach the real one.
  const code = await runCli(args, { out: pipe('out'), err: pipe('err'), env: { CLAUDE_CONFIG_DIR: config, T3CODE_HOME: config, HOME: home } }, standIns);
  return { code, ...said };
}

// At Sonnet 5.6 prices: 0.1M input $0.20, 0.2M written $0.50, 1M read $0.10, 0.05M output $0.50.
const ONE = { input: 100_000, write: 200_000, read: 1_000_000, output: 50_000 };

test('--bill --json adds up the period, keeps the earlier one apart and needs no key', async () => {
  const config = await logs([...[42, 41, 40].map((daysAgo) => ({ ...ONE, output: 0, daysAgo })), ...[2, 1, 0].map((daysAgo) => ({ ...ONE, daysAgo }))]);
  const { code, out } = await cli(['shrink', '--bill', '--json'], config);
  const bill = JSON.parse(out);
  assert.equal(code, 0);
  assert.deepEqual([bill.job, bill.kind, bill.status, bill.days, bill.requests], ['shrink', 'bill', 'done', 30, 3]);
  assert.ok(Math.abs(bill.dollars - 3.9) < 1e-9, `${bill.dollars}`);
  assert.equal(bill.before.enough, true);
  assert.ok(Math.abs(bill.before.dollarsPerActiveDay[0] - 0.8) < 1e-9);
  for (const field of ['pricesReadOn', 'sessions', 'activeDays', 'from', 'to', 'unpriced', 'parts', 'models', 'projects', 'files', 'waste', 'redone', 'redoneShare']) assert.ok(field in bill, field);
});

test('--bill lists most-read files within 80 columns and hotFilesForProject feeds Shrink first', async () => {
  const project = await makeProject({
    'src/deep/nested/folder/very-long-file-name-for-testing.js': 'export const a = 1;\n',
    'test/unit.test.js': 'export const t = 1;\n',
    'README.md': '# hi\n',
  });
  const config = makeTempSync('compressly-claude-');
  await mkdir(join(config, 'projects', 'p'), { recursive: true });
  const t0 = new Date(Date.now() - 60_000).toISOString();
  const t1 = new Date(Date.now() - 50_000).toISOString();
  const longRel = 'src/deep/nested/folder/very-long-file-name-for-testing.js';
  await writeFile(join(config, 'projects', 'p', 'session.jsonl'), lines(
    {
      type: 'assistant', timestamp: t0, cwd: project.root,
      message: {
        id: 'm1', model: 'claude-opus-5-6',
        content: [
          { type: 'tool_use', id: 'u1', name: 'Read', input: { file_path: join(project.root, longRel) } },
          { type: 'tool_use', id: 'u2', name: 'Read', input: { file_path: join(project.root, 'test/unit.test.js') } },
          { type: 'tool_use', id: 'u3', name: 'Read', input: { file_path: join(project.root, 'README.md') } },
        ],
        usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50 },
      },
    },
    {
      type: 'user', timestamp: t0, cwd: project.root,
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'u1', content: 'x'.repeat(20_000) },
          { type: 'tool_result', tool_use_id: 'u2', content: 'y'.repeat(16_000) },
          { type: 'tool_result', tool_use_id: 'u3', content: 'z'.repeat(12_000) },
        ],
      },
    },
    {
      type: 'assistant', timestamp: t1, cwd: project.root,
      message: {
        id: 'm2', model: 'claude-opus-5-6', content: [],
        usage: { input_tokens: 0, cache_creation: { ephemeral_1h_input_tokens: 15_000, ephemeral_5m_input_tokens: 0 }, cache_read_input_tokens: 0, output_tokens: 10 },
      },
    },
  ));
  const { code, out } = await cli(['shrink', '--bill'], config);
  assert.equal(code, 0);
  assert.match(out, /Most-read files \(rough upper limits\)/);
  assert.match(out, /very-long-file-name-for-testing\.js/);
  assert.doesNotMatch(out, BANNED);
  for (const line of out.split('\n')) assert.ok(line.length <= 80, line);

  const hot = await hotFilesForProject(project.root, { env: { CLAUDE_CONFIG_DIR: config } });
  assert.deepEqual(hot.map((item) => item.path), [longRel, 'test/unit.test.js', 'README.md']);
  const looks = planLooks([
    { path: longRel, text: 'export const a = 1;\n', lines: 1, code: true, test: false, rules: false },
    { path: 'test/unit.test.js', text: 'export const t = 1;\n', lines: 1, code: true, test: true, rules: false },
    { path: 'README.md', text: '# hi\n', lines: 1, code: false, test: false, rules: false },
  ], 'shrink', false, hot);
  assert.equal(looks[0].name, 'files your AI reads most');
  assert.match(looks[0].focus, new RegExp(longRel));
  assert.doesNotMatch(looks[0].focus, /unit\.test\.js|README\.md/);
});

test('conversation text and control codes never reach the terminal', async () => {
  const config = await logs([{ ...ONE, read: 1 }, { model: 'mystery\u001b[2J', input: 5 }], { project: 'sh\u001b]0;x\u0007op\u202e' });
  for (const extra of [[], ['--json']]) {
    const { code, out, err } = await cli(['shrink', '--bill', ...extra], config);
    assert.equal(code, 0);
    assert.doesNotMatch(out + err, /PLANTED|[\u001b\u0007\u202e]|\\u001b/);
  }
});

test('requests without a price are pointed out', async () => {
  const config = await logs([ONE, { model: 'claude-opus-9', input: 5 }]);
  const { out } = await cli(['shrink', '--bill'], config);
  assert.match(out, /Not priced\n {2}1 request had no list price/);
});

test('the bill in words claims no savings and never adds the upper limits together', async () => {
  // A long conversation holding a long result has two upper limits: one for each.
  const config = await logs([{ model: 'claude-opus-5-6', input: 100_000, write: 1000, read: 1_000_000, output: 100_000 }], { said: 'x'.repeat(48_000) });
  const { out } = await cli(['shrink', '--bill'], config);
  const { waste } = JSON.parse((await cli(['shrink', '--bill', '--json'], config)).out);
  const limits = waste.filter((entry) => entry.kind === 'ceiling');
  assert.equal(limits.length, 2);
  assert.ok(!out.includes((limits[0].dollars + limits[1].dollars).toFixed(2)));
  assert.doesNotMatch(out, BANNED);
  assert.match(out, /don't add them up/);
  assert.match(out, /<\$0\.01/, 'a tiny amount is not shown as nothing');
  for (const line of out.split('\n')) assert.ok(line.length <= 80, line);
});

test('no sessions is a failure with a plain message', async () => {
  const { code, out } = await cli(['shrink', '--bill', '--json'], await logs([{ ...ONE, daysAgo: 45 }]));
  assert.equal(code, 1);
  assert.equal(JSON.parse(out).status, 'failed');
  assert.match(JSON.parse(out).error, /couldn't find any Claude Code sessions from the last 30 days/);
});

test('options that do not belong together are a wrong command', async () => {
  const config = await logs([ONE]);
  for (const args of [
    ['shrink', '--bill', '--trial'], ['shrink', '--bill', '--guard', 'on'], ['protect', '--bill'], ['shrink', '--days', '3'],
    ['shrink', '--bill', '--yes'], ['shrink', '--models', 'x'], ['shrink', '--bill', '--days', '0'], ['shrink', '--guard', 'maybe'],
    ['shrink', '--bill', '--in', '.'], ['shrink', '--trial', '--budget', 'lots'],
    // The commands that look at all of Claude Code's work, and how they combine.
    ['shrink', '--bill', '--simulate'], ['shrink', '--simulate', '--diet'], ['shrink', '--compress', 'on', '--bill'],
    ['shrink', '--apply'], ['shrink', '--undo'], ['shrink', '--keep', 'a'], ['shrink', '--diet', '--apply', '--undo'],
    ['shrink', '--diet', '--undo', '--keep', 'a,b'], ['shrink', '--simulate', '--in', '.'], ['shrink', '--diet', '--check', 'x'],
    ['shrink', '--diet', 'words'], ['protect', '--diet'], ['shrink', '--compress', 'maybe'], ['shrink', '--diet', '--days', '0'],
  ]) assert.equal((await cli(args, config)).code, 2, args.join(' '));

  // A wrong command says what would have been right, not just that something was wrong.
  for (const [args, reason] of [
    [['shrink', '--apply'], /--apply only works with --diet/],
    [['shrink', '--diet', '--apply', '--undo'], /Use --apply or --undo, not both/],
    [['shrink', '--diet', '--undo', '--keep', 'a'], /--undo takes no --keep/],
    [['shrink', '--simulate', '--in', '.'], /takes no folder, --in, --check or --focus/],
    [['shrink', '--compress', 'maybe'], /--compress takes on, off or status/],
  ]) {
    const said = await cli(args, config);
    assert.equal(said.code, 2, args.join(' '));
    assert.match(said.err, reason, args.join(' '));
  }
});

// Adding was broken, then fixed together with a test: a commit a trial can redo.
async function trialProject() {
  const project = await makeProject({ 'src/add.js': 'export const add = (a, b) => a - b;\n' });
  await mkdir(join(project.root, 'test'));
  await writeFile(join(project.root, 'src/add.js'), 'export const add = (a, b) => a + b;\n');
  await writeFile(join(project.root, 'test/add.test.js'), "import test from 'node:test';\nimport assert from 'node:assert';\nimport { add } from '../src/add.js';\ntest('adds', () => assert.equal(add(2, 3), 5));\n");
  project.git('add', '-A');
  project.git('commit', '-q', '-m', 'fix: add the numbers');
  const args = ['shrink', '--trial', '--in', project.root, '--check', 'node --test test/add.test.js', '--models', 'claude-haiku-5-5', '--budget', '1'];
  return { ...project, args };
}

test('a trial only spends with --yes, and says how to say yes', async () => {
  const { root, git, args } = await trialProject();
  let launches = 0;
  const launch = async (_, { cwd }) => {
    launches++;
    await writeFile(join(cwd, 'src/add.js'), 'export const add = (a, b) => a + b;\n');
    return { code: 0, stderr: '', stdout: JSON.stringify({ subtype: 'success', total_cost_usd: 0.25 }) };
  };

  const plan = await cli(args, '', { launch });
  assert.equal(plan.code, 0, plan.err);
  assert.equal(launches, 0);
  assert.match(plan.out, /fix: add the numbers/);
  assert.match(plan.out, /Nothing has been spent/);
  assert.ok(plan.out.includes(`compressly shrink --yes --trial --in ${root} --check 'node --test test/add.test.js'`), plan.out);

  const run = await cli([...args, '--yes', '--json'], '', { launch });
  const answer = JSON.parse(run.out);
  assert.equal(run.code, 0, run.err);
  assert.equal(launches, 1);
  assert.deepEqual([answer.kind, answer.status, answer.spent, answer.models[0].solved], ['trial', 'done', 0.25, 1]);
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1);
});

// A whole temporary machine: Claude Code's logs, its settings and skills, and Compressly's own folder. Every
// private thing a log can hold carries the same marker, so one match anywhere in any output is a leak.
const PLANTED = 'PLANTED-PRIVATE-WORDS';

/** Everything under a folder, with the size of each file, so "nothing changed" can be checked as a whole. */
async function listing(folder) {
  const rows = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    rows.push(entry.isDirectory() ? `${entry.name}/` : `${entry.name} ${(await stat(path)).size}`);
    if (entry.isDirectory()) rows.push(...await listing(path));
  }
  return rows.sort().join('\n');
}

async function machine() {
  const config = makeTempSync('compressly-claude-');
  const home = makeTempSync('compressly-home-');
  await mkdir(join(config, 'projects', 'p'), { recursive: true });
  await mkdir(join(config, 'skills', 'deploy-notes'), { recursive: true });
  await writeFile(join(config, 'skills', 'deploy-notes', 'SKILL.md'), `---\nname: deploy-notes\ndescription: ${PLANTED} how to deploy\n---\n\n${PLANTED}\n`);
  // It has been here for longer than the logs go back. A skill added just now would be left alone.
  await utimes(join(config, 'skills', 'deploy-notes', 'SKILL.md'), new Date('2020-01-01'), new Date('2020-01-01'));
  await writeFile(join(config, 'settings.json'), '{}\n');
  // A marker in a middle folder: the project's own name is shown, the folders above it never are.
  const cwd = `/work/${PLANTED}-middle/shop`;
  const time = (daysAgo, minutes) => new Date(Date.now() - daysAgo * 24 * HOUR - minutes * 60_000).toISOString();
  const usage = { input_tokens: 1000, cache_creation_input_tokens: 30_000, cache_read_input_tokens: 100_000, output_tokens: 5000 };
  const name = (id) => ({ id, model: 'claude-opus-5-6', usage, content: [{ type: 'text', text: PLANTED }] });
  // Everything a conversation can start with, all of it before the first answer, so it counts as the start.
  const start = [
    { type: 'attachment', attachment: { type: 'skill_listing', content: `${PLANTED} skills` } },
    { type: 'attachment', attachment: { type: 'instructions', files: [{ path: `${cwd}/CLAUDE.md`, content: `${PLANTED} rules` }] } },
    { type: 'attachment', attachment: { type: 'mcp_instructions_delta', addedNames: ['fizzy'], addedBlocks: [`${PLANTED} instructions`] } },
    { type: 'attachment', attachment: { type: 'deferred_tools_delta', addedNames: ['mcp__fizzy__search'], addedLines: [`${PLANTED} tool`] } },
    { type: 'attachment', attachment: { type: 'agent_listing_delta', addedLines: [`${PLANTED} agents`] } },
    { type: 'attachment', attachment: { type: 'prompt_snapshot', systemPrompt: [`${PLANTED} system`] } },
  ].map((entry) => ({ ...entry, timestamp: time(4, 50), cwd }));
  const entries = [
    { type: 'user', timestamp: time(4, 50), cwd, message: { content: [{ type: 'text', text: `${PLANTED} question` }] } },
    ...start,
    { type: 'assistant', timestamp: time(4, 49), cwd, message: { ...name('a1'), content: [{ type: 'text', text: PLANTED }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: PLANTED } }] } },
    { type: 'user', timestamp: time(4, 48), cwd, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: `${PLANTED} result` }] } },
    { type: 'assistant', timestamp: time(4, 47), cwd, message: name('a2') },
    { type: 'assistant', timestamp: time(2, 30), cwd, message: name('a3') },
    { type: 'assistant', timestamp: time(1, 20), cwd, message: name('a4') },
  ];
  await writeFile(join(config, 'projects', 'p', 'session.jsonl'), lines(...entries));
  return { config, home };
}

test('--bill, --simulate and --diet print numbers and never a planted word', async () => {
  const { config, home } = await machine();
  const shapes = {};
  for (const flag of ['--bill', '--simulate', '--diet']) {
    for (const extra of [[], ['--json']]) {
      const said = await cli(['shrink', flag, ...extra], config, undefined, home);
      assert.equal(said.code, 0, `${flag} ${extra.join('')}: ${said.err}`);
      assert.doesNotMatch(said.out + said.err, /PLANTED|PLANTED-PRIVATE-WORDS/, `${flag} ${extra.join('')}`);
      assert.doesNotMatch(said.out + said.err, BANNED, `${flag} ${extra.join('')}`);
      assert.ok(!/[\u001b\u0007]/.test(said.out + said.err), 'no control codes');
      if (extra.length) shapes[flag] = JSON.parse(said.out);
    }
  }

  // The JSON is a promise to other programs: these fields are how they tell the three apart.
  const bill = shapes['--bill'];
  assert.deepEqual([bill.job, bill.kind, bill.status], ['shrink', 'bill', 'done']);
  for (const field of ['start', 'tools', 'pictures', 'outputs']) assert.ok(field in bill, field);
  assert.equal(bill.start.sessions, 1);
  assert.ok(bill.start.parts.some((part) => part.kind === 'skills'));

  const simulation = shapes['--simulate'];
  assert.deepEqual([simulation.job, simulation.kind, simulation.status], ['shrink', 'simulate', 'done']);
  assert.ok(simulation.dollars > 0);
  assert.ok(Array.isArray(simulation.scenarios) && simulation.scenarios.length > 0);

  const diet = shapes['--diet'];
  assert.deepEqual([diet.job, diet.kind, diet.status, diet.mode], ['shrink', 'diet', 'done', 'plan']);
  assert.deepEqual(diet.skills.unused.map((row) => row.name), ['deploy-notes']);
  assert.deepEqual(diet.rules.map((row) => row.name), ['CLAUDE.md']);
  assert.deepEqual(diet.servers.map((row) => row.name), ['fizzy']);
});

test('the screens show the new sections, and --diet alone changes no file', async () => {
  const { config, home } = await machine();
  const before = await listing(config);

  const bill = await cli(['shrink', '--bill'], config, undefined, home);
  assert.equal(bill.code, 0, bill.err);
  for (const heading of ['What every conversation starts with', 'What fills the conversation (rough upper limits)', 'What the AI wrote']) assert.ok(bill.out.includes(heading), heading);
  assert.match(bill.out, /Rules file: CLAUDE\.md/);
  assert.match(bill.out, /MCP server: fizzy/);
  // One session in this log, so the sentence has to read in the singular.
  assert.match(bill.out, /1 conversation starts with a median of/);
  for (const line of bill.out.split('\n')) assert.ok(line.length <= 80, line);

  const simulation = await cli(['shrink', '--simulate'], config, undefined, home);
  assert.equal(simulation.code, 0, simulation.err);
  assert.match(simulation.out, /Would have cost \$[\d.,]+ instead of \$[\d.,]+: \$[\d.,]+ (less|MORE)/);
  assert.match(simulation.out, /don't add them up/);

  const diet = await cli(['shrink', '--diet'], config, undefined, home);
  assert.equal(diet.code, 0, diet.err);
  assert.match(diet.out, /compressly shrink --diet --apply/);
  assert.match(diet.out, /Nothing has changed/);
  assert.ok(diet.out.includes('deploy-notes'));

  // Looking is free: not one file, not even Compressly's own notes, has been written.
  assert.equal(await listing(config), before);
});

test('--diet --keep carries the names through, so the screen says why nothing is hidden', async () => {
  const { config, home } = await machine();
  const kept = await cli(['shrink', '--diet', '--keep', 'deploy-notes', '--json'], config, undefined, home);
  assert.equal(kept.code, 0, kept.err);
  const plan = JSON.parse(kept.out);
  assert.deepEqual(plan.kept, ['deploy-notes']);
  assert.deepEqual(plan.skills.unused, []);

  const text = await cli(['shrink', '--diet', '--keep', 'deploy-notes'], config, undefined, home);
  assert.match(text.out.replace(/\n\s*/g, ' '), /one you asked to keep \(--keep deploy-notes\), so there is nothing to hide\./);
  assert.ok(!text.out.includes('compressly shrink --diet --apply'), 'no command for nothing');
});

test('--compress says what it does, which setting it changes, and when it applies', async () => {
  const { config, home } = await machine();
  const status = JSON.parse((await cli(['shrink', '--compress', 'status', '--json'], config, undefined, home)).out);
  assert.deepEqual([status.job, status.kind, status.status, status.on, status.changed], ['shrink', 'compress', 'done', false, false]);

  const on = await cli(['shrink', '--compress', 'on'], config, undefined, home);
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /Shortening very large results is now on\./);
  assert.match(on.out, /over 12,000 characters/);
  assert.match(on.out, /keeps the full copy in a folder beside the conversation/);
  assert.match(on.out, /Reading files is never shortened/);
  assert.match(on.out, /applies to conversations Claude Code starts from now on/);
  assert.ok(on.out.includes(`Settings file: ${join(config, 'settings.json')}`), on.out);
  assert.doesNotMatch(on.out, BANNED);

  const off = await cli(['shrink', '--compress', 'off', '--json'], config, undefined, home);
  assert.equal(JSON.parse(off.out).on, false);
  assert.match((await cli(['shrink', '--compress', 'off'], config, undefined, home)).out, /is already off\./);
  assert.match(on.out, /large picture opened with Read, it only adds a note of its token cost/);
});

test('piped stdout never gets ANSI colour codes even when stderr is a TTY, and invalid trial/undo flags exit 2', async () => {
  const { config, home } = await machine();
  const said = { out: '', err: '' };
  const code = await runCli(['shrink', '--bill'], {
    out: { isTTY: false, write: (text) => { said.out += text; } },
    err: { isTTY: true, write: (text) => { said.err += text; } },
    env: { CLAUDE_CONFIG_DIR: config, T3CODE_HOME: config, HOME: home },
  });
  assert.equal(code, 0);
  assert.ok(!said.out.includes('\x1b['), 'stdout must not contain ANSI codes when out.isTTY is false');

  for (const [args, reason] of [
    [['shrink', '--diet', '--undo', '--days', '7'], /--undo takes no --days/],
    [['shrink', '--trial', '--tasks', '11'], /from 1 to 10/],
    [['shrink', '--trial', '--budget', '101'], /at most 100/],
    [['shrink', '--trial', '--models', 'bad/model'], /isn't a model name/],
    [['shrink', '--bill', '--simulate', '--diet'], /Use one of --bill, --simulate and --diet at a time\./],
  ]) {
    const res = await cli(args, config, undefined, home);
    assert.equal(res.code, 2, args.join(' '));
    assert.match(res.err, reason, args.join(' '));
  }
});
