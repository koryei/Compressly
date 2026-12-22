import test from 'node:test';
import assert from 'node:assert/strict';
import { describeBill, describeDiet, describeSimulation } from '../src/describe.js';

// No colour in a test, and every character is visible to a plain match.
const paint = { star: (text) => text, quiet: (text) => text };

const FROM = Date.parse('2026-12-02T10:00:00Z');
const TO = Date.parse('2026-12-20T10:00:00Z');

/** A report as waste.js makes it, with only this screen's own fields spelled out. */
const aBill = (over = {}) => ({
  job: 'shrink', kind: 'bill', status: 'done', days: 30, pricesReadOn: '2026-12-21',
  requests: 12, sessions: 2, activeDays: 4, from: FROM, to: TO, dollars: 10,
  unpriced: { requests: 0, models: [] },
  parts: { read: 5, write: 2, output: 2, input: 1, unlisted: 0 },
  models: [{ model: 'claude-opus-5-6', requests: 12, dollars: 10 }],
  projects: [{ project: 'shop', dollars: 10 }],
  files: [],
  waste: [],
  redone: 0, redoneShare: 0,
  before: { enough: false, reason: 'Not enough to compare yet. Each period needs 3 days of AI work.' },
  skipped: { files: 0, lines: 0 },
  other: undefined,
  ...over,
});

const aStart = {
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
};

const aSimulation = (scenarios) => ({
  job: 'shrink', kind: 'simulate', status: 'done', days: 30, pricesReadOn: '2026-12-21',
  from: FROM, to: TO, requests: 12, dollars: 10, scenarios, skipped: { files: 0, lines: 0 },
});

