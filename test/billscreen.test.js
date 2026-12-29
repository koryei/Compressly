// What the window shows for a bill. The numbers are made up so that each mistake would be visible.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.matchMedia ??= () => ({ matches: false }); // the drawing code asks for this as it loads
const { billScreen, billStatus, money } = await import('../web/bill.js');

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

const BAD = '<img onerror=x>';
const start = {
  sessions: 3, tokens: 32_000, smallest: 30_000, largest: 40_000, dollars: 6, share: 0.15, other: 1000,
  parts: [
    { kind: 'rules', name: `rules ${BAD}`, tokens: 4000 },
    { kind: 'mcp', name: `server ${BAD}`, tokens: 3000 },
    { kind: 'tools', name: `server ${BAD}`, tokens: 2000 },
  ],
};
const replay = (difference) => ({
  id: 'start', title: `title ${BAD}`, what: `what ${BAD}`, catch: `catch ${BAD}`, changes: 1, dollars: 40, after: 40 - difference, difference, share: difference / 40,
});
const replayOf = (scenarios, changes) => billScreen({
  days: 30, reading: false, error: '', project: null, bill: bill(), simulating: false, simError: '',
  sim: { days: 30, dollars: 40, unpriced: 0, scenarios, skipped: { files: 0, lines: 0 }, ...changes },
}, esc);
const simulated = (...differences) => replayOf(differences.map(replay));
const compact = (thousands, difference) => ({
  ...replay(difference), id: `compact-${thousands}`, title: `Compact at ${thousands},000 tokens`,
  what: `Summarised once it passes ${thousands},000 tokens, down to less.`, catch: 'What a summary loses is not counted.',
});

