// What the window shows for a bill. The numbers are made up so that each mistake would be visible.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.matchMedia ??= () => ({ matches: false }); // the drawing code asks for this as it loads
const { billScreen } = await import('../web/bill.js');

const esc = (value) => String(value).replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);
const entry = (id, kind, dollars) => ({ id, kind, dollars, share: dollars / 40, count: 1, title: id, why: 'why', fix: 'fix' });
const bill = (changes) => ({
  days: 30, from: 0, to: 0, dollars: 40, parts: { read: 10, write: 26, output: 2, input: 0, unlisted: 2 },
  waste: [entry('cold', 'measured', 4), entry('model', 'ceiling', 20)], redone: 4, redoneShare: 0.1,
  projects: [{ project: '<img src=x>', dollars: 40 }], models: [], files: [], unpriced: { requests: 0, models: [] },
  before: { enough: false, reason: 'Not yet.' }, skipped: { files: 0, lines: 0 }, pricesReadOn: '2026-12-21', ...changes,
});
const shown = (changes, project = null) => billScreen({ days: 30, reading: false, error: '', project, bill: bill(changes) }, esc);

test('upper limits say "up to", measured waste does not, and shares are right', () => {
  const page = shown();
  assert.match(page, /up to<\/small> \$20\.00/);
  assert.doesNotMatch(page, /up to<\/small> \$4\.00/);
  assert.match(page, /\$10\.00<\/data><data>25%/);
  assert.match(page, /10% of the bill/);
  assert.match(page, /only as a total/);
});

test('other tools are shown apart from the total, with missing prices said out loud', () => {
  assert.doesNotMatch(shown({ others: null }), /other AI tools/);
  const tool = { tool: 'antigravity', dollars: 3, tokens: 5000, requests: 9, unpriced: 2, models: [] };
  const page = shown({ others: { from: '2026-12-15', to: '2026-12-21', tools: [tool, { ...tool, tool: 'droid', dollars: 0, unpriced: 9 }] } });
  assert.match(page, /antigravity, 9 requests, 5,000 tokens\. 2 requests had no price/);
  assert.match(page, /\$3\.00/);
  assert.match(page, /droid.*no price<\/data>/);
  assert.match(page, /Dec 15, 2026 to Dec 21, 2026\. This is not part of the total/);
  assert.match(page, /aria-label="\$40\.00"/);
});

test('names from files are escaped, and gaps in the bill are said out loud', () => {
  assert.doesNotMatch(shown(), /<img/);
  assert.doesNotMatch(shown(), /incomplete|no price here/);
  const page = shown({ skipped: { files: 2, lines: 0 }, unpriced: { requests: 3, models: ['claude-new'] } });
  assert.match(page, /incomplete: 2 log files/);
  assert.match(page, /3 requests had no price here/);
});

test('most-read files escape names, link open-project files, and offer Shrink only for matching code files', () => {
  const files = [
    { project: 'app', path: 'src/app.js', reads: 4, tokens: 12000, dollars: 0.42 },
    { project: 'app', path: 'README.md', reads: 2, tokens: 3000, dollars: 0.05 },
    { project: 'other', path: '<svg onload=1>.js', reads: 1, tokens: 500, dollars: 0.01 },
  ];
  const bare = shown({ files });
  assert.match(bare, /Most-read files/);
  assert.match(bare, /up to<\/small> \$0\.42/);
  assert.match(bare, /4 reads, ~12,000 tokens/);
  assert.doesNotMatch(bare, /<svg/);
  assert.doesNotMatch(bare, /Shrink these files first/);

  const project = {
    name: 'app',
    files: [
      { path: 'src/app.js', code: true, test: false },
      { path: 'README.md', code: false, test: false },
    ],
  };
  const open = shown({ files }, project);
  assert.match(open, /data-act="file" data-path="src\/app\.js"/);
  assert.match(open, /data-act="shrinkhot"/);
  assert.match(open, /1 most-read code file in app/);
});
