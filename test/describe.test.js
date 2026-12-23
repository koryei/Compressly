import test from 'node:test';
import assert from 'node:assert/strict';
import { describeBill, describeDiet, describeSimulation } from '../src/describe.js';

// No colour in a test, and every character is visible to a plain match.
const paint = { star: (text) => text, quiet: (text) => text };

// The one pattern for a claim Compressly must never make. The same pattern is used on the terminal output in
// test/bill.test.js, so no screen can drift away from it.
const BANNED = /sav(e|ed|ing)s? (you|money)|you saved|saved you|change model/i;

const FROM = Date.parse('2026-12-02T10:00:00Z');
const TO = Date.parse('2026-12-20T10:00:00Z');

/** A report as waste.js makes it, with only this screen's own fields spelled out. */
const aBill = (over = {}) => ({
  job: 'shrink', kind: 'bill', status: 'done', days: 30, pricesReadOn: '2026-12-21',
  requests: 12, sessions: 2, activeDays: 4, from: FROM, to: TO, dollars: 10,
  charsPerToken: 2.3, ratioMeasured: true,
  unpriced: { requests: 0, models: [] },
  parts: { read: 5, write: 2, output: 2, input: 1, unlisted: 0 },
  models: [{ model: 'claude-opus-5-6', requests: 12, dollars: 10 }],
  projects: [{ project: 'shop', dollars: 10 }],
  files: [],
  waste: [],
  redone: 0, redoneShare: 0,
  before: { enough: false, reason: 'Not enough to compare yet. Each period needs 3 days of AI work.' },
  skipped: { files: 0, lines: 0 },
  ...over,
});

const aStart = (over = {}) => ({
  sessions: 3, tokens: 20_000, smallest: 15_000, largest: 26_000, dollars: 1.5, share: 0.15, other: 1200,
  parts: [
    { kind: 'skills', name: '', tokens: 7000 },
    { kind: 'rules', name: 'CLAUDE.md', tokens: 900 },
    { kind: 'rules', name: 'AGENTS.md', tokens: 400 },
    { kind: 'mcp', name: 'fizzy', tokens: 3000 },
    { kind: 'tools', name: '', tokens: 5000 },
    { kind: 'agents', name: '', tokens: 800 },
    { kind: 'system', name: '', tokens: 1700 },
  ],
  ...over,
});

const aSimulation = (scenarios, over = {}) => ({
  job: 'shrink', kind: 'simulate', status: 'done', days: 30, pricesReadOn: '2026-12-21',
  from: FROM, to: TO, requests: 12, dollars: 10, scenarios, unpriced: 0, skipped: { files: 0, lines: 0 },
  charsPerToken: 2.3, ratioMeasured: true,
  ...over,
});

const aDiet = (over = {}) => ({
  job: 'shrink', kind: 'diet', status: 'done', mode: 'plan', activeDays: 20, days: 30,
  charsPerToken: 2.3, ratioMeasured: true,
  start: { tokens: 24_000, parts: [{ kind: 'skills', name: '', tokens: 7000 }] },
  skills: {
    installed: 40, listed: 40, tokens: 7000,
    unused: Array.from({ length: 12 }, (_, i) => ({ name: `skill-${i + 1}`, tokens: 900 - i * 10 })),
    used: [{ name: 'deploy-notes', times: 3 }],
    saves: { tokens: 0, dollars: 0 },
  },
  rules: [{ name: 'CLAUDE.md', scope: '', tokens: 1200 }, { name: 'AGENTS.md', scope: '', tokens: 400 }],
  servers: [{ name: 'fizzy', tokens: 3000, calls: 12 }, { name: 'docs', tokens: 800, calls: 0 }],
  applied: 0,
  ...over,
});

/** A diet with no unused skills at all, so the "nothing to hide" sentence is the one under test. */
const noUnused = (over = {}) => aDiet({
  skills: { installed: 5, listed: 5, tokens: 900, unused: [], used: [{ name: 'deploy-notes', times: 3 }], saves: { tokens: 0, dollars: 0 } },
  ...over,
});

