// Every expected dollar figure here was worked out by hand and written as a number, so a wrong price or rule shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { priceOf, costOfRequest } from '../src/prices.js';
import { analyse, compare } from '../src/waste.js';

const START = new Date(2026, 11, 1, 12, 0).getTime();
const minutes = (count) => START + count * 60_000;
const request = (changes = {}) => ({
  id: 'r', session: 's', project: 'app', model: 'claude-opus-5-6', at: START,
  input: 0, write5m: 0, write1h: 0, read: 0, output: 0, side: false, fast: false, geo: '', compacted: false, added: [],
  ...changes,
});
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message || 'dollars'}: got ${actual}, expected ${expected}`);
const entry = (report, id) => report.waste.find((waste) => waste.id === id);
const measured = (report) => report.waste.filter((waste) => waste.kind === 'measured').map((waste) => waste.id);

// A first request that saves 100,000 tokens, and a second that saves the whole 102,000 again.
const first = (changes) => request({ write1h: 100_000, output: 1000, ...changes });
const again = (changes) => request({ write1h: 102_000, at: minutes(61), ...changes });

test('each model is charged its own list price', () => {
  const table = {
    'fable-5-2': [8, 10, 16, 0.20, 40], 'mythos-5-2': [8, 10, 16, 0.20, 40],
    'fable-5-1': [10, 12.5, 20, 0.25, 50], 'mythos-5-1': [10, 12.5, 20, 0.25, 50],
    'fable-5': [10, 12.5, 20, 1, 50], 'mythos-5': [10, 12.5, 20, 1, 50],
    'opus-5-6': [4, 5, 8, 0.20, 20], 'opus-5-5': [4, 5, 8, 0.20, 20],
    'opus-5': [5, 6.25, 10, 0.50, 25], 'opus-4-8': [5, 6.25, 10, 0.50, 25], 'opus-4-7': [5, 6.25, 10, 0.50, 25],
    'opus-4-6': [5, 6.25, 10, 0.50, 25], 'opus-4-5': [5, 6.25, 10, 0.50, 25],
    'sonnet-5-6': [2, 2.5, 4, 0.10, 10], 'sonnet-5-5': [2, 2.5, 4, 0.10, 10], 'sonnet-5': [2, 2.5, 4, 0.20, 10],
    'sonnet-4-6': [3, 3.75, 6, 0.30, 15], 'sonnet-4-5': [3, 3.75, 6, 0.30, 15],
    'haiku-5-5': [0.10, 0.125, 0.20, 0.01, 0.50], 'haiku-4-5': [1, 1.25, 2, 0.10, 5],
  };
  for (const [name, [input, write5m, write1h, read, output]] of Object.entries(table)) {
    assert.deepEqual({ ...priceOf(`claude-${name}`, 1000) }, { input, write5m, write1h, read, output }, name);
  }
});

test('a name that only looks like a known model is left unpriced', () => {
  for (const name of ['claude-opus-5-9', 'claude-opus-5-6-fast', 'claude-sonnet-5-6x', 'us.claude-opus-5-6', 'claude-opus', '<synthetic>', 'constructor', undefined]) {
    assert.equal(priceOf(name, 1000), null, String(name));
  }
  assert.equal(priceOf('claude-opus-5-6[1m]', 1000).input, 4);
  assert.equal(priceOf('claude-haiku-4-5-20251001', 1000).input, 1);
  assert.equal(priceOf('claude-sonnet-4-5-20250929[1m]', 1000).input, 3);
  assert.equal(priceOf('claude-opus-5-20260101', 1000).input, 5);
});

test('Haiku 5.5 costs more for the whole request once the prompt passes 100,000', () => {
  // 40,000 new, 20,000 saved and 40,000 re-read is exactly 100,000: still the low price.
  const short = request({ model: 'claude-haiku-5-5', input: 40_000, write5m: 20_000, read: 40_000, output: 1_000_000 });
  near(costOfRequest(short).total, 0.004 + 0.0025 + 0.0004 + 0.5);
  const long = costOfRequest({ ...short, read: 40_001 });
  near(long.total, 0.02 + 0.0125 + 0.00200005 + 2.5);
  near(long.output, 2.5);
});

test('a request is priced part by part, with US-only running at 1.1 times and fast mode unpriced', () => {
  const big = request({ input: 100_000, write5m: 200_000, write1h: 100_000, read: 1_000_000, output: 50_000 });
  const cost = costOfRequest(big);
  near(cost.input, 0.4); near(cost.write, 1.8); near(cost.read, 0.2); near(cost.output, 1); near(cost.total, 3.4);
  near(costOfRequest({ ...big, geo: 'us' }).total, 3.74);
  near(costOfRequest({ ...big, geo: 'global' }).total, 3.4);
  assert.equal(costOfRequest({ ...big, fast: true }), null);
});

test('saving a conversation again after a break longer than an hour is "cold"', () => {
  const report = analyse([first(), again()]);
  assert.deepEqual(measured(report), ['cold']);
  near(entry(report, 'cold').dollars, 0.7722); // 99,000 redone x ($8 save - $0.20 read)
  assert.equal(entry(report, 'cold').count, 1);
  near(report.redone, 0.7722);
});

test('a break the cache survives is not blamed for the rewrite', () => {
  for (const wait of [59, 60]) {
    assert.deepEqual(measured(analyse([first(), again({ at: minutes(wait) })])), ['lost'], `${wait} minutes`);
  }
});

test('with only 5-minute saves, the cache lasts 5 minutes', () => {
  const short = first({ write1h: 0, write5m: 100_000 });
  const late = analyse([short, again({ write1h: 0, write5m: 102_000, at: minutes(6) })]);
  assert.deepEqual(measured(late), ['cold']);
  near(late.redone, 0.4752); // 99,000 x ($5 - $0.20)
  assert.deepEqual(measured(analyse([short, again({ write1h: 0, write5m: 102_000, at: minutes(5) })])), ['lost']);
});

test('a request that only reads does not shorten how long the cache lives', () => {
  const reading = request({ read: 100_000, at: minutes(1) });
  assert.deepEqual(measured(analyse([first(), reading, again({ at: minutes(11) })])), ['lost']);
  assert.deepEqual(measured(analyse([first(), reading, again({ at: minutes(62) })])), ['cold']);
});

test('a conversation that got a little shorter is not a rewrite when it saved almost nothing', () => {
  assert.deepEqual(measured(analyse([first(), request({ read: 69_000, write1h: 1000, at: minutes(1) })])), []);
});

test('the rewrite is priced at the request\'s own mix of 5-minute and 1-hour saves', () => {
  const report = analyse([first(), again({ write1h: 51_000, write5m: 51_000 })]);
  near(report.redone, 0.6237); // 99,000 x ($6.50 average save - $0.20)
});

test('a model change is the reason even after a long break, and a long-context mark is not a change', () => {
  const report = analyse([first(), again({ model: 'claude-sonnet-5-6', at: minutes(120) })]);
  assert.deepEqual(measured(report), ['switch']);
  near(report.redone, 0.3861); // 99,000 x ($4 - $0.10) at the new model's price
  assert.deepEqual(measured(analyse([first(), again({ model: 'claude-opus-5-6[1m]', at: minutes(1) })])), ['lost']);
});

test('saving only 20,000 more than the conversation grew is not a rewrite; one token more is', () => {
  // Grew by 2,000 after 1,000 of output, so up to 23,000 saved is ordinary.
  const small = first({ write1h: 30_000 });
  assert.deepEqual(measured(analyse([small, again({ write1h: 23_000, read: 9000 })])), []);
  const over = analyse([small, again({ write1h: 23_001, read: 8999 })]);
  near(over.redone, 0.1560078); // 20,001 x $7.80
});

test('a conversation that fell below 60% of its size is not a rewrite', () => {
  assert.deepEqual(measured(analyse([first(), again({ write1h: 59_999 })])), []);
  near(analyse([first(), again({ write1h: 60_000 })]).redone, 0.4602); // 59,000 x $7.80
});

test('saving after a compaction counts as a ceiling, not as a rewrite', () => {
  const report = analyse([first(), again({ compacted: true, at: minutes(120) })]);
  assert.deepEqual(report.waste.map((waste) => waste.id), ['compaction']); // a ceiling, nothing measured
  near(entry(report, 'compaction').dollars, 0.816); // all 102,000 saved x $8
  assert.equal(report.redone, 0);
});

test('only reading past 150,000 counts toward long conversations', () => {
  near(entry(analyse([request({ read: 200_000 })]), 'long').dollars, 0.01); // 50,000 x $0.20
  // The context is 190,000, but no saved content past 150,000 was read.
  assert.equal(entry(analyse([request({ read: 150_000, write1h: 40_000 })]), 'long'), undefined);
});

test('a long result is charged for being saved, then for each re-read until a compaction', () => {
  const turn = (at, changes) => request({ at: minutes(at), read: 100_000, ...changes });
  const report = analyse([
    turn(0, { read: 90_000, write1h: 10_000, added: [{ tool: 'Bash', tokens: 6000 }, { tool: 'Read', tokens: 5000 }] }),
    turn(1), turn(2),
    turn(3, { compacted: true }), turn(4),
  ]);
  near(entry(report, 'output').dollars, 0.0504); // 6,000 x $8, then two re-reads at 6,000 x $0.20
  assert.equal(entry(report, 'output').count, 1);
});

test('an oversized result estimate never costs more than what the request really saved and read', () => {
  const report = analyse([
    request({ write1h: 10_000, added: [{ tool: 'Read', tokens: 900_000 }] }),
    request({ at: minutes(1), read: 10_000 }),
  ]);
  near(entry(report, 'output').dollars, 0.082); // 10,000 x $8 + 10,000 x $0.20
  assert.ok(entry(report, 'output').share <= 1);
});

test('an unpriced request is part of the history but adds no money', () => {
  const report = analyse([
    request({ write1h: 10_000 }),
    request({ model: 'claude-opus-5-9', at: minutes(1), write1h: 100_000, output: 1000 }),
    request({ at: minutes(2), read: 40_000, write1h: 62_000 }),
  ]);
  // Only against the unpriced request is the third one a rewrite: 59,000 x $7.80.
  assert.deepEqual(measured(report), ['switch']);
  near(report.redone, 0.4602);
  assert.deepEqual(report.unpriced, { requests: 1, models: ['claude-opus-5-9'] });
  near(report.dollars, 0.08 + 0.504);
  assert.equal(report.requests, 3);
  assert.deepEqual(report.models.map((model) => [model.model, model.requests]), [['claude-opus-5-6', 2]]);

  const fast = analyse([first(), again({ fast: true })]);
  assert.deepEqual(measured(fast), []);
  near(fast.dollars, 0.82);
});

test('sessions running side by side are not read as one conversation', () => {
  const sonnet = { session: 'b', model: 'claude-sonnet-5-6' };
  const report = analyse([
    first({ session: 'a' }),
    request({ ...sonnet, at: minutes(1), write1h: 90_000 }),
    request({ session: 'a', at: minutes(2), read: 100_000, write1h: 2000 }),
    request({ ...sonnet, at: minutes(3), read: 90_000, write1h: 1000 }),
  ]);
  assert.deepEqual(measured(report), []);
  assert.equal(report.sessions, 2);
});

test('a subagent logged in the same session is not read as a rewrite of the main conversation', () => {
  const helper = request({ model: 'claude-haiku-5-5', write5m: 90_000, side: true, at: minutes(1) });
  const report = analyse([first(), helper, request({ read: 101_000, write1h: 1000, at: minutes(2) })]);
  assert.deepEqual(measured(report), []);
  assert.equal(report.sessions, 1);
});

test('the parts add up to the total, and models and projects are listed dearest first', () => {
  const report = analyse([
    request({ model: 'claude-sonnet-5-6', project: 'small', input: 100_000 }),
    request({ session: 't', project: 'big', write5m: 200_000, read: 1_000_000, output: 50_000, at: minutes(5) }),
  ]);
  near(report.dollars, 2.4);
  near(report.parts.input, 0.2); near(report.parts.write, 1); near(report.parts.read, 0.2); near(report.parts.output, 1);
  near(report.parts.input + report.parts.write + report.parts.read + report.parts.output, report.dollars);
  assert.deepEqual(report.models.map((model) => model.model), ['claude-opus-5-6', 'claude-sonnet-5-6']);
  assert.deepEqual(report.projects.map((project) => project.project), ['big', 'small']);
  assert.deepEqual([report.from, report.to], [START, minutes(5)]);
});

test('findings are dearest first, only measured ones make up "redone", and the wording is safe to show', () => {
  const report = analyse([
    first({ added: [{ tool: 'Bash', tokens: 50_000 }] }),
    again(),
    again({ at: minutes(62), model: 'claude-opus-5' }),
    again({ at: minutes(62.5), model: 'claude-opus-5' }),
    again({ at: minutes(63), model: 'claude-opus-5', read: 200_000, write1h: 150_000 }),
    again({ at: minutes(64), model: 'claude-opus-5', compacted: true }),
  ]);
  assert.deepEqual(report.waste.map((waste) => waste.id).sort(), ['cold', 'compaction', 'long', 'lost', 'output', 'switch']);
  const amounts = report.waste.map((waste) => waste.dollars);
  assert.deepEqual(amounts, [...amounts].sort((a, b) => b - a));
  near(report.redone, report.waste.filter((waste) => ['cold', 'switch', 'lost'].includes(waste.id)).reduce((sum, waste) => sum + waste.dollars, 0));
  near(report.redoneShare, report.redone / report.dollars);
  for (const waste of report.waste) {
    near(waste.share, waste.dollars / report.dollars, waste.id);
    assert.doesNotMatch(`${waste.title}${waste.why}${waste.fix}`, /—/, waste.id);
    if (waste.kind === 'ceiling') assert.match(waste.why, /rough upper limit/, waste.id);
  }
});

test('a period with unpriced requests is not compared, because it would look like a fall in cost', () => {
  const days = (model) => analyse([0, 1, 2].map((day) => request({ model, at: START + day * 86_400_000, output: 1000 })));
  assert.equal(compare(days('claude-opus-5-6'), days('claude-opus-5-6')).enough, true);
  assert.equal(compare(days('claude-opus-6'), days('claude-opus-5-6')).enough, false);
  assert.equal(compare(days('claude-opus-5-6'), days('claude-opus-6')).enough, false);
});

test('new text after going back a step is not called a second save', () => {
  const back = request({ at: minutes(1), read: 120_000, write1h: 40_000 });
  assert.deepEqual(measured(analyse([first({ write1h: 200_000 }), back])), []);
});

test('a costly return is found when it starts a new log file', () => {
  const previous = first();
  assert.deepEqual(measured(analyse([again({ session: 'new', previous })])), ['cold']);
  assert.deepEqual(measured(analyse([again({ session: 'new' })])), []);
});

test('requests before the period explain what follows, but are not on the bill', () => {
  const report = analyse([first(), request({ read: 100_000, at: minutes(20) }), again({ at: minutes(50) })], { since: minutes(10) });
  assert.deepEqual(measured(report), ['lost']); // 30 minutes after a 1-hour save, so it had not expired
  assert.equal(report.requests, 2);
  near(report.dollars, 0.02 + 0.816);
});

test("what only Claude Code's own total knows is added once, and only for sessions inside the period", () => {
  const chat = [first({ conversation: 's' }), request({ conversation: 's', side: true, session: 'helper', model: 'claude-haiku-4-5', input: 1000, at: minutes(1) })];
  const record = { conversation: 's', from: START, at: minutes(2), models: { 'claude-opus-5-6[1m]': 1, 'claude-haiku-4-5': 0.001 } };
  const report = analyse(chat, { since: START, records: [record] });
  near(report.parts.unlisted, 0.18); // $1.00 less the $0.82 we can see
  near(report.dollars, 1.001);
  near(report.projects[0].dollars, 1.001);
  assert.equal(report.sessions, 1);
  near(analyse(chat, { since: START, records: [{ ...record, from: START - 1 }] }).parts.unlisted, 0);
});

test('a few unpriced requests do not stop a comparison', () => {
  const period = (count) => ({ requests: 100, activeDays: 3, dollars: 9, redoneShare: 0, unpriced: { requests: count, models: [] } });
  assert.equal(compare(period(5), period(0)).enough, true);
  assert.equal(compare(period(0), period(6)).enough, false);
});

test("Claude Code's guessed price for a model we don't know is not used", () => {
  const record = { conversation: 's', from: START, at: minutes(2), models: { 'claude-opus-5-6': 1, 'Local-35B': 6.65 } };
  const report = analyse([first({ conversation: 's' })], { records: [record] });
  near(report.dollars, 1);
  assert.deepEqual(report.models.map((model) => model.model), ['claude-opus-5-6']);
});

test('days are counted by the local calendar', () => {
  const at = (day, hour, minute) => request({ at: new Date(2026, 11, day, hour, minute).getTime() });
  assert.equal(analyse([at(1, 0, 1), at(1, 23, 59)]).activeDays, 1);
  assert.equal(analyse([at(1, 23, 59), at(2, 0, 1)]).activeDays, 2);
});

test('no requests gives an empty report with no NaN', () => {
  assert.deepEqual(analyse([]), {
    requests: 0, sessions: 0, activeDays: 0, from: null, to: null, dollars: 0, unpriced: { requests: 0, models: [] },
    parts: { read: 0, write: 0, output: 0, input: 0, unlisted: 0 }, models: [], projects: [], files: [], waste: [], redone: 0, redoneShare: 0,
  });
});

test('most-read files price saving and re-reading until compaction, capped proportionally to real tokens', () => {
  const report = analyse([
    request({ at: minutes(0), write1h: 10_000, added: [{ tool: 'Read', tokens: 6000, file: 'src/a.js' }, { tool: 'Bash', tokens: 4000, file: 'src/b.js' }] }),
    request({ at: minutes(1), read: 100_000 }),
    request({ at: minutes(2), compacted: true, read: 50_000 }),
    request({ at: minutes(3), read: 50_000 }),
  ]);
  assert.deepEqual(report.files.map((item) => [item.project, item.path, item.reads, item.tokens]), [
    ['app', 'src/a.js', 1, 6000],
    ['app', 'src/b.js', 1, 4000],
  ]);
  near(report.files[0].dollars, 0.0492); // 6,000 x $8 + 6,000 x $0.20
  near(report.files[1].dollars, 0.0328); // 4,000 x $8 + 4,000 x $0.20

  // Oversized file estimates are scaled together so they never exceed what the request actually saved or read.
  const capped = analyse([
    request({ at: minutes(0), write1h: 10_000, added: [{ tool: 'Read', tokens: 60_000, file: 'src/a.js' }, { tool: 'Read', tokens: 40_000, file: 'src/b.js' }] }),
    request({ at: minutes(1), read: 10_000 }),
  ]);
  near(capped.files[0].dollars, 0.0492);
  near(capped.files[1].dollars, 0.0328);
});

test('files with the same name in different projects stay apart, and pre-period reads stay out', () => {
  const report = analyse([
    request({ session: 'a', project: 'one', at: minutes(0), write1h: 10_000, added: [{ tool: 'Read', tokens: 5000, file: 'README.md' }] }),
    request({ session: 'a', project: 'one', at: minutes(10), write1h: 10_000, added: [{ tool: 'Read', tokens: 2000, file: 'README.md' }] }),
    request({ session: 'b', project: 'two', at: minutes(11), write1h: 10_000, added: [{ tool: 'Read', tokens: 4000, file: 'README.md' }] }),
  ], { since: minutes(5) });
  assert.deepEqual(report.files.map((item) => [item.project, item.path, item.reads, item.tokens]), [
    ['two', 'README.md', 1, 4000],
    ['one', 'README.md', 1, 2000],
  ]);
});

test('two periods are compared only when both have 3 days of work', () => {
  const unpriced = { requests: 0, models: [] };
  const now = { requests: 100, activeDays: 3, dollars: 9, redoneShare: 0.1, unpriced };
  const before = { requests: 100, activeDays: 4, dollars: 20, redoneShare: 0.25, unpriced };
  assert.deepEqual(compare(now, before), { enough: true, dollarsPerActiveDay: [5, 3], redoneShare: [0.25, 0.1] });
  for (const [a, b] of [[{ ...now, activeDays: 2 }, before], [now, { ...before, activeDays: 2 }]]) {
    const result = compare(a, b);
    assert.equal(result.enough, false);
    assert.match(result.reason, /3 days/);
  }
});
