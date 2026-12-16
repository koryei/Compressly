import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProject } from '../src/repo.js';
import { Run } from '../src/jobs.js';
import { makeProject, fakeModel, lines } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

async function ask(answer, options = {}) {
  const { root } = await makeProject();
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

test('source numbers stay next to the claim they prove', async () => {
  const { state } = await ask('It adds.\n[[src/cart.js::return sum;]]\n[[src/invoice.js::return amount;]]\n\nNext.');
  assert.equal(state.answer, 'It adds. [[1]] [[2]]\n\nNext.');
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

test('a follow-up brings the earlier answer, after the project', async () => {
  const { requests } = await ask('Yes.', { earlier: [{ question: 'Is there a cart?', answer: 'There is.' }] });
  const { content } = requests[0].messages[1];
  assert.ok(content.indexOf('QUESTION: Is there a cart?') > content.indexOf('=== REPOSITORY ==='));
  assert.ok(content.indexOf('QUESTION: Is there a cart?') < content.indexOf('=== TASK ==='));
});
