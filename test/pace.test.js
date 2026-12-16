import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Pace } from '../src/pace.js';
import { stream } from '../src/model.js';

const settled = () => new Promise((resolve) => setImmediate(resolve));
/** Starts a request and remembers whether it was let through. */
function ask(pace, tokens, signal) {
  const entry = { going: false };
  entry.promise = pace.take(tokens, signal).then((end) => Object.assign(entry, { going: true, end }), (error) => { entry.error = error; });
  return entry;
}
function clock() {
  const at = { time: 10 * 60_000 + 5000 };
  return { at, now: () => at.time };
}
const LIMITS = { perMinute: 100, atOnce: 60, requests: 10 };

test('a finished request makes room for the next, until the minute is full', async () => {
  const { at, now } = clock();
  const pace = new Pace(LIMITS, now);
  const [one, two, three, four] = [30, 30, 30, 30].map((tokens) => ask(pace, tokens));
  await settled();
  assert.deepEqual([one.going, two.going, three.going], [true, true, false]);
  one.end(); two.end(); await settled();
  // 90 were sent this minute, so a fourth 30 would go over 100 even though nothing else is running.
  assert.deepEqual([three.going, four.going], [true, false]);
  at.time += 60_000; pace.move(); await settled();
  assert.equal(four.going, true);
});

test('a refused minute holds everything until the next one', async () => {
  const { at, now } = clock();
  const pace = new Pace(LIMITS, now);
  pace.full();
  const one = ask(pace, 10);
  await settled();
  assert.equal(one.going, false);
  at.time += 60_000; pace.move(); await settled();
  assert.equal(one.going, true);
});

test('a request bigger than the limits goes alone, and stopping leaves the line', async () => {
  const pace = new Pace(LIMITS, clock().now);
  const big = ask(pace, 500);
  const stop = new AbortController();
  const next = ask(pace, 10, stop.signal);
  await settled();
  assert.deepEqual([big.going, next.going], [true, false]);
  stop.abort(new Error('Stopped.')); await next.promise;
  assert.equal(next.error.message, 'Stopped.');
  assert.equal(pace.line.length, 0);
  clearTimeout(pace.timer);
});

test('a full minute is waited out, and the request then goes through', async () => {
  let asked = 0;
  const server = createServer((req, res) => {
    req.resume();
    if (!asked++) { res.writeHead(429); return res.end('{"error":{"code":"rate_limit_exceeded"}}'); }
    res.end('data: {"choices":[{"delta":{"content":"yes"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { at, now } = clock();
  const pace = new Pace(LIMITS, now);
  const full = pace.full.bind(pace);
  pace.full = () => { full(); setImmediate(() => { at.time += 60_000; pace.move(); }); };
  const provider = { id: 'custom', label: 'Fake', model: 'fake', baseUrl: `http://127.0.0.1:${server.address().port}`, key: '' };
  let text = '';
  for await (const piece of stream(provider, [], { tokens: 10, pace })) text += piece;
  server.close();
  assert.equal(text, 'yes');
  assert.equal(asked, 2);
  assert.deepEqual([pace.open, pace.busy], [0, 0]);
});
