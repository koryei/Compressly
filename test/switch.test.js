// The one switch. Every folder here is temporary, so no real Claude Code settings are ever touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCli } from '../src/cli.js';
import { flip } from '../src/switch.js';
import { makeTemp } from './helpers.js';

process.env.HOME = await makeTemp();
process.env.COMPRESSLY_HOME = await makeTemp();

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-22T12:00:00Z');
const OLD = new Date('2026-11-01T12:00:00Z');
const SETTINGS = '{\n    "theme": "dark"\n}\n';
const NAMES = ['alpha', 'beta', 'gamma', 'delta'];

/** One conversation on one day: the skill list it was sent, then one answer. */
const conversation = (at, context, model = 'claude-opus-5-6') => {
  const list = `${NAMES.map((name) => `- ${name}: ${'x'.repeat(400)}`).join('\n')}\n`;
  const usage = { input_tokens: context, cache_read_input_tokens: 0, output_tokens: 5 };
  return [
    { type: 'attachment', timestamp: new Date(at).toISOString(), attachment: { type: 'skill_listing', content: list, names: NAMES } },
    { type: 'assistant', timestamp: new Date(at + 1000).toISOString(), cwd: '/work/shop', message: { id: `m${at}`, model, content: [], usage } },
  ];
};

async function machine({ rules = '', days = [3, 2, 1], settings = SETTINGS } = {}) {
  const home = await makeTemp();
  const config = join(home, '.claude');
  const log = async (at, context = 20_000, model) => {
    await mkdir(join(config, 'projects', 'shop'), { recursive: true });
    await writeFile(join(config, 'projects', 'shop', `s${at}.jsonl`), conversation(at, context, model).map((line) => JSON.stringify(line)).join('\n'));
  };
  for (const name of NAMES) {
    const file = join(config, 'skills', name, 'SKILL.md');
    await mkdir(join(config, 'skills', name), { recursive: true });
    await writeFile(file, `---\ndescription: ${'x'.repeat(400)}\n---\n`);
    await utimes(file, OLD, OLD);
  }
  for (const ago of days) await log(NOW - ago * DAY);
  await writeFile(join(config, 'CLAUDE.md'), rules);
  if (settings !== null) await writeFile(join(config, 'settings.json'), settings);
  const env = { HOME: home, COMPRESSLY_HOME: join(home, '.compressly') };
  return { config, env, log, home, read: () => readFile(join(config, 'settings.json'), 'utf8') };
}

test('on turns on every helper, a second on changes nothing, and off gives back the exact file', async () => {
  const { env, read } = await machine();
  const first = await flip('on', { env, now: NOW });
  assert.deepEqual([first.on, first.guard, first.compress, first.changed, first.since], [true, true, true, true, NOW]);
  assert.equal(first.skills.hidden, 4);
  const written = await read();
  assert.match(written, /user-invocable-only/);

  const again = await flip('on', { env, now: NOW + DAY });
  assert.equal(again.changed, false);
  assert.equal(again.since, NOW, 'the first day is what the comparison starts from');
  assert.equal(await read(), written);

  const off = await flip('off', { env, now: NOW + DAY });
  assert.deepEqual([off.on, off.changed, off.since], [false, true, null]);
  assert.equal(await read(), SETTINGS);
  assert.equal((await flip('off', { env, now: NOW + DAY })).changed, false);
});

test('a skill that the rules name is kept, even when the rules sit in an included file', async () => {
  const { env, home, read } = await machine({ rules: 'See @~/shared.md\nWe like alpha males and /beta/ paths.' });
  await writeFile(join(home, 'shared.md'), 'Use `gamma` for reviews. Type /delta to deploy.\n@~/shared.md');
  await flip('on', { env, now: NOW });
  // A bare word or a path is not a skill's name, so those two are still hidden.
  assert.deepEqual(Object.keys(JSON.parse(await read()).skillOverrides).sort(), ['alpha', 'beta']);
});

test('without enough days no skill is judged, and the other helpers still turn on', async () => {
  const { env, read } = await machine({ days: [1] });
  const state = await flip('on', { env, now: NOW });
  assert.deepEqual([state.on, state.skills], [true, { hidden: 0, changed: false, why: 'few-days' }]);
  assert.equal(JSON.parse(await read()).skillOverrides, undefined);
});

