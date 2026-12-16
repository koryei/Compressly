import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProject } from '../src/repo.js';
import { Run } from '../src/jobs.js';
import { makeProject, fakeModel, DROP } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

async function go(job, answer) {
  const { root } = await makeProject();
  const model = await fakeModel(answer);
  const run = new Run({ project: await openProject(root), provider: model.provider, job, wish: 'How does it work?', onChange() {} });
  await run.start();
  model.close();
  return { run, state: run.state, requests: model.requests };
}

test('a question is asked again when the connection drops', async () => {
  let asked = 0;
  const { state, requests } = await go('ask', () => (asked++ ? 'It adds up a cart.' : DROP));
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.answer, 'It adds up a cart.');
  assert.equal(requests.length, 2);
});

test('a question is not asked forever', async () => {
  const { state, requests } = await go('ask', DROP);
  assert.equal(state.phase, 'failed');
  assert.match(state.error, /dropped before it finished/);
  assert.equal(requests.length, 2);
});

test('a look that drops is read again and no longer counts as missed', async () => {
  let asked = 0;
  const { state, requests } = await go('protect', () => (asked++ ? '' : DROP));
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.missed, 0);
  assert.equal(state.looked, state.looks);
  assert.equal(requests.length, state.looks + 1);
});

test('an empty account is not tried again, and the reason is kept', async () => {
  const { state, requests } = await go('protect', { status: 402 });
  assert.equal(state.phase, 'failed');
  assert.equal(requests.length, state.looks);
  assert.ok(state.board.every((look) => /out of credit/.test(look.reason)));
});
