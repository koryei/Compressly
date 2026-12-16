import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../src/server.js';
import { parseRemote } from '../src/repo.js';
import { makeProvider, saveConfig, loadConfig } from '../src/config.js';
import { pack } from '../src/prompts.js';
import { makeProject } from './helpers.js';

const home = mkdtempSync(join(tmpdir(), 'compressly-home-'));
process.env.COMPRESSLY_HOME = home;

test('only answers its own page, and keeps the settings private', async () => {
  const app = await startServer({ version: '0.1.0' });
  const page = await (await fetch(app.url)).text();
  const key = /content="([0-9a-f]{48})"/.exec(page)[1];
  const post = (headers) => fetch(`${app.url}api/name`, { method: 'POST', headers, body: '{"name":"Sam"}' });
  assert.equal((await post({})).status, 403);
  assert.equal((await post({ 'x-compressly': key, origin: 'https://evil.example' })).status, 403);
  const rebound = await new Promise((resolve) => request(app.url, { headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).end());
  assert.equal(rebound, 403);
  assert.equal((await post({ 'x-compressly': key })).status, 200);
  assert.equal(statSync(join(home, 'config.json')).mode & 0o777, 0o600);
  assert.equal((await fetch(`${app.url}../package.json`)).status, 404);
  await app.close();
});

test('quick saves are kept in order', async () => {
  await Promise.all(['one', 'two', 'three'].map((name) => saveConfig({ name, commands: {} })));
  assert.equal((await loadConfig()).name, 'three');
});

test('a second request while a project opens is refused, and nothing is lost', async () => {
  const { root } = await makeProject();
  const app = await startServer({ version: '0.1.0' });
  const first = app.open(root);
  await assert.rejects(async () => app.open(root), /Stop the current run first/);
  await first;
  await app.close();
});

test('a check that cannot start is reported, not fatal', async () => {
  const app = await startServer({ version: '0.1.0' });
  const page = await (await fetch(app.url)).text();
  const key = /content="([0-9a-f]{48})"/.exec(page)[1];
  const { root } = await makeProject();
  await app.open(root);
  const post = (name, body) => fetch(`${app.url}api/${name}`, { method: 'POST', headers: { 'x-compressly': key }, body: JSON.stringify(body) });
  // A null byte can't be handed to a program, so this command fails before it starts.
  await post('command', { command: 'ech\u0000o hi' });
  const stray = [];
  const watch = (error) => stray.push(error);
  process.on('unhandledRejection', watch);
  try {
    assert.equal((await post('check', {})).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(stray, []);
    assert.equal((await post('name', { name: 'Sam' })).status, 200);
  } finally {
    process.off('unhandledRejection', watch);
    await app.close();
  }
});

test('never keeps a password stored in a git link', () => {
  assert.deepEqual(parseRemote('https://user:secret@github.com/a/b.git'), { host: 'github.com', name: 'a/b' });
  assert.deepEqual(parseRemote('git@github.com:a/b.git'), { host: 'github.com', name: 'a/b' });
});

test('custom models need an encrypted address', () => {
  assert.throws(() => makeProvider({ kind: 'custom', baseUrl: 'http://example.com/v1', model: 'm' }), /https/);
  assert.equal(makeProvider({ kind: 'custom', baseUrl: 'http://localhost:11434/v1/', model: 'm' }).baseUrl, 'http://localhost:11434/v1');
});

test('leaves out documents before code, and says so when nothing more can go', () => {
  const file = (path, size, code) => ({ path, text: 'a '.repeat(size), code, rules: false });
  const packed = pack([file('a.js', 5000, true), file('b.md', 50000, false)], 20_000);
  assert.deepEqual(packed.leftOut, ['b.md']);
  assert.throws(() => pack([file('a.js', 100_000, true)], 20_000), /can read 20K/);
});
