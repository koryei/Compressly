// The one switch: `compressly on`, `off` and `status`.
//
// It turns on the three helpers Shrink already has (shorten very large results, look after idle
// conversations, hide skills nobody uses), so that nobody has to learn their names. It also remembers
// when it was turned on, to set the work before that day beside the work since. It describes the
// difference and never says what caused it, because no two weeks of work are the same.
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setCompress } from './compress.js';
import { home } from './config.js';
import { applyDiet, hiddenSkills, makeDiet, undoDiet } from './diet.js';
import { logFolders, readLogs } from './logs.js';
import { setGuard } from './sentry.js';
import { isObject, readIfThere, readSettings } from './settings.js';
import { analyse } from './waste.js';

const DAY = 24 * 60 * 60 * 1000;
const DAYS_BEFORE = 30;
const DAYS_TO_COMPARE = 3; // fewer days of work than this on either side says very little
const CHATS_TO_COMPARE = 3; // and a model needs this many conversations on each side
const IMPORTS_DEEP = 5; // how far rules files that include other rules files are followed

export const MODES = ['on', 'off', 'status'];

export async function flip(mode, { env = process.env, now = Date.now() } = {}) {
  if (!MODES.includes(mode)) throw new Error('Use on, off or status.');
  if (mode === 'on') return turnOn(env, now);
  if (mode === 'off') return turnOff(env);
  return status(env, now);
}

/** Whether the switch is on, for a screen that only wants to mention it. Undefined when that can't be read. */
export async function isOn(env = process.env) {
  try {
    return (await setGuard('status', { env })).on && (await setCompress('status', { env })).on;
  } catch {
    return undefined;
  }
}

async function turnOn(env, now) {
  const { file } = await readSettings(env); // a settings file we can't read says so here, before any change
  if (!await stat(dirname(file)).catch(() => null)) throw new Error("I couldn't find Claude Code on this computer. Install it and open it once, then try again.");
  const [guardBefore, compressBefore] = [await setGuard('status', { env }), await setCompress('status', { env })];
  const guard = await setGuard('on', { env });
  const compress = await setCompress('on', { env });
  const skills = await hideUnused(env, now);
  const marks = await readMarks(env);
  // An old date only counts while something was still on. Otherwise this is a fresh start.
  if (!marks[file] || !(guardBefore.on || compressBefore.on)) await saveMarks({ ...marks, [file]: now }, env);
  return { ...await status(env, now), changed: guard.changed || compress.changed || skills.changed, skills };
}

async function turnOff(env) {
  const changes = [await setGuard('off', { env }), await setCompress('off', { env }), await undoDiet({ env })];
  const { file } = changes[0];
  const { [file]: mark, ...others } = await readMarks(env);
  if (mark) await saveMarks(others, env);
  return { ...result(file, changes[0], changes[1]), changed: changes.some((change) => change.changed), skills: { hidden: 0 }, since: null, progress: null };
}

async function status(env, now) {
  const [guard, compress] = [await setGuard('status', { env }), await setCompress('status', { env })];
  const since = (guard.on || compress.on) && (await readMarks(env))[guard.file] || null;
  return { ...result(guard.file, guard, compress), changed: false, skills: { hidden: await hiddenSkills(env) }, since, progress: since ? await progress({ since, env, now }) : null };
}

const result = (file, guard, compress) => ({
  job: 'shrink', kind: 'switch', status: 'done', on: guard.on && compress.on, file, guard: guard.on, compress: compress.on, broken: Boolean(guard.broken || compress.broken), idle: guard.idle,
});

// ---------------------------------------------------------------- skills

/**
 * Hides unused skills, but only when that can't surprise anyone. A skill the person's own rules name is
 * kept, and when hiding the rest would free no room (Claude Code fills it with the others' descriptions)
 * nothing is hidden at all.
 */
async function hideUnused(env, now) {
  const rules = await rulesText(env);
  const plan = await makeDiet({ env, now });
  const keep = plan.skills.unused.map((skill) => skill.name).filter((name) => isNamed(name, rules));
  const kept = keep.length ? await makeDiet({ env, now, keep }) : plan;
  const left = (why) => ({ hidden: plan.applied, changed: false, why });
  if (plan.activeDays < DAYS_TO_COMPARE) return left('few-days');
  if (!kept.skills.unused.length) return left('none');
  if (!(kept.skills.saves.tokens > 0)) return left('no-room');
  const done = await applyDiet({ env, now, keep });
  return { hidden: done.applied, changed: done.changed };
}