test('every name and sentence that came from the logs is escaped', () => {
  const tools = [{ tool: `tool ${BAD}`, results: 2, tokens: 5000, dollars: 1 }];
  const pages = [shown({ start, tools }), simulated(1), billScreen({ days: 30, bill: bill(), simError: BAD }, esc)];
  for (const page of pages) assert.doesNotMatch(page, /<img/);
  // A server's instructions and its tool names are one item, and the rest of the start is said to be unknown.
  assert.match(pages[0], /server &#60;img onerror=x&#62;, MCP server<\/span><data>~5,000 tokens/);
  assert.match(pages[0], /Not itemised in the logs<\/span><data>~1,000<\/data><data>10%/);
  assert.match(pages[0], /\$6\.00, 15% of the bill/);
});

test('a report without the newer parts still draws', () => {
  const page = shown();
  const newer = /<h2>What (every conversation|fills|the AI)/;
  assert.doesNotMatch(page, newer);
  assert.match(page, /Try changes on my logs/);
  assert.doesNotMatch(shown({ start: null, tools: [], pictures: { count: 0 }, outputs: { replies: 0 } }), newer);
  assert.doesNotMatch(shown({ start: { ...start, parts: [], other: 0 } }), /class="stack" aria-hidden="true"><\/div>|NaN|undefined/);
});

test('a change that costs more reads and looks like more, not like a saving', () => {
  const [, dearer, cheaper] = simulated(-0.02, 10).split('<li class=');
  assert.match(dearer, /^"dearer">[\s\S]*\$0\.02 more[\s\S]*class="extra"[\s\S]*\$40\.02 instead of \$40\.00/);
  assert.doesNotMatch(dearer, /less|class="gone"/);
  assert.match(cheaper, /^"less">[\s\S]*\$10\.00 less[\s\S]*class="gone"/);
  assert.doesNotMatch(cheaper, /class="extra"/);
  assert.match(simulated(1), /don't add them up/);
});

test('the compaction sizes share one card and one explanation, whichever of them there are', () => {
  const page = replayOf([replay(1), compact(150, -3), compact(200, 2), compact(300, -1)]);
  assert.equal(page.match(/<h3>Compact earlier<\/h3>/g).length, 1);
  assert.equal(page.match(/once it passes the size on each line below/g).length, 1);
  assert.equal(page.match(/What a summary loses/g).length, 1);
  assert.match(page, /At 150,000 tokens<\/h4><p class="amount">\$3\.00 more[\s\S]*At 200,000 tokens<\/h4><p class="amount">\$2\.00 less[\s\S]*At 300,000 tokens<\/h4><p class="amount">\$1\.00 more/);
  assert.doesNotMatch(page, /<li class="dearer"><h3>/); // one size would have cost less
  const two = replayOf([compact(200, -2), compact(300, -1)]);
  assert.match(two, /<li class="dearer"><h3>Compact earlier/);
  assert.doesNotMatch(two, /150,000/);
});

test('no price is said out loud, never shown as free or as nothing to change', () => {
  const tools = [{ tool: 'Bash', results: 2, tokens: 5000, dollars: 0 }];
  const unpriced = shown({ tools, pictures: { count: 1, tokens: 100, dollars: 0 }, unpriced: { requests: 2, models: ['new'] } });
  assert.match(unpriced, /5,000 tokens<\/small><\/span><data>no price</);
  assert.match(unpriced, /100 tokens, no price\./);
  const none = replayOf([], { dollars: 0, unpriced: 7 });
  assert.match(none, /7 requests from the last 30 days had no list price here, so they can't be replayed in dollars/);
  assert.doesNotMatch(none, /would have applied/);
});

test('a third is 33%, small sizes are warned about once, and the status copes with an empty replay', () => {
  const page = shown({ start, outputs: { replies: 1, thinking: 0, calls: 2, other: 0.004 }, ratioMeasured: false });
  assert.match(page, /\$1\.00, 33%<[\s\S]*\$2\.00, 67%</);
  assert.doesNotMatch(page, /Not itemised<\/span>/);
  assert.equal(page.match(/likely low/g).length, 1);
  assert.doesNotMatch(shown({ start, ratioMeasured: true }), /likely low/);
  for (const sim of [{}, { scenarios: [] }]) assert.match(billStatus({ sim }), /nothing to compare/);
  assert.match(billStatus({ sim: { scenarios: [replay(1)] } }), /1 change tried/);
});

test('negative amounts format cleanly, never throw in squares, keyless hides project links, and canvases are aria-hidden', () => {
  assert.equal(money(-0.13), '-$0.13');
  assert.equal(money(-0.001), '-<$0.01');
  assert.doesNotThrow(() => replayOf([{ ...replay(45), after: -5, difference: 45 }]));

  const files = [{ project: 'app', path: 'src/app.js', reads: 4, tokens: 12000, dollars: 0.42 }];
  const project = { name: 'app', files: [{ path: 'src/app.js', code: true, test: false }] };
  const keylessPage = billScreen({ days: 30, reading: false, error: '', project, hasProvider: false, bill: bill({ files }) }, esc);
  assert.doesNotMatch(keylessPage, /data-act="file"/);
  assert.doesNotMatch(keylessPage, /data-act="shrinkhot"/);
  assert.match(keylessPage, /<code>src\/app\.js<\/code>/);

  const page = shown();
  assert.match(page, /<canvas data-sign aria-hidden="true"><\/canvas><canvas data-total aria-hidden="true"><\/canvas>/);
});

test('the switch offers one button, shows only real comparisons, and escapes its errors', () => {
  const view = (changes) => billScreen({ days: 30, reading: false, error: '', project: null, bill: bill(), ...changes }, esc);
  assert.doesNotMatch(view({}), /Send less/);
  const off = { on: false, skills: { hidden: 0 }, progress: null };
  assert.match(view({ helpers: off }), /data-mode="on"[^>]*>Turn it on/);
  assert.match(view({ helpers: off, flipError: '<b>no</b>' }), /&#60;b&#62;no/);
  assert.match(view({ helpers: off, flipping: true }), /aria-busy="true"[^>]*>One moment/);

  const side = (days, startTokens) => ({ days, startTokens, per100: 2, redoneShare: null });
  const on = (after, enough, models = [{ model: '<i>opus</i>', before: side(5, 9000), after }]) => ({ on: true, since: 0, skills: { hidden: 2 }, progress: { enough, daysNeeded: 3, chatsNeeded: 3, before: side(5, 9000), after, models } });
  const early = view({ helpers: on(side(1, 4000), false) });
  assert.match(early, /So far: 1\./);
  assert.doesNotMatch(early, /4,000/, 'too little to compare is not shown as a result');
  const page = view({ helpers: on(side(3, 4000), true) });
  assert.match(page, /&#60;i&#62;opus[\s\S]*9,000 before, 4,000 since/);
  assert.match(view({ helpers: on(side(3, 4000), true, []) }), /nothing fair to compare/);
  assert.match(page, /no data before, no data since/);
  assert.match(page, /data-mode="off"[^>]*>Turn it off/);
});

test('what to do first is escaped, and says "up to" only for a rough limit', () => {
  const steps = [{ text: '<b>canvas</b>', dollars: 4, measured: false }, { text: 'Rest', dollars: 3, measured: true }];
  const page = shown({ steps });
  assert.match(page, /Do this first[\s\S]*up to<\/small> \$4\.00[\s\S]*&#60;b&#62;canvas[\s\S]*<p class="amount">\$3\.00/);
  assert.doesNotMatch(shown({ steps: [] }), /Do this first/);
});
