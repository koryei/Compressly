import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveMcp } from '../src/mcp.js';
import { makeProject, fakeModel } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

/** Sends messages the way an agent would, and returns every line that came back. */
async function talk(messages, answer = '') {
  const model = await fakeModel(answer);
  const { root } = await makeProject();
  const input = new PassThrough();
  const said = [];
  const env = { COMPRESSLY_BASE_URL: model.provider.baseUrl, COMPRESSLY_MODEL: 'fake' };
  const wanted = messages(root).filter((message) => message.id !== undefined).length;
  let enough;
  const answered = new Promise((resolve) => { enough = resolve; });
  const output = { write(line) { said.push(JSON.parse(line)); if (said.filter((message) => 'id' in message).length === wanted) enough(); } };
  const done = serveMcp({ input, output, env, version: '1.2.3' });
  for (const message of messages(root)) input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  await answered;
  input.end();
  await done;
  model.close();
  return (id) => said.find((message) => message.id === id);
}

test('an agent can connect and sees exactly three tools', async () => {
  const reply = await talk(() => [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'resources/list' },
  ]);
  assert.equal(reply(1).result.protocolVersion, '2025-03-26');
  assert.equal(reply(1).result.serverInfo.version, '1.2.3');
  assert.match(reply(1).result.instructions, /call ask first/);
  assert.deepEqual(reply(2).result.tools.map((tool) => tool.name), ['ask', 'protect', 'shrink']);
  assert.equal(reply(3).error.code, -32601);
});

test('ask answers with the place of every quote', async () => {
  const reply = await talk((root) => [{ id: 7, method: 'tools/call', params: { name: 'ask', arguments: { question: 'How?', folder: root } } }], 'It adds. [[src/cart.js::return sum;]]');
  assert.deepEqual(reply(7).result, { content: [{ type: 'text', text: 'It adds. (src/cart.js:6)' }], isError: false });
});

test('mistakes come back as plain words, and an unknown tool is refused', async () => {
  const reply = await talk((root) => [
    { id: 1, method: 'tools/call', params: { name: 'ask', arguments: { folder: root } } },
    { id: 2, method: 'tools/call', params: { name: 'deploy', arguments: {} } },
  ]);
  assert.equal(reply(1).result.isError, true);
  assert.match(reply(1).result.content[0].text, /Add a question/);
  assert.equal(reply(2).error.code, -32602);
});

test('a slow answer is picked up by asking again, and only read once', async () => {
  const { root } = await makeProject();
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const model = await fakeModel('It adds. [[src/cart.js::return sum;]]', { held });
  const input = new PassThrough();
  const said = [];
  let heard = () => {};
  const output = { write(line) { said.push(JSON.parse(line)); heard(); } };
  const done = serveMcp({ input, output, env: { COMPRESSLY_BASE_URL: model.provider.baseUrl, COMPRESSLY_MODEL: 'fake' }, wait: 50 });
  const ask = async (id) => {
    const answered = new Promise((resolve) => { heard = () => { if (said.at(-1).id === id) resolve(said.at(-1).result); }; });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'ask', arguments: { question: 'How?', folder: root } } })}\n`);
    return answered;
  };
  const first = await ask(1);
  assert.equal(first.isError, false);
  assert.match(first.content[0].text, /Not finished yet.*Call ask again with exactly the same arguments/);
  input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } })}\n`);
  release();
  let last = first;
  for (let id = 2; id < 100 && /Not finished/.test(last.content[0].text); id++) last = await ask(id);
  assert.equal(last.content[0].text, 'It adds. (src/cart.js:6)');
  assert.equal(model.requests.length, 1);
  input.end();
  await done;
  model.close();
});
