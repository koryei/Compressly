import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOthers } from '../src/others.js';

const made = [];
test.after(() => Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true }))));

const since = new Date(2026, 11, 10, 12).getTime();
const until = new Date(2026, 11, 21, 12).getTime();
const row = (changes) => ({
  day: '2026-12-20', provider: 'antigravity', model: 'gemini-x', costUsd: 2, records: 10, unpricedRecords: 0,
  totals: { uncachedInputTokens: 100, cachedInputTokens: 1000, cacheCreationTokens: 10, outputTokens: 50, reasoningTokens: 40 }, ...changes,
});
const period = (sinceDay, untilDay, ...buckets) => ({ summary: { sinceDay, untilDay, buckets } });

async function read(...entries) {
  const home = mkdtempSync(join(tmpdir(), 'compressly-t3-'));
  made.push(home);
  await mkdir(join(home, 'userdata'));
  await writeFile(join(home, 'userdata', 'usage-summary-cache-v1.json'), JSON.stringify({ version: 1, entries }));
  return readOthers({ since, until, env: { T3CODE_HOME: home } });
}

test('other tools are added up, and Claude is left out because the bill has it already', async () => {
  const found = await read(period('2026-12-15', '2026-12-21', row(), row({ day: '2026-12-21', model: 'gemini-y', costUsd: 0, records: 4, unpricedRecords: 4 }), row({ provider: 'claude', costUsd: 99 })));
  assert.deepEqual(found, { from: '2026-12-15', to: '2026-12-21', tools: [
    { tool: 'antigravity', dollars: 2, tokens: 2320, requests: 14, unpriced: 4, models: ['gemini-x', 'gemini-y'] },
  ] });
});

test('days outside the period are not counted, and overlapping periods are not added together', async () => {
  const wide = period('2026-11-22', '2026-12-21', row(), row({ day: '2026-12-01', costUsd: 50 }));
  const found = await read(period('2026-12-20', '2026-12-21', row()), wide);
  assert.equal(found.from, '2026-12-10');
  assert.equal(found.tools[0].dollars, 2);
  assert.equal(await read(period('2026-10-01', '2026-10-31', row({ day: '2026-10-02' }))), null);
});

test('a missing file, or one in a format we do not know, adds nothing', async () => {
  assert.equal(await readOthers({ since, until, env: { T3CODE_HOME: '/nowhere' } }), null);
  assert.equal(await read(period('2026-12-15', '2026-12-21', row(), row({ costUsd: 'two' }))), null);
  assert.equal(await read(period('2026-12-15', '2026-12-21', row({ provider: '/home/someone' }))), null);
});
