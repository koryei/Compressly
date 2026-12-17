import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProject } from '../src/repo.js';
import { Run } from '../src/jobs.js';
import { makeProject, fakeModel, lines, SAMPLE } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

async function ask(answer, { files, ...options } = {}) {
  const { root } = await makeProject(files);
  const model = await fakeModel(answer);
  const run = new Run({ project: await openProject(root), provider: model.provider, job: 'ask', wish: 'How do totals work?', onChange() {}, ...options });
  await run.start();
  model.close();
  return { state: run.state, requests: model.requests };
}

test('a quote is found by its whole line first, and by its words when the spacing differs', async () => {
  const { state } = await ask('A [[src/cart.js::sum  +=  item.price * item.count;]] b [[src/cart.js::}]] c [[src/invoice.js::return amount;]] d [[src/cart.js::return 12;]]');
  assert.equal(state.sources[0].line, 4);
  assert.equal(state.sources[1].line, 6);
  assert.deepEqual([state.cited, state.verified], [4, 2]); // a lone bracket is too short to prove anything
  assert.match(state.answer, /d {2}\[source not found\]$/);
});

test('the line above tells two equal lines apart', async () => {
  const twice = await ask('A [[src/notes.md::Same line.]] b [[src/notes.md::Second.\nSame line.]]', { files: { ...SAMPLE, 'src/notes.md': 'First.\nSame line.\n\nSecond.\n\nSame line.\n' } });
  assert.deepEqual(twice.state.sources.map((source) => [source.line, source.places]), [[2, 2], [6, undefined]]);
});

test('source numbers stay next to the claim they prove', async () => {
  const { state } = await ask('It adds.\n[[src/cart.js::return sum;]]\n[[src/invoice.js::return amount;]]\n\nNext.');
  assert.equal(state.answer, 'It adds. [[1]] [[2]]\n\nNext.');
});

test('a quoted line that ends with a bracket is read whole', async () => {
  const { state } = await ask('Both [[ci.yml::node: [24, 26]]]. Next [[src/cart.js::return sum;]]', { files: { ...SAMPLE, 'ci.yml': 'matrix:\n  node: [24, 26]\n' } });
  assert.equal(state.answer, 'Both [[1]]. Next [[2]]');
});

test('a deep question keeps only points whose every quote is real', async () => {
  const cart = { path: 'src/cart.js', quote: 'return sum;' };
  const { state, requests } = await ask(lines(
    { point: 'Totals are added in a loop.', sources: [cart] },
    { point: 'Made up.', sources: [cart, { path: 'src/cart.js', quote: 'return 99;' }] },
    { point: 'No proof.' },
  ), { deep: true });
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.answer, '- Totals are added in a loop. [[1]]');
  assert.equal(state.sources.length, 1);
  assert.match(requests[0].messages[1].content, /Your part is these files/);
});

const FOUR = [['Adds.', 'return sum;'], ['Loops.', 'for (const item of items) {'], ['Adds it up.', 'let sum = 0;'], ['Sums.', 'sum += item.price * item.count;']]
  .map(([point, quote]) => ({ point, sources: [{ path: 'src/cart.js', quote }] }));

test('a deep answer puts what matters first and drops repeats', async () => {
  const order = lines({ keep: 2, same: [], small: true }, { keep: 4, same: [1, 4, 99], small: false }, { keep: 1 }, { keep: 'x' });
  const { state } = await ask((request) => (/You sort a list/.test(request.messages[0].content) ? order : lines(...FOUR)), { deep: true });
  assert.equal(state.answer, '- Sums. [[1]]\n- Adds it up. [[2]]\n\n### Smaller things\n\n- Loops. [[3]]');
  assert.deepEqual(state.sources.map((source) => source.quote), ['sum += item.price * item.count;', 'let sum = 0;', 'for (const item of items) {']);
  assert.deepEqual([state.cited, state.verified], [3, 3]);
});

test('a deep answer stays whole when it could not be put in order', async () => {
  const { state } = await ask((request) => (/You sort a list/.test(request.messages[0].content) ? { status: 402 } : lines(...FOUR)), { deep: true });
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.answer.split('\n').length, 4);
});

test('a follow-up brings the earlier answer, after the project', async () => {
  const { requests } = await ask('Yes.', { earlier: [{ question: 'Is there a cart?', answer: 'There is.' }] });
  const { content } = requests[0].messages[1];
  assert.ok(content.indexOf('QUESTION: Is there a cart?') > content.indexOf('=== REPOSITORY ==='));
  assert.ok(content.indexOf('QUESTION: Is there a cart?') < content.indexOf('=== TASK ==='));
});
