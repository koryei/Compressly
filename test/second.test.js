import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProject } from '../src/repo.js';
import { Run } from '../src/jobs.js';
import { makeProject } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

/** A stand-in for SubQ with both models: one writes the answer, the other judges each point. */
async function ask(answer, judge) {
  const asked = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (!req.url.endsWith('/systemone')) {
      return res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    }
    const { state } = JSON.parse(body);
    asked.push(state);
    const chance = judge(state);
    if (chance === null) { res.writeHead(500); return res.end('{}'); }
    return res.end(JSON.stringify({ answers: { proved: { noul: chance } } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { root } = await makeProject();
  const provider = { id: 'savant', label: 'Fake', model: 'fake', baseUrl: `http://127.0.0.1:${server.address().port}`, contextTokens: 200_000, key: 'x', price: null };
  const run = new Run({ project: await openProject(root), provider, job: 'ask', wish: 'How?', onChange() {} });
  await run.start();
  server.close();
  return { state: run.state, asked };
}

test('a point its quotes do not prove is marked, and only its own lines are sent', async () => {
  const { state, asked } = await ask('Start.\n\n- It adds. [[src/cart.js::return sum;]]\n- It flies. [[src/note.js::export const note = 1;]]', ({ statement }) => (statement === 'It adds.' ? 0.9 : 0.1));
  assert.equal(state.phase, 'done', state.error);
  assert.match(state.answer, /^Start\.\n\n- It adds\. \[\[1\]\]\n- It flies\. \[\[2\]\] \(Check this one yourself/);
  assert.deepEqual([state.judged, state.proved], [2, 1]);
  assert.deepEqual(asked.find((item) => item.statement === 'It flies.').excerpts.map((item) => item.path), ['src/note.js']);
});

test('an answer still arrives when the second opinion fails', async () => {
  const { state } = await ask('It adds. [[src/cart.js::return sum;]]', () => null);
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.answer, 'It adds. [[1]]');
  assert.equal(state.judged, 0);
});
