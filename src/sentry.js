// The Guard: a Claude Code hook that speaks up before an expensive return to a conversation.
// Claude keeps a conversation in a cache for a while. After that, the next request pays to write
// all of it again. This file notices that moment and says so first.
//
// Turning it on also asks Claude Code to swap a long, idle conversation for a summary before that cache
// runs out. Claude Code does that part itself; we only lower the size it starts at, and only in its settings.
//
// The hook runs inside another program, so its first rule is to never get in the way by accident:
// anything unexpected means it says nothing and Claude Code carries on.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { BIN, isBroken, mustBeInstalled, nodePath } from './hookpath.js';
import { home } from './config.js';
import { costOfRequest } from './prices.js';
import { changeSettings, hookList, isObject, readIfThere, readSettings, removeHooks } from './settings.js';

const BIG = 100_000; // tokens; below this, writing it again costs too little to interrupt anyone
const FIVE_MINUTES = 5 * 60_000;
const ONE_HOUR = 60 * 60_000;
const TAIL = 1024 * 1024; // conversation files get huge, and only their end matters
const WIDEST_TAIL = 8 * TAIL;
const FORGET_AFTER = 30 * 24 * ONE_HOUR;

// Claude Code also sends its own messages through the "prompt submitted" hook. Nobody is there to
// send those a second time, so holding one would lose it.
const FROM_A_PROGRAM = /^\s*<(task-notification|cross-session-message|agent-message|teammate-message)\b/;
// A conversation that has set itself a timer will send prompts with nobody at the keyboard.
const SETS_TIMERS = /"name":"(CronCreate|ScheduleWakeup)"/;

// ---------------------------------------------------------------- the hook

/** `compressly hook`: reads what Claude Code sends and, only when it matters, answers. */
export async function runHook({ input, output, env = process.env, now = Date.now() }) {
  try {
    const chunks = [];
    for await (const chunk of input) chunks.push(Buffer.from(chunk));
    const answer = await answerFor(JSON.parse(Buffer.concat(chunks).toString('utf8')), env, now);
    if (answer) output.write(`${JSON.stringify(answer)}\n`);
  } catch {
    // Silence is the safe answer. A broken Guard must not break anyone's conversation.
  }
}

async function answerFor(event, env, now) {
  const resuming = event.hook_event_name === 'SessionStart' && event.source === 'resume';
  const prompting = event.hook_event_name === 'UserPromptSubmit';
  if (!resuming && !prompting) return null;

  const last = await lastRequest(event.transcript_path);
  if (!last) return null;
  const idle = now - last.at;
  if (idle <= (last.oneHour ? ONE_HOUR : FIVE_MINUTES) || last.context <= BIG) return null;

  const size = `This conversation is ${withCommas(last.context)} tokens and has been idle for ${duration(idle)}, so Claude's cache of it has most likely run out.`;
  const price = reloadPrice(last);
  const cost = price === null ? 'The next message has to load all of it again.'
    : `Loading it again will cost ${price} at API list prices.`;
  const cheaper = 'For a new topic, /clear or a new session is cheaper.';

  if (prompting && canHold(event, env, last)) {
    // Sending it again is the person's answer, so the second time we say nothing at all.
    if (await setsTimersAnywhere(event.transcript_path)) return { systemMessage: `Compressly Guard: ${size} ${cost} ${cheaper}` };
    if (!await holdOnce(event.session_id, last.at, now)) return null;
    return { decision: 'block', reason: `Compressly Guard held this message once. ${size} ${cost} Send it again to go ahead. ${cheaper}` };
  }
  return { systemMessage: `Compressly Guard: ${size} ${cost} ${cheaper}` };
}

/** A hold is only fair when a person is typing in a terminal and can simply send it again. */
function canHold(event, env, last) {
  // Claude Code sets this to "cli" for its terminal screen, and to other values for scripts and
  // other apps. It is not in the official documentation, so anything else means "don't hold".
  return env.CLAUDE_CODE_ENTRYPOINT === 'cli'
    && env.CLAUDE_CODE_REMOTE !== 'true'
    && !event.agent_id
    && typeof event.session_id === 'string'
    && typeof event.prompt === 'string'
    && !FROM_A_PROGRAM.test(event.prompt)
    && !last.setsTimers;
}