/** The line number of each heading, so their order can be checked. */
const order = (text, headings) => headings.map((heading) => text.split('\n').indexOf(heading));

/** The screen with its line breaks closed up, so a whole sentence can be checked without counting columns. */
const flat = (text) => text.replace(/\n\s*/g, ' ');

test('the bill puts what a conversation starts with, then what fills it, then what the AI wrote', () => {
  const text = describeBill(aBill({
    start: aStart(),
    tools: [{ tool: 'Bash', results: 90, tokens: 400_000, dollars: 2 }, { tool: 'fizzy (MCP)', results: 12, tokens: 30_000, dollars: 0.4 }],
    pictures: { count: 3, tokens: 4500, dollars: 0.2 },
    outputs: { replies: 1.2, thinking: 0.4, calls: 0.3, other: 0 },
  }), paint);
  const said = flat(text);
  const [went, start, fills, wrote, redoing] = order(text, [
    'Where it went', 'What every conversation starts with', 'What fills the conversation (rough upper limits)',
    'What the AI wrote', 'Money spent redoing work (measured)',
  ]);
  assert.ok(went >= 0, text);
  assert.ok(went < start && start < fills && fills < wrote && wrote < redoing, text);
  // The output row in "Where it went" says what it really covers, since most of it is written commands and edits.
  assert.match(text, /What the model wrote: replies, thinking, commands/);

  // The start: a median, a range, its share, and a pointer to the one command that would show the way out.
  assert.match(said, /3 conversations start with a median of 20,000 tokens: from 15,000 tokens to 26,000 tokens, which is \$1\.50, 15% of the bill\./);
  assert.match(said, /That start is sent again with every request, so it is paid for many times\./);
  for (const line of ['Skills list', 'Rules file: CLAUDE.md', 'Rules file: AGENTS.md', 'MCP server: fizzy', 'Tool names', 'Agents list', "Claude Code's own instructions", 'Not itemised in the logs']) assert.ok(text.includes(line), line);
  assert.match(said, /compressly shrink --diet \(it changes nothing by itself\)/);

  // Pictures are inside the rows above, so they are a sentence, not another row that would look separate.
  assert.match(said, /Pictures are part of the rows above: 3 of them, ~4,500 tokens, up to \$0\.20\./);
  assert.match(text, /up to \$2\.00/);
  assert.match(said, /90 results, ~400,000 tokens\./);
  assert.match(said, /They overlap with the habits below, so don't add them up\./);

  // Output is split by kind. Nothing was left unaccounted, so "Not itemised" is not printed at all, and only the
  // split between answers and commands is called an estimate.
  for (const line of ['Answers', 'Thinking', 'Commands and edits']) assert.ok(text.includes(line), line);
  assert.ok(!text.includes('Not itemised\n') && !/Not itemised\s+\$/.test(text), 'a zero row is left out');
  assert.match(said, /The split between answers and commands is worked out from how long each was\. Thinking is Claude Code's own count\./);
  assert.match(said, /Token sizes are measured from how your own conversations grew: 2\.3 characters per token here\./);
  assert.doesNotMatch(said, BANNED);
});

test('one conversation reads in the singular, and a share of a third is 33%', () => {
  const text = describeBill(aBill({
    dollars: 3,
    parts: { read: 1, write: 1, output: 1, input: 0, unlisted: 0 },
    start: aStart({ sessions: 1, dollars: 1, share: 1 / 3 }),
  }), paint);
  assert.match(text, /1 conversation starts with a median of 20,000 tokens/);
  // Rounding a third up to 34% would overstate every share on the screen.
  const readRow = text.split('\n').find((line) => line.includes('Reading the conversation again'));
  assert.match(readRow, /33%/, readRow);
  assert.doesNotMatch(text, /34%/);
});

test('a row without a price says so, and the rest of the screen still prints', () => {
  const text = describeBill(aBill({
    files: [{ project: 'shop', path: 'src/a.js', reads: 2, tokens: 100, dollars: 0 }],
    unpriced: { requests: 1, models: ['claude-opus-9'] },
  }), paint);
  assert.match(flat(text), /src\/a\.js.*no price/);
  assert.match(flat(text), /1 request had no list price I can use/);
});

test('a report from before these fields still prints, and says nothing it cannot know', () => {
  const old = aBill({ start: undefined, tools: [], pictures: undefined, outputs: undefined, ratioMeasured: undefined, charsPerToken: undefined });
  const text = describeBill(old, paint);
  assert.match(text, /Where it went/);
  assert.doesNotMatch(text, /What every conversation starts with|What fills the conversation|What the AI wrote/);
  assert.doesNotMatch(text, /Token sizes are likely low|Token sizes are measured/);
  assert.match(text, /Not enough to compare yet/);
});

test('when the logs hold too little to measure text, all three screens say sizes are likely low', () => {
  const low = { ratioMeasured: false, charsPerToken: 4 };
  const bill = flat(describeBill(aBill({ ...low, start: aStart() }), paint));
  const simulation = flat(describeSimulation(aSimulation([], low), paint));
  const diet = flat(describeDiet(aDiet(low), paint));
  for (const screen of [bill, simulation, diet]) {
    assert.match(screen, /Token sizes are likely low: these logs hold too little to measure them, so every text size here assumes 4 characters per token\./);
  }
  // Only the bill names the better case, because only it is a measurement of the whole period.
  assert.doesNotMatch(simulation, /measured from how your own conversations grew/);
  assert.doesNotMatch(diet, /measured from how your own conversations grew/);
});

test('a change that would have cost more says MORE, and the rows are never added up', () => {
  const text = describeSimulation(aSimulation([
    { id: 'start', title: 'Start each conversation smaller', what: 'Every conversation starts with at most 25,000 tokens.', catch: 'What is cut would not be there when wanted.', changes: 3, dollars: 10, after: 7.5, difference: 2.5, share: 0.25 },
    { id: 'lean', title: 'Send a leaner start', what: 'No skills list, and no MCP instructions.', catch: 'This assumes none of it was needed.', changes: 4, dollars: 10, after: 13, difference: -3, share: -0.3 },
  ]), paint);
  const said = flat(text);
  assert.match(text, /What your own last 30 days would have cost with one change/);
  assert.match(said, /12 requests in the logs, Dec 2, 2026 to Dec 20, 2026, \$10\.00 at API list prices/);
  assert.match(said, /a call Claude Code only records as a whole conversation can't be replayed\./);
  // Not "rough upper limits": a row that says MORE is not a limit on anything.
  assert.match(said, /They overlap, so don't add them up\. These are estimates from your logs, not promised savings\./);
  assert.doesNotMatch(said, /rough upper limit/);
  assert.match(said, /Would have cost \$7\.50 instead of \$10\.00: \$2\.50 less \(25%\)\./);
  assert.match(said, /Would have cost \$13\.00 instead of \$10\.00: \$3\.00 MORE \(30%\)\./);
  // The assumption travels with its own result, in quiet text.
  assert.match(said, /This assumes none of it was needed\./);
  // Given order is kept, because the most interesting change may not be the cheapest.
  assert.ok(text.indexOf('Start each conversation smaller') < text.indexOf('Send a leaner start'));
  assert.doesNotMatch(said, BANNED);
});

test('requests with no price say so, and a period with no price at all says it cannot be replayed', () => {
  const some = flat(describeSimulation(aSimulation([], { requests: 12, dollars: 10, unpriced: 3 }), paint));
  assert.match(some, /3 requests had no list price here, so they count as nothing in these figures\./);
  assert.match(some, /None of these changes applied to your logs, so there is nothing to show\./);

  const none = flat(describeSimulation(aSimulation([], { requests: 5, dollars: 0, unpriced: 5 }), paint));
  assert.match(none, /5 requests in the logs, Dec 2, 2026 to Dec 20, 2026, none of them with a list price here\./);
  assert.match(none, /None of the 5 requests in this period has a list price here, so they can't be replayed in dollars\./);
  // The old words would blame the changes for something the prices did.
  assert.doesNotMatch(none, /None of these changes applied/);
  assert.doesNotMatch(none, /had no list price here, so they count as nothing/, 'one line, not two');
});

test('the diet shows the biggest unused skills, the files, the servers and the next command', () => {
  const text = describeDiet(aDiet(), paint);
  const said = flat(text);
  assert.match(said, /A conversation starts with about 24,000 tokens before you type anything/);
  assert.match(said, /40 installed, 40 of them for Claude to pick from\. The whole list, with Claude Code's own skills, is about 7,000 tokens\./);
  assert.match(said, /12 skills never appear in the logs\. The biggest of those:/);
  assert.ok(text.includes('skill-1') && text.includes('skill-10'), text);
  assert.ok(!text.includes('skill-11') && !text.includes('skill-12'), 'only the ten biggest are listed');
  assert.match(text, /and 2 more/);
  // The honest zero: the list is capped, so hiding a few frees nothing.
  assert.match(said, /Hiding them would take nothing off: Claude Code caps this list at about 1% of its context window, so the skills used more fill the room/);
  assert.match(said, /Every line in these is read on every request/);
  assert.match(text, /CLAUDE\.md/);
  assert.match(said, /Their instructions and tool names go with every request\./);
  assert.match(text, /fizzy .* 12 calls/);
  assert.match(text, /docs .* no calls/);
  assert.match(said, /Turn one off with: claude mcp remove <name> \(or type \/mcp\)/);
  // The exact next command, and what it does, before anything has changed.
  assert.match(said, /Nothing has changed\. To hide the skills your logs never use:/);
  assert.match(text, /  compressly shrink --diet --apply\n/);
  assert.match(said, /That writes skillOverrides in Claude Code's own settings file\. \/name still works, and --diet --undo puts it back\./);
  assert.doesNotMatch(said, BANNED);
});

test('with nothing to hide, the diet says which reason it is and does not suggest --apply', () => {
  const cases = [
    [aDiet({ skills: { installed: 0, listed: 0, tokens: 0, unused: [], used: [], saves: { tokens: 0, dollars: 0 } } }),
      /No skills are installed here, so there is nothing to hide\./],
    [noUnused({ skills: { ...noUnused().skills, tooNew: ['fresh', 'newer'] } }),
      /No skill is ready to hide yet\. 2 skills were added too recently to judge/],
    [noUnused({ kept: ['deploy-notes', 'review'] }),
      /Every skill these logs never show in use is one you asked to keep \(--keep deploy-notes, review\), so there is nothing to hide\./],
    [noUnused({ applied: 4 }),
      /4 skills are already hidden, and every other skill appears in the logs, so there is nothing to hide\./],
    [noUnused({ skills: { installed: 5, listed: 0, tokens: 0, unused: [], used: [], saves: { tokens: 0, dollars: 0 } } }),
      /None of your skills is in Claude's list, so there is nothing to hide\./],
    [noUnused(), /Every skill in Claude's list appears in the logs, so there is nothing to hide\./],
  ];
  for (const [plan, sentence] of cases) {
    const said = flat(describeDiet(plan, paint));
    assert.match(said, sentence);
    assert.match(said, /Nothing has changed/, 'it still says nothing was written');
    assert.ok(!said.includes('compressly shrink --diet --apply'), 'no command for nothing');
  }
});

test('the diet says what hiding would take off, and warns when the logs cover too few days', () => {
  const plan = aDiet({ activeDays: 2, skills: { ...aDiet().skills, saves: { tokens: 2400, dollars: 1.75 } } });
  const said = flat(describeDiet(plan, paint));
  assert.match(said, /Hiding them would take about 2,400 tokens off every request, up to \$1\.75 over the 2 days of AI work in the logs\./);
  assert.match(said, /The logs hold only 2 days of AI work, so a skill you use once a month would look unused\. To leave some alone, add --keep name,name\./);
});

test('the diet gives the undo command after applying, and the apply command after undoing', () => {
  const file = '/home/me/.claude/settings.json';
  const applied = flat(describeDiet(aDiet({ mode: 'applied', file, changed: true, hidden: ['skill-1', 'skill-2'] }), paint));
  assert.match(applied, /I hid 2 skills in \/home\/me\/\.claude\/settings\.json\. No skill was moved or edited, and \/name still works for every one of them\./);
  assert.match(applied, /To put them back: compressly shrink --diet --undo/);
  assert.doesNotMatch(applied, /Nothing has changed/);

  const undone = flat(describeDiet(aDiet({ mode: 'undone', file, changed: true, hidden: ['skill-1'] }), paint));
  assert.match(undone, /1 skill is listed again in \/home\/me\/\.claude\/settings\.json\. Nothing else was touched\./);
  assert.match(undone, /To hide them again: compressly shrink --diet --apply/);
});

test('an apply that changed nothing says why, and offers only what still works', () => {
  const file = '/home/me/.claude/settings.json';
  // Skills this command already hid: nothing new, but the undo is still worth offering.
  const already = flat(describeDiet(aDiet({ mode: 'applied', file, changed: false, hidden: [], applied: 3 }), paint));
  assert.match(already, /Nothing changed: 3 skills the logs never show in use are already hidden in \/home\/me\/\.claude\/settings\.json\./);
  assert.match(already, /To put them back: compressly shrink --diet --undo/);
  assert.doesNotMatch(already, /I hid/);

  // Nothing was hidden before either, so there is nothing to put back and nothing to say about hiding.
  const nothing = flat(describeDiet(aDiet({ mode: 'applied', file, changed: false, hidden: [], applied: 0 }), paint));
  assert.match(nothing, /Nothing changed: no skill is both unused and here long enough to judge\./);
  assert.doesNotMatch(nothing, /--diet --undo|--diet --apply/);

  // An undo that found none of its own names back leaves the next step unsaid.
  const empty = flat(describeDiet(aDiet({ mode: 'undone', file, changed: false, hidden: [], applied: 0 }), paint));
  assert.match(empty, /Nothing changed: no skill in \/home\/me\/\.claude\/settings\.json was hidden by this command\./);
  assert.doesNotMatch(empty, /--diet --apply/);
});

test('simulation and diet lines stay within 80 columns, and short periods explain why skills cannot be judged', () => {
  const sim = describeSimulation(aSimulation([
    { id: 'start', title: 'Start each conversation smaller', what: 'Every conversation starts smaller.', catch: 'Estimate.', changes: 1, dollars: 168.5, after: 150, difference: 18.5, share: 0.11 },
  ], { requests: 1595, dollars: 168.5 }), paint);
  for (const line of sim.split('\n')) assert.ok(line.length <= 80, `${line.length}: ${line}`);

  const longServer = 'mcp-server-with-a-very-long-name-that-would-otherwise-overflow-eighty-columns';
  const diet = describeDiet(aDiet({
    activeDays: 1,
    skills: { installed: 5, listed: 5, tokens: 900, unused: [], tooNew: ['old-a', 'old-b'], used: [], saves: { tokens: 0, dollars: 0 } },
    servers: [{ name: longServer, tokens: 12345, calls: 1234 }],
  }), paint);
  for (const line of diet.split('\n')) assert.ok(line.length <= 80, `${line.length}: ${line}`);
  assert.match(flat(diet), /The logs in this period hold fewer than 3 days of AI work, so 2 skills can't be judged yet\. Left alone\./);
  assert.doesNotMatch(flat(diet), /added too recently/);
});
