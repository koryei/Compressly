// The simulator says what a change would have cost. The expected numbers here are worked out by hand, line by
// line, so that they don't lean on the code they check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeSimulation, simulate } from '../src/simulate.js';

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 11, 1, 9);
const START = { tokens: 40_000, parts: [] };

// Claude Opus 5.6 list prices, dollars per million tokens, typed out again on purpose.
const READ = 0.20;
const SAVE = 8; // the 1-hour cache
const OUT = 20;
const usd = (read, save, output = 1_000) => (read * READ + save * SAVE + output * OUT) / 1e6;

function request(minute, read, save, more = {}) {
  return {
    id: `r${minute}`, session: 's', conversation: 's', side: false, at: T0 + minute * MINUTE, model: 'claude-opus-5-6',
    input: 0, write5m: 0, write1h: save, read, output: 1_000, fast: false, geo: '', compacted: false, start: START, added: [],
    ...more,
  };
}

const byId = (result) => Object.fromEntries(result.scenarios.map((scenario) => [scenario.id, scenario]));
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: got ${actual}, expected ${expected}`);

// 40,000 tokens: 7,000 of skills, 5,000 of rules and 2,000 + 3,000 from an MCP server are the person's own.
const ITEMISED = {
  tokens: 40_000,
  parts: [
    { kind: 'system', name: '', tokens: 9_000 }, { kind: 'skills', name: '', tokens: 7_000 },
    { kind: 'rules', name: 'CLAUDE.md', tokens: 5_000 }, { kind: 'mcp', name: 'fizzy', tokens: 2_000 },
    { kind: 'tools', name: 'fizzy', tokens: 3_000 }, { kind: 'tools', name: '', tokens: 4_000 },
    { kind: 'agents', name: '', tokens: 1_000 },
  ],
};

// A big command result, then a big screenshot, then a return after three hours that saves everything again.
const mixed = () => [
  request(0, 0, 50_000),
  request(1, 50_000, 10_000, { added: [{ tool: 'Bash', tokens: 8_000, short: 2_000 }] }),
  // 2000 x 1000 pixels is 72 x 36 patches = 2,592 tokens; at 1000 x 500 it is 36 x 18 = 648. So 1,944 fewer.
  request(2, 60_000, 4_000, { added: [{ tool: 'Read', tokens: 2_592, pictures: [[2000, 1000]] }] }),
  request(182, 0, 66_000),
];
const MIXED = usd(0, 50_000) + usd(50_000, 10_000) + usd(60_000, 4_000) + usd(0, 66_000);

test('smaller start: the cut part is charged as what it really was, also on a cold return', () => {
  const result = simulate(mixed(), { since: T0 });
  near(result.dollars, MIXED, 'dollars');
  const { start } = byId(result);
  // 15,000 tokens less: saved on the first request and on the cold return, read on the two between.
  near(start.difference, 15_000 * (SAVE + READ + READ + SAVE) / 1e6, 'saving');
  near(start.after, MIXED - start.difference, 'after');
  assert.equal(start.changes, 1);
});

test('lean start: the skill list and MCP servers come off, rules and Claude Code\'s own tools stay', () => {
  const requests = [
    ...mixed().map((row) => ({ ...row, start: ITEMISED })),
    request(3, 0, 50_000, { id: 'other', session: 'other', conversation: 'other' }), // nothing itemised: left alone
  ];
  const result = simulate(requests, { since: T0 });
  assert.deepEqual(result.scenarios.slice(0, 2).map((scenario) => scenario.id), ['lean', 'start']);
  const { lean } = byId(result);
  // 7,000 + 2,000 + 3,000: saved on the first request and the cold return, read on the two between.
  near(lean.difference, 12_000 * (SAVE + READ + READ + SAVE) / 1e6, 'saving');
  assert.equal(lean.changes, 1);
  assert.match(lean.what, /estimated 12,000 tokens/);
  assert.match(lean.catch, /more than a diet would/);
});

test('the 25,000 start says how much of yours it would take, and when it cannot be reached', () => {
  const catchFor = (start) => byId(simulate([request(0, 0, 60_000, { start })], { since: T0 })).start.catch;
  // 17,000 of the 40,000 are yours, so the 15,000 to cut can come out of them.
  const reachable = catchFor(ITEMISED);
  assert.match(reachable, /40,000 tokens .* about 17,000 are yours .* 23,000 are Claude Code's own/);
  assert.match(reachable, /cutting about 15,000 of yours/);
  // With 16,000 more of Claude Code's own, 39,000 would be left even with all of yours gone.
  const bigger = { tokens: 56_000, parts: [...ITEMISED.parts, { kind: 'system', name: '', tokens: 16_000 }] };
  const unreachable = catchFor(bigger);
  assert.match(unreachable, /^25,000 looks out of reach/);
  assert.match(unreachable, /56,000 tokens .* about 17,000 are yours .* 39,000 are/);
  assert.match(catchFor(START), /isn't known/);
});

test('the requests passed in are not changed, not even the start a whole conversation shares', () => {
  const freeze = (value) => {
    if (value && typeof value === 'object') Object.values(value).forEach(freeze);
    return Object.freeze(value);
  };
  const requests = [...mixed(), ...long().slice(1)].map((row) => ({ ...row, start: ITEMISED }));
  assert.doesNotThrow(() => simulate(freeze(requests), { since: T0 }));
});

test('smaller pictures and shortened results: saved once, read back, and saved again after a long break', () => {
  const { pictures, compress } = byId(simulate(mixed(), { since: T0 }));
  near(pictures.difference, 1_944 * (SAVE + SAVE) / 1e6, 'pictures');
  assert.equal(pictures.changes, 1);
  // 6,000 tokens: saved, then read once, then saved again on the cold return.
  const gain = 6_000 * (SAVE + READ + SAVE) / 1e6;
  near(compress.difference, gain, 'compress');
  // Opening the full copy brings back all 8,000 tokens, after one more request that reads 54,000.
  const reopening = (8_000 * SAVE + 54_000 * READ + 8_000 * READ + 8_000 * SAVE) / 1e6;
  assert.ok(compress.catch.includes(`about ${Math.round(100 * gain / reopening)}% of the shortened results`), compress.catch);
});

test('new conversation after a pause: a smaller one, plus the note', () => {
  const { fresh } = byId(simulate(mixed(), { since: T0 }));
  // New on return: 66,000 - 64,000 - the 1,000 answered = 1,000. So 40,000 + 2,000 + 1,000 are saved.
  const note = (64_000 * READ + 2_000 * OUT) / 1e6;
  near(fresh.after, MIXED - usd(0, 66_000) + usd(0, 43_000) + note, 'after');
  assert.equal(fresh.changes, 1);
  assert.match(fresh.what, /^Before you leave/);
  // Asked for on return, the 64,000 are saved again in place of being read, which turns the saving into a loss.
  const onReturn = fresh.after - note + (64_000 * SAVE + 2_000 * OUT) / 1e6;
  assert.ok(onReturn > MIXED && fresh.after < MIXED);
  assert.ok(fresh.catch.endsWith(`it would have cost $${(onReturn - MIXED).toFixed(2)} more than you really spent.`), fresh.catch);
});

test('a note asked for on return finds cached what your own return found cached', () => {
  const requests = [request(0, 0, 200_000), request(120, 20_000, 181_000)];
  const { fresh } = byId(simulate(requests, { since: T0 }));
  const onReturn = fresh.after - (200_000 * READ + 2_000 * OUT) / 1e6 + (20_000 * READ + 180_000 * SAVE + 2_000 * OUT) / 1e6;
  const spent = usd(0, 200_000) + usd(20_000, 181_000);
  assert.ok(fresh.catch.endsWith(`cost $${Math.abs(onReturn - spent).toFixed(2)} ${onReturn > spent ? 'more' : 'less'} than you really spent.`), fresh.catch);
});

test('a change that would have cost more says so', () => {
  // The conversation is still tiny when the break happens, so a new one is no smaller and the note is pure cost.
  const { fresh } = byId(simulate([request(0, 0, 41_000), request(120, 0, 42_000)], { since: T0 }));
  near(fresh.difference, -(41_000 * READ + 2_000 * OUT) / 1e6, 'difference');
  assert.ok(fresh.share < 0);
});

// The conversation passes 150,000 shortly before the end, so there is no time to earn back the summary.
const long = () => [request(0, 0, 100_000), request(1, 100_000, 60_000), request(2, 160_000, 2_000), request(3, 162_000, 2_000)];
const LONG = usd(0, 100_000) + usd(100_000, 60_000) + usd(160_000, 2_000) + usd(162_000, 2_000);
const SUMMARY = (160_000 * READ + 5_000 * OUT) / 1e6;

test('compacting at 150,000: the summary, the fresh save and the smaller reads', () => {
  const result = simulate(long(), { since: T0 });
  near(result.dollars, LONG, 'dollars');
  const scenarios = byId(result);
  const compact = scenarios['compact-150'];
  // With no compaction in the logs, 40,000 + 20,000 = 60,000 tokens are left after the summary.
  near(compact.after, usd(0, 100_000) + usd(100_000, 60_000) + usd(0, 60_000) + SUMMARY + usd(60_000, 2_000), 'after');
  assert.ok(compact.difference < 0, 'this one costs more, and is shown that way');
  assert.equal(compact.changes, 1);
  assert.match(compact.what, /assumed size/);
  assert.ok(!scenarios['compact-200'] && !scenarios['compact-300'], 'a limit never reached is left out');
});

test('your own compaction is not repeated when the conversation was already summarised', () => {
  // Your real one left 55,000 tokens, 20,000 of them (instructions and tools) still read from the cache.
  const requests = [...long(), request(4, 20_000, 35_000, { compacted: true }), request(5, 55_000, 2_000)];
  const compact = byId(simulate(requests, { since: T0 }))['compact-150'];
  assert.match(compact.what, /about 55,000 tokens/);
  // Your real summary reads the 164,000 tokens before it. It never happens here, so it comes off.
  const spared = (164_000 * READ + 5_000 * OUT) / 1e6;
  near(compact.after,
    usd(0, 100_000) + usd(100_000, 60_000) // as it happened
    + usd(20_000, 35_000) + SUMMARY // summarised at your usual size, with the front still cached
    + usd(55_000, 2_000)
    + usd(57_000, 1_000) - spared // your own compaction, skipped: only the last answer is new
    + usd(58_000, 2_000), // 3,000 bigger than it really was, and read that way
  'after');
});

test('summaries are as long as yours were, both the replayed one and the one no longer needed', () => {
  const requests = [...long(), request(4, 20_000, 35_000, { compacted: true, summary: 9_000 }), request(5, 55_000, 2_000)];
  const compact = byId(simulate(requests, { since: T0 }))['compact-150'];
  assert.match(compact.what, /about 9,000 tokens, your usual length/);
  // Both summaries grow by the same 4,000 tokens written, so the total is what it was with 5,000.
  const usual = byId(simulate(requests.map((row) => ({ ...row, summary: undefined })), { since: T0 }))['compact-150'];
  assert.match(usual.what, /5,000 tokens, an assumed length/);
  near(compact.after, usual.after, 'one more summary replayed, one fewer of yours');
  // With no compaction of yours skipped, the longer summary is simply paid for.
  const only = byId(simulate([...long(), request(4, 0, 1_000, { compacted: true, summary: 9_000, side: true, session: 'x' })], { since: T0 }));
  assert.match(only['compact-150'].what, /assumed length/, 'a subagent\'s summary says nothing about yours');
});

test('a real compaction ends what a change was keeping out', () => {
  const requests = [
    request(0, 0, 50_000),
    request(1, 50_000, 10_000, { added: [{ tool: 'Bash', tokens: 8_000, short: 2_000 }] }),
    request(2, 0, 45_000, { compacted: true }),
    request(3, 45_000, 1_000),
  ];
  near(byId(simulate(requests, { since: T0 })).compress.difference, 6_000 * SAVE / 1e6, 'only the first save');
});

test('requests before the period build up what is carried, and cost nothing', () => {
  const since = T0 + 2 * MINUTE;
  const result = simulate(mixed(), { since });
  near(result.dollars, usd(60_000, 4_000) + usd(0, 66_000), 'dollars');
  near(byId(result).compress.difference, 6_000 * (READ + SAVE) / 1e6, 'compress');
  assert.equal(byId(result).compress.changes, 1, 'a result shortened earlier still counts where it is carried');
});

test('unpriced requests are followed but cost nothing on either side', () => {
  const requests = mixed();
  requests[3] = { ...requests[3], model: 'someone/else' };
  const result = simulate(requests, { since: T0 });
  near(result.dollars, MIXED - usd(0, 66_000), 'dollars');
  near(byId(result).start.difference, 15_000 * (SAVE + READ + READ) / 1e6, 'start');
});

test('requests without a price are counted, so an empty result can say why', () => {
  const result = simulate(mixed().map((row) => ({ ...row, model: 'someone/else' })), { since: T0 });
  assert.deepEqual(result, { dollars: 0, unpriced: 4, scenarios: [] });
  assert.equal(simulate(mixed(), { since: T0 }).unpriced, 0);
});

test('sizes are called estimates, and likely low when they could not be measured', () => {
  const requests = [request(0, 0, 60_000, { start: ITEMISED })];
  for (const [ratioMeasured, low] of [[true, false], [false, true]]) {
    const { lean, start } = byId(simulate(requests, { since: T0, ratioMeasured }));
    for (const { catch: text } of [lean, start]) {
      assert.match(text, /estimates/);
      assert.equal(/likely low/.test(text), low, text);
    }
  }
});

test('when nothing can come out, the cost stays the same to the cent', () => {
  // These requests only read, so there is nothing newly saved to shorten. The first conversation is under 25,000.
  const requests = [
    request(0, 20_000, 0),
    request(1, 21_000, 0, { added: [{ tool: 'Bash', tokens: 8_000, short: 2_000, pictures: [[2000, 1000]] }] }),
  ];
  const result = simulate(requests, { since: T0 });
  assert.deepEqual(result.scenarios.map((scenario) => scenario.id), ['start', 'pictures', 'compress']);
  for (const scenario of result.scenarios) {
    near(scenario.after, result.dollars, scenario.id);
    assert.doesNotMatch(scenario.catch, /\d%/);
  }
});

test('no replay ever costs less than the answers themselves', () => {
  let seed = 7;
  const random = (limit) => (seed = (seed * 48271) % 2147483647) % limit;
  for (let round = 0; round < 200; round++) {
    let context = 30_000;
    let minute = 0;
    const requests = Array.from({ length: 30 }, () => {
      minute += random(8) ? 1 : 90;
      const compacted = random(12) === 0;
      context = compacted ? 30_000 + random(30_000) : context + random(30_000);
      const read = random(5) ? Math.floor(context * random(100) / 100) : 0;
      const tokens = random(20_000);
      return request(minute, read, context - read, {
        compacted, output: random(3_000),
        added: random(3) ? [] : [{ tool: 'Bash', tokens, short: random(tokens + 1), pictures: [[random(3000) + 1, random(3000) + 1]] }],
      });
    });
    const output = requests.reduce((sum, row) => sum + row.output * OUT / 1e6, 0);
    for (const scenario of simulate(requests, { since: T0 }).scenarios) {
      assert.ok(scenario.after >= output - 1e-9, `${scenario.id} in round ${round}`);
    }
  }
});

test('reading the logs: the same limits and errors as the bill, and no text in the result', async (t) => {
  await assert.rejects(makeSimulation({ days: 0 }), /whole number from 1 to 365/);
  const home = await mkdtemp(join(tmpdir(), 'compressly-simulate-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await assert.rejects(makeSimulation({ env: { HOME: home } }), /no Claude Code log folder/);

  const folder = join(home, '.claude', 'projects', 'demo');
  await mkdir(folder, { recursive: true });
  const at = (minute) => new Date(T0 + minute * MINUTE).toISOString();
  const answer = (id, minute, content) => ({
    type: 'assistant', timestamp: at(minute), cwd: '/work/demo', sessionId: 'one',
    message: { id, model: 'claude-opus-5-6', content, usage: { input_tokens: 10, cache_creation_input_tokens: 40_000, output_tokens: 100 } },
  });
  const lines = [
    { type: 'user', uuid: 'u1', timestamp: at(0), cwd: '/work/demo', message: { content: 'PLANTED-SECRET please look' } },
    answer('a1', 1, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'PLANTED-SECRET' } }]),
    { type: 'user', uuid: 'u2', timestamp: at(2), cwd: '/work/demo', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'PLANTED-SECRET\n'.repeat(3_000) }] } },
    answer('a2', 3, [{ type: 'text', text: 'PLANTED-SECRET' }]),
  ];
  await writeFile(join(folder, 'one.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n'));

  const result = await makeSimulation({ days: 30, now: T0 + 24 * 60 * MINUTE, env: { HOME: home } });
  assert.equal(result.kind, 'simulate');
  assert.equal(result.requests, 2);
  assert.equal(result.ratioMeasured, false);
  assert.ok(result.dollars > 0);
  assert.equal(result.from, T0 + MINUTE);
  assert.doesNotMatch(JSON.stringify(result), /PLANTED/);
  await assert.rejects(makeSimulation({ days: 1, now: T0 + 90 * 24 * 60 * MINUTE, env: { HOME: home } }), /last day\b/);
});

test('a compaction replaced before the period does not credit a spared summary inside it', () => {
  // The conversation crosses 150,000 before `since`, so our synthetic summary was paid before the period.
  // The real compaction happens right after `since`: crediting `-spared` without having paid the synthetic
  // summary in the period would push `after` negative.
  const since = T0 + 3 * MINUTE;
  const requests = [
    request(0, 0, 100_000, { output: 0 }),
    request(1, 100_000, 60_000, { output: 0 }),
    request(2, 160_000, 2_000, { output: 0 }),
    request(3, 20_000, 35_000, { compacted: true, output: 0 }),
  ];
  const compact = byId(simulate(requests, { since }))['compact-150'];
  assert.ok(compact.after >= 0, `expected non-negative after, got ${compact.after}`);
  // The skipped real compaction reads the reduced context (55,000) + 0 new, and does NOT subtract `spared`.
  near(compact.after, usd(55_000, 0, 0), 'no cross-boundary spared credit');
});