/** True the first time for this silence. After that the same silence is let through. */
async function holdOnce(sessionId, lastAt, now) {
  const folder = join(home(), 'guard-held');
  // One small file per conversation, so two terminals can't overwrite each other's note.
  const note = join(folder, createHash('sha256').update(sessionId).digest('hex'));
  if (await readIfThere(note) === String(lastAt)) return false;
  // If the note can't be written this throws, and nothing is held: a hold we forget would repeat forever.
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(note, String(lastAt), { mode: 0o600 });
  await forgetOld(folder, now).catch(() => {});
  return true;
}

async function forgetOld(folder, now) {
  for (const name of await readdir(folder)) {
    const path = join(folder, name);
    if (now - (await stat(path)).mtimeMs > FORGET_AFTER) await rm(path, { force: true });
  }
}

/** Looks through the whole conversation, in pieces, for a timer. Only done just before holding, so it rarely runs. */
async function setsTimersAnywhere(path) {
  let end = '';
  for await (const piece of createReadStream(path, { encoding: 'latin1', highWaterMark: TAIL })) {
    if (SETS_TIMERS.test(end + piece)) return true;
    end = piece.slice(-64); // the name may be cut in two between pieces
  }
  return false;
}

/** The last request in a conversation file: when, how big, which model, how long it is cached. */
async function lastRequest(path) {
  if (typeof path !== 'string' || !(await stat(path)).isFile()) return null;
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    for (const span of [TAIL, WIDEST_TAIL]) {
      const start = Math.max(0, size - span);
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
      const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
      if (start > 0) lines.shift(); // we probably landed in the middle of this one
      const last = findLast(lines);
      if (last !== undefined) return last && { ...last, setsTimers: lines.some((line) => SETS_TIMERS.test(line)) };
      if (start === 0) break;
    }
    return null;
  } finally {
    await file.close();
  }
}

/**
 * Walks backwards through the lines. Gives the request, or null when the conversation was
 * summarised since (its old size no longer applies), or undefined when these lines don't say.
 * Only sizes, times and model names are picked out. Message text is never kept.
 */
function findLast(lines) {
  let last;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/"usage"|compact_boundary|isCompactSummary/.test(lines[i])) continue;
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; } // a line still being written
    if (!entry || entry.isSidechain) continue; // helpers have their own, separate cache
    if (!last && (entry.subtype === 'compact_boundary' || entry.isCompactSummary)) return null;
    const usage = entry.type === 'assistant' && entry.message?.usage;
    if (!usage) continue;
    const written = count(usage.cache_creation_input_tokens);
    if (!last) {
      const context = count(usage.input_tokens) + written + count(usage.cache_read_input_tokens);
      const at = Date.parse(entry.timestamp);
      if (!context || Number.isNaN(at)) continue; // error notices are logged with all zeros
      last = { at, context, model: entry.message.model, fast: usage.speed === 'fast', geo: usage.inference_geo, oneHour: false };
    }
    // A request that only read from the cache doesn't say how long it lasts, so look further back.
    if (written > 0) return { ...last, oneHour: count(usage.cache_creation?.ephemeral_1h_input_tokens) > 0 };
  }
  return last;
}

const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

/** What writing the whole conversation into the cache again costs, or null when we don't know. */
function reloadPrice({ model, context, oneHour, fast, geo }) {
  const cost = costOfRequest({ model, fast, geo, input: 0, write5m: oneHour ? 0 : context, write1h: oneHour ? context : 0, read: 0, output: 0 });
  if (!cost) return null;
  return cost.total < 0.01 ? 'less than $0.01' : `about $${cost.total.toFixed(2)}`;
}

// toLocaleString would do this, but loading Node's language data takes about 50 ms on every prompt.
const withCommas = (number) => String(number).replace(/\B(?=(\d{3})+$)/g, ',');