test('nothing is changed when Claude Code is missing or its settings are broken', async () => {
  const none = await makeTemp();
  await assert.rejects(flip('on', { env: { HOME: none } }), /couldn't find Claude Code/);
  await assert.rejects(readFile(join(none, '.claude', 'settings.json')), /ENOENT/);

  const { env, read } = await machine({ settings: '{ "theme": ' });
  await assert.rejects(flip('on', { env, now: NOW }), /settings\.json/);
  assert.equal(await read(), '{ "theme": ');
});

test('the comparison waits for three days on each side, and leaves out conversations that began before', async () => {
  const { env, log, config } = await machine();
  await flip('on', { env, now: NOW });
  const early = await flip('status', { env, now: NOW + DAY });
  assert.deepEqual([early.progress.enough, early.progress.before.days, early.progress.after.days], [false, 3, 0]);

  for (const day of [1, 2, 3]) await log(NOW + day * DAY, 10_000);
  // An old conversation that carries on has the old, larger start. It belongs to neither side.
  const carried = join(config, 'projects', 'shop', `s${NOW - DAY}.jsonl`);
  const more = conversation(NOW + 2 * DAY + 5000, 900_000).at(-1);
  await writeFile(carried, `${await readFile(carried, 'utf8')}\n${JSON.stringify(more)}`);

  const { progress } = await flip('status', { env, now: NOW + 4 * DAY });
  assert.equal(progress.enough, true);
  assert.deepEqual([progress.before.startTokens, progress.after.startTokens], [20_000, 10_000]);
  assert.deepEqual([progress.before.requests, progress.after.requests], [3, 3]);
  // Opus 5.6: $4 per million in, $20 per million out.
  assert.equal(progress.after.per100.toFixed(4), ((10_000 * 4 + 5 * 20) / 1e6 * 100).toFixed(4));
});

test('each model is compared with itself, so a cheaper model can not flatter the switch', async () => {
  const { env, log } = await machine({ days: [] });
  const cheap = 'claude-sonnet-5-6';
  for (const day of [1, 2, 3]) await log(NOW - day * DAY, 20_000);
  await log(NOW - DAY + 60_000, 20_000, cheap); // one conversation is too few to compare
  await flip('on', { env, now: NOW });
  for (const day of [1, 2, 3]) {
    await log(NOW + day * DAY, 30_000); // Opus got bigger, so dearer
    await log(NOW + day * DAY + 60_000, 1_000, cheap);
  }
  const { progress } = await flip('status', { env, now: NOW + 4 * DAY });
  assert.ok(progress.after.per100 < progress.before.per100, 'mixed together it looks cheaper');
  assert.deepEqual(progress.models.map((entry) => entry.model), ['claude-opus-5-6']);
  const [opus] = progress.models;
  assert.ok(opus.after.per100 > opus.before.per100);
  assert.deepEqual([opus.before.conversations, opus.after.conversations], [3, 3]);

  let out = '';
  await runCli(['status'], { out: { write: (text) => { out += text; } }, err: { write() {} }, env });
  assert.doesNotMatch(out, /claude-sonnet/);
});

test('turning it off and on again starts a new comparison', async () => {
  const { env } = await machine();
  await flip('on', { env, now: NOW });
  await flip('off', { env, now: NOW });
  assert.equal((await flip('on', { env, now: NOW + DAY })).since, NOW + DAY);
});

test('in the terminal: plain words, no options, and never a claim', async () => {
  const { env, config } = await machine();
  const cli = async (...args) => {
    const said = { out: '', err: '' };
    const pipe = (name) => ({ write: (text) => { said[name] += text; } });
    return { code: await runCli(args, { out: pipe('out'), err: pipe('err'), env }), ...said };
  };
  assert.match((await cli('status')).out, /^Compressly is off\.[\s\S]*compressly on/);
  const on = await cli('on');
  assert.equal(on.code, 0);
  assert.match(on.out, /^Compressly is now on, since/);
  const status = await cli('status');
  for (const text of [on.out, status.out]) {
    assert.doesNotMatch(text, /sav(e|ed|ing)s? (you|money)|you saved|saved you|change model/i);
    for (const line of text.split('\n')) assert.ok(line.length <= 78, line);
  }
  assert.equal(JSON.parse((await cli('status', '--json')).out).kind, 'switch');
  assert.equal((await cli('on', 'folder')).code, 2);
  assert.equal((await cli('off', '--bill')).code, 2);
  assert.match((await cli('off')).out, /now off/);

  await rm(config, { recursive: true });
  const failed = await cli('on', '--json');
  assert.equal(failed.code, 1);
  assert.match(JSON.parse(failed.out).error, /couldn't find Claude Code/);
});
