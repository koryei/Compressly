import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../src/server.js';
import { parseRemote } from '../src/repo.js';
import { makeProvider, saveConfig, loadConfig } from '../src/config.js';
import { pack } from '../src/prompts.js';
import { lines, makeProject, makeTempSync } from './helpers.js';

const home = makeTempSync('compressly-home-');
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

/** A started app with its page key, and a way to ask it for the bill or a replay. */
async function billApp(options) {
  const app = await startServer({ version: '0.1.0', ...options });
  const key = /content="([0-9a-f]{48})"/.exec(await (await fetch(app.url)).text())[1];
  const ask = async (body, headers = { 'x-compressly': key }, action = 'bill') => {
    const response = await fetch(`${app.url}api/${action}`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: response.status, ...(await response.json()) };
  };
  return { app, ask };
}

test('the AI bill reads the logs with no project and no model, for this page only', async () => {
  // Made-up logs in a temporary folder. The real ones are never read.
  const config = makeTempSync('compressly-claude-');
  mkdirSync(join(config, 'projects', 'shop'), { recursive: true });
  writeFileSync(join(config, 'projects', 'shop', 'one.jsonl'), lines({
    type: 'assistant', timestamp: new Date(Date.now() - 60_000).toISOString(), cwd: '/home/someone/shop',
    message: { id: 'a', model: 'claude-opus-5-6', content: [], usage: { input_tokens: 1_000_000, output_tokens: 0 } },
  }));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  await saveConfig({ commands: {} });
  const { app, ask } = await billApp();
  try {
    assert.equal((await ask({ days: 7 }, {})).status, 403);
    const bill = await ask({ days: 7 });
    assert.equal(bill.status, 'done');
    assert.equal(bill.dollars, 4);
    assert.deepEqual(bill.projects, [{ project: 'shop', dollars: 4 }]);
    const replay = await ask({ days: 7 }, undefined, 'simulate');
    assert.deepEqual([replay.kind, replay.status, replay.dollars], ['simulate', 'done', 4]);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
    await app.close();
  }
});

test('two clicks share one read of the logs, and a number of days that makes no sense is refused', async () => {
  const reads = { bill: 0, simulate: 0 };
  const slow = (name) => async ({ days }) => { reads[name]++; await new Promise((resolve) => setTimeout(resolve, 100)); return { days }; };
  const { app, ask } = await billApp({ readBill: slow('bill'), readSimulation: slow('simulate') });
  try {
    for (const action of ['bill', 'simulate']) {
      const both = await Promise.all([ask({ days: 30 }, undefined, action), ask({ days: 30 }, undefined, action)]);
      assert.deepEqual(both.map((answer) => answer.days), [30, 30]);
      for (const days of [0, 366, 1.5, 'all']) assert.match((await ask({ days }, undefined, action)).error, /from 1 to 365/);
    }
    assert.deepEqual(reads, { bill: 1, simulate: 1 });
  } finally {
    await app.close();
  }
});

test('POST requires the header instead of ?key=, and enforces the 100,000-byte UTF-8 body cap', async () => {
  const app = await startServer({ version: '0.1.0' });
  const key = /content="([0-9a-f]{48})"/.exec(await (await fetch(app.url)).text())[1];
  try {
    // ?key= works for GET /api/events, never for POST /api/*.
    assert.equal((await fetch(`${app.url}api/name?key=${key}`, { method: 'POST', body: '{"name":"Sam"}' })).status, 403);
    const events = await fetch(`${app.url}api/events?key=${key}`);
    assert.equal(events.status, 200);
    await events.body.cancel();

    // 40,000 3-byte UTF-8 characters = 120,000 bytes (> 100,000), even though string length is 40,000.
    const big = JSON.stringify({ name: '€'.repeat(40_000) });
    assert.ok(big.length < 100_000 && Buffer.byteLength(big) > 100_000);
    assert.equal((await fetch(`${app.url}api/name`, { method: 'POST', headers: { 'x-compressly': key }, body: big })).status, 413);
    // Larger oversized bodies (e.g. 1 MB) still receive a clean 413 instead of ECONNRESET.
    const huge = JSON.stringify({ name: 'a'.repeat(1_000_000) });
    assert.equal((await fetch(`${app.url}api/name`, { method: 'POST', headers: { 'x-compressly': key }, body: huge })).status, 413);
  } finally {
    await app.close();
  }
});