function duration(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`;
  return `${Math.floor(minutes / (24 * 60))} days`;
}

// ---------------------------------------------------------------- turning it on and off

const EVENTS = { SessionStart: { matcher: 'resume' }, UserPromptSubmit: {} };

// Node and the script are passed as separate items, so no shell reads them and spaces in folder
// names need no quoting, on any system.
const ourHook = () => ({ type: 'command', command: nodePath(), args: [BIN, 'hook'], timeout: 5 });
// Claude Code's own setting: how big a conversation must be before it is shortened while idle. It starts at
// 200,000 by default, and it accepts nothing lower than 100,000, which is also where our warning starts.
const SHORTEN_FROM = 'CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS';
const isOurs = (hook) => Array.isArray(hook?.args) && hook.args.length === 2
  && basename(String(hook.args[0])) === 'compressly.js' && hook.args[1] === 'hook';

/** `compressly shrink --guard on|off|status`: adds or removes our two hooks, and the size idle shortening starts at, in Claude Code's settings. */
export async function setGuard(mode, { env = process.env } = {}) {
  if (!['on', 'off', 'status'].includes(mode)) throw new Error('Use on, off or status.');
  const installed = (settings) => Object.keys(EVENTS)
    .every((event) => groupsOf(settings, event).some((group) => group?.hooks?.some(isOurs)));
  if (mode === 'status') {
    const { file, settings } = await readSettings(env);
    return { on: installed(settings), file, changed: false, broken: ourHooks(settings).some(isBroken), idle: idleShortening(settings) };
  }
  if (mode === 'on') mustBeInstalled();
  const change = mode === 'on' ? switchOn : switchOff;
  const { file, changed, settings } = await changeSettings({ env, owner: 'guard', change });
  return { on: installed(settings), file, changed, idle: idleShortening(settings) };
}

const ourHooks = (settings) => Object.keys(EVENTS).flatMap((event) => groupsOf(settings, event))
  .flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : [])).filter(isOurs);

function switchOn(settings, note, file) {
  addHooks(settings, file);
  if (addShortening(settings, file)) note.shortens = true;
  note.on = true;
}

function switchOff(settings, note) {
  removeHooks(settings, isOurs);
  removeShortening(settings, note);
  for (const key of Object.keys(note)) delete note[key];
}

const groupsOf = (settings, event) => (Array.isArray(settings.hooks?.[event]) ? settings.hooks[event] : []);

function addHooks(settings, file) {
  for (const [event, extra] of Object.entries(EVENTS)) {
    const groups = hookList(settings, event, file);
    let found = false;
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) continue;
      group.hooks.forEach((hook, i) => {
        if (!isOurs(hook)) return;
        group.hooks[i] = ourHook(); // brings the paths up to date after Node or Compressly has moved
        found = true;
      });
    }
    if (!found) groups.push({ ...extra, hooks: [ourHook()] });
  }
}

const isSwitchedOn = (value) => value !== undefined && !['', '0', 'false', 'no', 'off'].includes(String(value).toLowerCase());

/** What these settings say about shortening idle conversations: from which size, or that the person turned it off. */
function idleShortening(settings) {
  const env = isObject(settings.env) ? settings.env : {};
  const turnedOff = settings.idleCompaction === false || settings.autoCompactEnabled === false
    || isSwitchedOn(env.DISABLE_AUTO_COMPACT) || isSwitchedOn(env.DISABLE_COMPACT);
  const size = Number(env[SHORTEN_FROM]);
  const isSet = Number.isInteger(size) && size > 0;
  return { turnedOff, from: isSet && !turnedOff ? Math.max(size, BIG) : null };
}

/** True when we added the setting. A size the person chose, or a decision to turn shortening off, is left alone. */
function addShortening(settings, file) {
  if (settings.env !== undefined && !isObject(settings.env)) throw new Error(`The "env" part of ${file} isn't laid out as expected, so nothing was changed.`);
  if (settings.env?.[SHORTEN_FROM] !== undefined || idleShortening(settings).turnedOff) return false;
  settings.env = { ...settings.env, [SHORTEN_FROM]: String(BIG) };
  return true;
}

/** Takes the size out again, but only if we put it there and nobody has changed it since. */
function removeShortening(settings, note) {
  if (!note.shortens || settings.env?.[SHORTEN_FROM] !== String(BIG)) return;
  delete settings.env[SHORTEN_FROM];
}