const aDiet = (over = {}) => ({
  job: 'shrink', kind: 'diet', status: 'done', mode: 'plan', activeDays: 8, days: 30,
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

/** The line number of each heading, so their order can be checked. */
const order = (text, headings) => headings.map((heading) => text.split('\n').indexOf(heading));

/** The screen with its line breaks closed up, so a whole sentence can be checked without counting columns. */
const flat = (text) => text.replace(/\n\s*/g, ' ');

test('the bill puts what a conversation starts with, then what fills it, then what the AI wrote', () => {
  const text = describeBill(aBill({
    start: aStart,
    tools: [{ tool: 'Bash', results: 90, tokens: 400_000, dollars: 2 }, { tool: 'fizzy (MCP)', results: 12, tokens: 30_000, dollars: 0.4 }],
    pictures: { count: 3, tokens: 4500, dollars: 0.2 },
    outputs: { replies: 1.2, thinking: 0.4, calls: 0.3, other: 0.1 },
  }), paint);
  const [went, start, fills, wrote, redoing] = order(text, [
    'Where it went', 'What every conversation starts with', 'What fills the conversation (rough upper limits)',
    'What the AI wrote', 'Money spent redoing work (measured)',
  ]);
  assert.ok(went >= 0, text);
  assert.ok(went < start && start < fills && fills < wrote && wrote < redoing, text);
  // The start says its median, its range and its share, names the rules files and the MCP server, and points
  // at the one command that would show the way out. It never adds the parts up into a promise.
  const said = flat(text);
  assert.match(said, /3 conversations start with a median of 20,000 tokens, from 15,000 tokens to 26,000 tokens\. That is \$1\.50, 15% of the bill, paid again on every request\./);
  for (const line of ['Skills list', 'Rules file: CLAUDE.md', 'Rules file: AGENTS.md', 'MCP server: fizzy', 'Tool names', 'Agents list', "Claude Code's own instructions", 'Not itemised in the logs']) assert.ok(text.includes(line), line);
  assert.match(said, /compressly shrink --diet \(it changes nothing by itself\)/);
  // The tools say they are limits, and pictures get their own row.
  assert.match(text, /up to \$2\.00/);
  assert.match(said, /90 results, ~400,000 tokens\./);
  assert.match(text, /up to \$0\.20/);
  assert.match(said, /They overlap with the habits below, so don't add them up\./);
  // Output is split by kind, including what the logs don't itemise.
  for (const line of ['Answers', 'Thinking', 'Commands and edits', 'Not itemised']) assert.ok(text.includes(line), line);
  assert.match(said, /Worked out from how long each kind of text was, so it is an estimate\./);
  // Nothing tells anyone to change model, and nothing claims a saving.
  assert.doesNotMatch(text, /savings|saved you|you saved|saved money|change model|switch model/i);
});

test('a report from before these fields still prints', () => {
  const old = aBill();
  const text = describeBill(old, paint);
  assert.match(text, /Where it went/);
  assert.doesNotMatch(text, /What every conversation starts with|What fills the conversation|What the AI wrote/);
  assert.match(text, /Not enough to compare yet/);
});

test('a change that would have cost more says MORE, and the rows are never added up', () => {
  const text = describeSimulation(aSimulation([
    { id: 'start', title: 'Start each conversation smaller', what: 'Every conversation starts with at most 25,000 tokens.', catch: 'What is cut would not be there when wanted.', changes: 3, dollars: 10, after: 7.5, difference: 2.5, share: 0.25 },
    { id: 'fresh', title: 'New conversation after a long pause', what: 'After an hour away, a note carries on.', catch: 'This assumes the old conversation was not needed.', changes: 4, dollars: 10, after: 13, difference: -3, share: -0.3 },
  ]), paint);
  const said = flat(text);
  assert.match(text, /What your own last 30 days would have cost with one change/);
  assert.match(said, /12 requests in the logs, Dec 2, 2026 to Dec 20, 2026, \$10\.00 at API list prices/);
  assert.match(said, /a call Claude Code only records as a whole conversation can't be replayed\./);
  assert.match(said, /They overlap, so don't add them up\. Each is a rough upper limit, not a promised saving\./);
  assert.match(said, /Would have cost \$7\.50 instead of \$10\.00: \$2\.50 less \(25%\)\./);
  assert.match(said, /Would have cost \$13\.00 instead of \$10\.00: \$3\.00 MORE \(30%\)\./);
  // The assumption travels with its own result, in quiet text.
  assert.match(said, /This assumes the old conversation was not needed\./);
  // Given order is kept, because the most interesting change may not be the cheapest.
  assert.ok(text.indexOf('Start each conversation smaller') < text.indexOf('New conversation after a long pause'));
  assert.doesNotMatch(text, /savings|saved you|you saved|change model/i);
});

test('the diet shows the biggest unused skills, the files, the servers and the next command', () => {
  const text = describeDiet(aDiet(), paint);
  const said = flat(text);
  assert.match(said, /A conversation starts with about 24,000 tokens before you type anything/);
  assert.match(said, /40 installed, 40 in Claude's list, about 7,000 tokens of descriptions\./);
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
  assert.doesNotMatch(text, /savings|saved you|you saved|change model/i);
});

test('the diet says what hiding would take off, and warns when the logs cover too few days', () => {
  const plan = aDiet({
    activeDays: 2,
    skills: { ...aDiet().skills, saves: { tokens: 2400, dollars: 1.75 } },
  });
  const said = flat(describeDiet(plan, paint));
  assert.match(said, /Hiding them would take about 2,400 tokens off every request, up to \$1\.75 over the 2 days of AI work in the logs\./);
  assert.match(said, /The logs hold only 2 days of AI work, so a skill you use once a month would look unused\./);
});

test('the diet gives the undo command after applying, and the apply command after undoing', () => {
  const applied = flat(describeDiet(aDiet({ mode: 'applied', file: '/home/me/.claude/settings.json', changed: true, hidden: ['skill-1', 'skill-2'] }), paint));
  assert.match(applied, /I hid 2 skills in \/home\/me\/\.claude\/settings\.json\. No skill was moved or edited, and \/name still works for every one of them\./);
  assert.match(applied, /To put them back: compressly shrink --diet --undo/);
  assert.doesNotMatch(applied, /Nothing has changed/);

  const undone = flat(describeDiet(aDiet({ mode: 'undone', file: '/home/me/.claude/settings.json', changed: true, hidden: ['skill-1'] }), paint));
  assert.match(undone, /1 skill is listed again in \/home\/me\/\.claude\/settings\.json\. Nothing else was touched\./);
  assert.match(undone, /To hide them again: compressly shrink --diet --apply/);
});