/** Skills are written `like-this` or /like-this in rules. A bare word such as "run" is too common to count. */
const isNamed = (name, text) => text.includes(`\`${name}\``) || text.includes(`\`/${name}\``) || new RegExp(`(^|\\s)/${name.replace(/[^\w-]/g, '\\$&')}(?![\\w/-])`, 'm').test(text);

/** The person's own rules file, with the files it includes. Only searched for skill names, never kept. */
async function rulesText(env) {
  const { file } = await readSettings(env);
  const seen = new Set();
  const read = async (path, depth) => {
    if (seen.has(path) || depth > IMPORTS_DEEP) return '';
    seen.add(path);
    const text = await readFile(path, 'utf8').catch(() => '');
    const more = [];
    for (const [, name] of text.matchAll(/(?:^|\s)@([^\s`]+)/g)) {
      const target = name.startsWith('~/') ? join(env.HOME || homedir(), name.slice(2)) : resolve(dirname(path), name);
      more.push(await read(target, depth + 1));
    }
    return [text, ...more].join('\n');
  };
  return read(join(dirname(file), 'CLAUDE.md'), 0);
}

// ---------------------------------------------------------------- before and after

/** The work before the switch beside the conversations started since. */
async function progress({ since, env, now }) {
  const folders = logFolders(env);
  const from = since - DAYS_BEFORE * DAY;
  const { requests } = folders.length ? await readLogs({ folders, since: from, until: now }) : { requests: [] };
  // The helpers only reach conversations started after them, so older ones that carried on are left out.
  const began = new Map();
  const conversation = (request) => request.conversation ?? request.session;
  for (const request of requests) began.set(conversation(request), Math.min(began.get(conversation(request)) ?? Infinity, request.at));
  const earlier = requests.filter((request) => request.at >= from && request.at < since);
  const later = requests.filter((request) => began.get(conversation(request)) >= since);
  const [before, after] = [summary(earlier), summary(later)];
  return { enough: [before, after].every((side) => side.days >= DAYS_TO_COMPARE), daysNeeded: DAYS_TO_COMPARE, before, after, chatsNeeded: CHATS_TO_COMPARE, models: byModel(earlier, later) };
}

/**
 * The same comparison one model at a time. Models differ so much in price that using more of a cheaper one
 * would otherwise look like something the switch did. A conversation counts for the model that answered most
 * of it, and stays whole, so that a change of model inside it isn't mistaken for anything else.
 */
function byModel(earlier, later) {
  const [before, after] = [earlier, later].map(conversationsByModel);
  return [...after.keys()]
    .filter((model) => [before, after].every((side) => side.get(model)?.length >= CHATS_TO_COMPARE))
    .map((model) => {
      const [old, recent] = [before, after].map((side) => ({ ...summary(side.get(model).flat()), conversations: side.get(model).length }));
      return { model, before: old, after: recent };
    })
    .filter((entry) => entry.before.per100 !== null && entry.after.per100 !== null) // no list price, nothing to set side by side
    .sort((a, b) => b.after.requests - a.after.requests);
}

function conversationsByModel(requests) {
  const chats = new Map();
  for (const request of requests) {
    const id = request.conversation ?? request.session;
    if (!chats.has(id)) chats.set(id, []);
    chats.get(id).push(request);
  }
  const models = new Map();
  for (const chat of chats.values()) {
    const counts = new Map();
    for (const { model } of chat) counts.set(model, (counts.get(model) || 0) + 1);
    const [main] = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (!models.has(main)) models.set(main, []);
    models.get(main).push(chat);
  }
  return models;
}

function summary(requests) {
  const report = analyse(requests);
  const priced = report.requests - report.unpriced.requests;
  return {
    days: report.activeDays,
    requests: report.requests,
    startTokens: report.start?.tokens ?? null,
    per100: priced ? (report.dollars / priced) * 100 : null,
    redoneShare: priced ? report.redoneShare : null,
  };
}

// ---------------------------------------------------------------- the day it was turned on

const marksFile = (env) => join(home(env), 'switch.json');

async function readMarks(env) {
  try {
    const marks = JSON.parse(await readIfThere(marksFile(env)) ?? '{}');
    return isObject(marks) ? Object.fromEntries(Object.entries(marks).filter(([, at]) => Number.isFinite(at))) : {};
  } catch {
    return {}; // without the date only the comparison is lost
  }
}

async function saveMarks(marks, env) {
  await mkdir(home(env), { recursive: true, mode: 0o700 });
  const draft = `${marksFile(env)}.${process.pid}.new`;
  await writeFile(draft, JSON.stringify(marks), { mode: 0o600 });
  await rename(draft, marksFile(env));
}
