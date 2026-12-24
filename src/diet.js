// The diet: what every Claude Code conversation starts with, and which skills the logs never show in use.
//
// Each request carries the same beginning again: the list of installed skills, the rules files and the
// instructions of every MCP server. This file measures that start and can hide skills the logs never show
// in use, through Claude Code's own `skillOverrides` setting. It never moves, edits or deletes a skill, a
// rules file or an MCP server, and it keeps only names, counts and sizes: never a description or a folder.
//
// The list always holds every skill name, and its descriptions share a budget of about 1% of the context
// window (code.claude.com/docs/en/skills.md). Claude Code drops the descriptions of the least used skills
// first, so hiding a few frees nothing while what stays still fills the budget, and hiding nearly all of
// them frees the room they were taking. "user-invocable-only" hides a skill from Claude and keeps `/name`
// working, so the person keeps every tool they had. Skills from a marketplace plugin ignore it.
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { home } from './config.js';
import { checkDays } from './bill.js';
import { logFolders, readLogs } from './logs.js';
import { changeSettings, isObject, readSettings } from './settings.js';
import { frontCost, localDay } from './waste.js';

const DAY = 24 * 60 * 60 * 1000;
// Characters per token when the logs can't say: the old rough rule, which reads sizes too low.
const GUESSED_RATIO = 4;
const HEAD = 64 * 1024; // frontmatter sits at the top of SKILL.md, and some of those files run to megabytes
const DESC_CAP = 1536; // documented: description and when_to_use together are cut at this many characters
const DAYS_NEEDED = 3; // fewer than this and a skill used once a month would look unused
const HIDE = 'user-invocable-only'; // Claude doesn't see the skill, and /name still works
// Names are printed, so only plain ones are passed on, exactly like the log reader does.
const PLAIN_NAME = /^(?=.*\w)[\w.:-]{1,64}$/;
const PLAIN_FILE = /^[\w. -]{1,60}$/;
const BAD_NAME = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// ---------------------------------------------------------------- the three commands

/** What fills the start, how often each skill was used, and what hiding the unused ones would save. */
export async function makeDiet({ days = 30, now = Date.now(), env = process.env, keep } = {}) {
  checkDays(days);
  const wanted = keepNames(keep);
  const config = configFolder(env);
  const since = now - days * DAY;

  const installed = await skillsOnDisk(config);
  const overrides = await overridesNow(env);
  // One ratio for every text size here, measured from the person's own logs, so both sides of the
  // saving below are in the same unit as the list that was sent.
  const { requests, times, ratio, measured } = await logsIn(env, since, now);

  const rows = installed.map((skill) => {
    const value = overrideFor(overrides, skill); // the person's own choice, when they made one
    const hidden = value === HIDE || value === 'off';
    return {
      ...skill,
      set: value !== undefined, // any override at all means "leave this one alone"
      listed: !skill.quiet && !hidden, // disable-model-invocation already keeps it out of the list
      times: (times.get(skill.folder) ?? 0) + (skill.name === skill.folder ? 0 : times.get(skill.name) ?? 0),
      tokens: entryTokens(skill, ratio),
    };
  });
  const listed = rows.filter((row) => row.listed);

  const newest = newestStart(requests);
  const parts = newest?.parts ?? [];
  const list = skillsSent(requests);
  // A skill that arrived a moment ago hasn't had a fair chance to be used.
  const activeAfter = activeDaysAfter(requests);
  const fromDisk = sum(listed.map((row) => row.tokens));
  const unjudged = listed
    .filter((row) => !row.set && row.times === 0 && !wanted.has(row.folder.toLowerCase()) && !wanted.has(row.name.toLowerCase()));
  // Skills the logs can't judge yet are kept out of `unused`, so they stay in what the saving is measured against.
  const fresh = new Set(unjudged
    .filter((row) => requests.length > 0 && (activeAfter(row.changedAt) < DAYS_NEEDED))
    .map((row) => row.folder));
  const tooNew = unjudged
    .filter((row) => fresh.has(row.folder))
    .sort((a, b) => b.tokens - a.tokens || (a.folder < b.folder ? -1 : 1))
    .map((row) => row.folder);
  const unused = unjudged
    .filter((row) => !fresh.has(row.folder))
    .sort((a, b) => b.tokens - a.tokens || (a.folder < b.folder ? -1 : 1))
    .map((row) => ({ name: row.folder, tokens: row.tokens }));
  const used = listed
    .filter((row) => row.times > 0)
    .sort((a, b) => b.times - a.times || (a.folder < b.folder ? -1 : 1))
    .map((row) => ({ name: row.folder, times: row.times }));
  const saving = savedTokens({ list, fromDisk, listed: listed.length, unused });
  const saves = { tokens: saving.tokens, dollars: null, ...(saving.unknown ? { unknown: true } : {}) };
  // A rough upper limit: what those tokens cost in the requests of the period, as the first tokens of each.
  saves.dollars = requests.length ? dollarsWorth(requests, saves.tokens) : null;

  return {
    job: 'shrink', kind: 'diet', status: 'done', mode: 'plan',
    activeDays: activeDaysOf(requests),
    days,
    ratioMeasured: measured,
    start: newest,
    skills: { installed: rows.length, listed: listed.length, tokens: list?.tokens ?? fromDisk, unused, tooNew, used, saves },
    rules: await rulesFrom(parts, config, newest === null, ratio),
    servers: serversFrom(parts, requests),
    applied: (await ours(env, overrides)).length,
  };
}

/** How many skills this command is hiding now. Reads two small files and no logs. */
export async function hiddenSkills(env = process.env) {
  return (await ours(env, await overridesNow(env))).length;
}

/** Hides every skill the logs never show in use. Refuses when the logs can't judge, changing nothing. */
export async function applyDiet({ env = process.env, keep, days = 30, now = Date.now() } = {}) {
  checkDays(days);
  // The plan says which skills look unused, so it comes first: nothing is written until it is read.
  const plan = await makeDiet({ days, now, env, keep });
  const { settings, file } = await readSettings(env); // a broken file says so here, before anything changes
  notAnObject(settings, file);
  if (!plan.activeDays) {
    throw new Error(`There are no Claude Code sessions in the last ${days === 1 ? 'day' : `${days} days`}, so there is nothing to judge skills by. Nothing was changed.`);
  }
  if (plan.activeDays < DAYS_NEEDED) {
    const found = `${plan.activeDays} active ${plan.activeDays === 1 ? 'day' : 'days'}`;
    throw new Error(`The logs hold only ${found}, and hiding a skill needs ${DAYS_NEEDED}. Nothing was changed: a skill used once a month would look unused here.`);
  }

  const adding = plan.skills.unused.map((row) => row.name).filter((name) => !RESERVED_KEYS.has(name));
  const written = { hidden: [], applied: plan.applied, added: 0 };
  const { changed, file: where } = await changeSettings({
    env,
    owner: 'diet',
    change: (settings, note) => {
      notAnObject(settings, file);
      // Nothing to hide: the person's file and our note are left exactly as they are, so a command that
      // has nothing to do doesn't change their settings or leave a note that undo would have to chase.
      if (!adding.length) return;
      const prior = Array.isArray(note.names) ? note.names : [];
      const newlyAdded = [];
      const existing = isObject(settings.skillOverrides) ? settings.skillOverrides : null;
      for (const name of adding) {
        // A value the person set themselves (even between plan and lock) is theirs and never claimed by us.
        if (existing && Object.hasOwn(existing, name)) continue;
        newlyAdded.push(name);
      }
      if (!newlyAdded.length) {
        written.applied = prior.filter((name) => existing?.[name] === HIDE).length;
        return;
      }
      const overrides = (settings.skillOverrides ??= {});
      for (const name of newlyAdded) overrides[name] = HIDE;
      const mine = new Set([...prior, ...newlyAdded]);
      note.names = [...mine];
      written.added = newlyAdded.length;
      written.hidden = note.names.filter((name) => overrides[name] === HIDE);
      written.applied = written.hidden.length;
    },
  });
  // With nothing added there is nothing to report, while `applied` still reflects how many are already hidden.
  return { ...plan, mode: 'apply', file: where, changed: changed && written.added > 0, hidden: written.hidden, applied: written.applied };
}

/** Takes back only the names this command added, and only where the value is still ours. */
export async function undoDiet({ env = process.env } = {}) {
  const plan = await makeDiet({ env });
  const written = { removed: [] };
  const { changed, file } = await changeSettings({
    env,
    owner: 'diet',
    change: (settings, note) => {
      const mine = Array.isArray(note.names) ? note.names : [];
      const overrides = isObject(settings.skillOverrides) ? settings.skillOverrides : null;
      for (const name of mine) {
        if (!overrides || overrides[name] !== HIDE) continue; // the person changed or removed it: theirs
        delete overrides[name];
        written.removed.push(name);
      }
      // What is left of our note is what is still ours, which after this is nothing.
      const left = overrides ? mine.filter((name) => overrides[name] === HIDE) : [];
      if (left.length) note.names = left;
      else delete note.names;
      // An empty box we emptied is taken out by the settings code, which knows whether the person had it.
    },
  });
  return { ...plan, mode: 'undo', file, changed, hidden: written.removed, applied: 0 };
}

// ---------------------------------------------------------------- the skills on disk

/**
 * When a skill arrived, so the diet leaves alone anything the logs can't judge yet.
 *
 * The day its SKILL.md last changed is the only time used. Creation times don't help: a copy's creation is
 * the copy's own, and the entries in `<config>/skills` are written in bulk by installers — on this computer
 * 251 links and 250 skill folders were all re-created inside one minute. Where the file has no time to
 * read, the folder's creation stands in, because nothing else can speak for it.
 *
 * A skill that arrived after the logs began isn't condemned on that alone: what counts is how much of the
 * logs came after it. Fewer than the three active days this command needs before it hides anything, and
 * the skill is too new to judge — a skill added yesterday has had no chance to be used yet.
 */
async function newnessOf(path, folder) {
  const file = await stat(path).catch(() => null);
  if (file?.mtimeMs) return file.mtimeMs;
  const dir = await stat(folder).catch(() => null);
  return Number(dir?.birthtimeMs) || 0;
}

/** Every skill in `<config>/skills/<name>/SKILL.md`, following links and skipping what can't be read. */
async function skillsOnDisk(config) {
  const folder = join(config, 'skills');
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const found = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || RESERVED_KEYS.has(entry.name) || BAD_NAME.test(entry.name)) continue; // .trash, prototype keys and control chars are not skills
    // A folder here may be a link to the real skill, so the target decides whether it is a folder at all.
    const dir = join(folder, entry.name);
    const info = await stat(dir).catch(() => null);
    if (!info?.isDirectory()) continue;
    const text = await head(join(dir, 'SKILL.md'));
    if (text === null) continue; // no SKILL.md, or one we may not open: not a skill we can measure
    found.push(readSkill(entry.name, text, await newnessOf(join(dir, 'SKILL.md'), dir)));
  }
  return found;
}

/** The first bytes of a file, or null when it can't be read. */
async function head(path) {
  try {
    const handle = await open(path, 'r');
    try {
      const buffer = Buffer.alloc(HEAD);
      const { bytesRead } = await handle.read(buffer, 0, HEAD, 0);
      return buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** The four fields of a skill that matter here. Everything else in the file is left alone and unread. */
function readSkill(folder, text, changedAt) {
  const fields = frontmatter(text);
  const named = typeof fields.name === 'string' && PLAIN_NAME.test(fields.name.trim()) ? fields.name.trim() : '';
  return {
    folder,
    // The command name, which is the folder name unless the frontmatter gives one. The listing shows the
    // folder and puts this name in brackets beside it, so both are kept and both count as one skill.
    name: named || folder,
    description: typeof fields.description === 'string' ? fields.description : '',
    whenToUse: typeof fields.when_to_use === 'string' ? fields.when_to_use : '',
    // Already out of Claude's list without any setting, so there is nothing for the diet to do.
    quiet: String(fields['disable-model-invocation']).trim().toLowerCase() === 'true',
    changedAt,
  };
}

/**
 * The fields of a SKILL.md frontmatter block. Only what is needed is read: plain values, quoted values,
 * folded (>), literal (|) and values that carry on over several lines. A broken block has no fields at all
 * rather than throwing, so one odd skill can't stop the rest from being measured.
 */
function frontmatter(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].trim() !== '---') return {};
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end < 0) return {}; // never closed: there is no block to read
  const fields = {};
  let i = 1;
  while (i < end) {
    const line = lines[i];
    i++;
    if (!line.trim() || line.trimStart().startsWith('#')) continue; // a comment or a blank line
    const match = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!match) continue; // a nested line, or something odd: not one of ours
    const key = match[1].toLowerCase();
    const rest = match[2].trim();
    if (/^[|>][+-]?\d*$/.test(rest)) {
      // A block value: every line under it, keeping its own indentation, until a line starts over.
      const gathered = [];
      let indent = -1;
      while (i < end) {
        const raw = lines[i];
        if (raw.trim()) {
          const level = raw.length - raw.trimStart().length;
          if (indent < 0) indent = level;
          if (level < indent) break; // a new field starts here
          gathered.push(raw.slice(indent));
        } else gathered.push('');
        i++;
      }
      while (gathered.length && !gathered.at(-1)) gathered.pop();
      fields[key] = rest.startsWith('>') ? folded(gathered) : gathered.join('\n');
      continue;
    }
    // A plain value may carry on over the next lines, as long as they are indented and aren't a new field.
    const more = [];
    while (i < end && /^\s+\S/.test(lines[i]) && !/^\s*[A-Za-z][\w-]*\s*:/.test(lines[i])) {
      more.push(lines[i].trim());
      i++;
    }
    fields[key] = plain([rest, ...more].join(' '));
  }
  return fields;
}

/** A folded block: a line break inside a paragraph reads as a space, and a blank line as one break. */
function folded(lines) {
  const paragraphs = [];
  for (const line of lines) {
    if (!line) paragraphs.push('');
    else if (paragraphs.length && paragraphs.at(-1) !== '') paragraphs[paragraphs.length - 1] += ` ${line}`;
    else paragraphs.push(line);
  }
  return paragraphs.join('\n').trim();
}

/** A value as written, without the quotes around it. */
function plain(value) {
  const text = value.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1).replaceAll('\\"', '"').replaceAll('\\\\', '\\');
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
  return text;
}

/**
 * How much room one skill takes in the listing: its name, the name in brackets when the skill answers to
 * two, and the description cut at the documented cap of 1,536 characters.
 */
function entryChars(skill) {
  const text = [skill.description, skill.whenToUse].filter(Boolean).join(' ');
  const alias = skill.name === skill.folder ? 0 : skill.name.length + 3; // " (name)"
  return 2 + skill.folder.length + alias + 2 + Math.min(text.length, DESC_CAP) + 1; // "- ", ": ", "\n"
}

const entryTokens = (skill, ratio) => Math.max(1, Math.round(entryChars(skill) / ratio));

// ---------------------------------------------------------------- what the start holds

/** The newest main conversation whose start the logs itemise, and its parts. */
function newestStart(requests) {
  let newest = null;
  for (const request of requests) {
    if (request.side || !request.start) continue;
    if (!newest || request.at >= newest.at) newest = request;
  }
  return newest ? { tokens: newest.start.tokens, parts: newest.start.parts } : null;
}

/**
 * The skill list as it was last sent: its size, and how many names were in it. Null when no logged start
 * shows one. This looks further back than `newestStart`, because a conversation picked up after a
 * compaction may itemise its rules and servers without a skill list.
 */
function skillsSent(requests) {
  let sent = null;
  for (const request of requests) {
    if (request.side || !request.start) continue;
    const part = request.start.parts.find((candidate) => candidate.kind === 'skills');
    if (part?.tokens) sent = { tokens: part.tokens, count: part.count ?? 0 };
  }
  return sent;
}

/** The rules files in the start, biggest first, by file name only: a folder would say who the person is. */
async function rulesFrom(parts, config, withoutLogs, ratio) {
  if (withoutLogs) return rulesOnDisk(config, ratio);
  return parts
    .filter((part) => part.kind === 'rules')
    .map((part) => ({ name: PLAIN_FILE.test(part.name) ? part.name : '(name not logged)', scope: '', tokens: part.tokens }))
    .sort((a, b) => b.tokens - a.tokens);
}

/** Without logs, the rules file Claude Code always reads. Its size is measured, its text is not kept. */
async function rulesOnDisk(config, ratio) {
  const text = await head(join(config, 'CLAUDE.md'));
  if (!text) return [];
  return [{ name: 'CLAUDE.md', scope: '', tokens: Math.round(text.length / ratio) }];
}

/**
 * The MCP servers in the start: the instructions they add and the tools they list, added up per server,
 * with how many of their results the logs hold. Biggest first.
 */
function serversFrom(parts, requests) {
  // How many results each server's tools returned in the period, by the spelling the tool calls use.
  const calls = new Map();
  for (const request of requests) {
    for (const added of request.added ?? []) {
      const server = serverIn(added.tool);
      if (!server) continue;
      const seen = calls.get(alike(server)) ?? { name: server, count: 0 };
      calls.set(alike(server), { name: seen.name, count: seen.count + 1 });
    }
  }
  const servers = new Map();
  const row = (name) => {
    const key = alike(name);
    if (!servers.has(key)) servers.set(key, { name, tokens: 0, calls: 0 });
    return servers.get(key);
  };
  // Instructions come first because their spelling is the friendliest: "claude.ai Docs" over "claude_ai_Docs".
  for (const kind of ['mcp', 'tools']) {
    for (const part of parts) if (part.kind === kind && part.name) row(part.name).tokens += part.tokens;
  }
  for (const [key, { name, count }] of calls) {
    if (servers.has(key)) servers.get(key).calls = count;
    else servers.set(key, { name, tokens: 0, calls: count });
  }
  return [...servers.values()]
    .filter((server) => server.tokens > 0 || server.calls > 0)
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || (a.name < b.name ? -1 : 1));
}

/** The server behind a tool name the logs use, such as "fizzy (MCP)". */
function serverIn(tool) {
  if (typeof tool !== 'string' || !tool.endsWith(' (MCP)')) return '';
  return tool.slice(0, -' (MCP)'.length);
}

// The same server is spelled differently in different places: its instructions say "claude.ai Docs" while
// its tools say "claude_ai_Docs". Names are compared with everything but letters, digits and dashes turned
// into an underscore, and the friendliest spelling found is the one shown.
const alike = (name) => String(name ?? '').replace(/[^\p{L}\p{N}-]+/gu, '_').replace(/^_+|_+$/g, '').toLowerCase();

// ---------------------------------------------------------------- what hiding the unused ones saves

/**
 * The room hiding the unused skills would free.
 *
 * A description only leaves the list if what stays still fits, because Claude Code fills its budget from
 * the skills used most. So the answer needs three things: how big the list was sent, how many names were
 * in it, and how big our entries are. The entries we can't see (bundled skills, plugin skills, the wording
 * around the list) stay, taken at our own average size. That is what turns "hide 225 of 238" into a real
 * number instead of a zero.
 */
function savedTokens({ list, fromDisk, listed, unused }) {
  if (!unused.length) return { tokens: 0 };
  const hidden = sum(unused.map((row) => row.tokens));
  // Without logs there is no sent list to judge against, so the entries we hide are the whole estimate.
  if (!list) return { tokens: hidden };
  // Older logs didn't say how many names were sent, so how full the list is can't be known. Never guess.
  if (!(list.count > 0)) return { tokens: 0, unknown: true };
  const unseen = Math.max(0, list.count - listed);
  const stays = Math.round(fromDisk - hidden + unseen * (fromDisk / Math.max(1, listed)));
  return { tokens: Math.max(0, list.tokens - Math.min(list.tokens, stays)) };
}

/** Over the period's main requests, what those tokens cost as the first tokens of the request. */
function dollarsWorth(requests, tokens) {
  if (!(tokens > 0)) return 0;
  let total = 0;
  for (const request of requests) {
    if (request.side) continue;
    const start = request.start?.tokens ?? 0;
    if (!start) continue;
    const less = Math.min(tokens, start);
    total += frontCost(request, start) - frontCost(request, start - less);
  }
  return total;
}

// ---------------------------------------------------------------- the settings and the log files

/** The overrides already in the settings. A file we can't read is treated as having none. */
async function overridesNow(env) {
  try {
    const { settings } = await readSettings(env);
    return isObject(settings.skillOverrides) ? settings.skillOverrides : {};
  } catch {
    return {};
  }
}

/** The person's own value for a skill, under either of the two names it answers to. */
function overrideFor(overrides, skill) {
  for (const key of [skill.folder, skill.name]) if (Object.hasOwn(overrides, key)) return overrides[key];
  return undefined;
}

/** Refuses a `skillOverrides` that isn't a list of skills, without touching anything. */
function notAnObject(settings, file) {
  if (settings.skillOverrides !== undefined && !isObject(settings.skillOverrides)) {
    throw new Error(`The "skillOverrides" part of ${file} isn't a list of skills, so nothing was changed. Fix it, then try again.`);
  }
}

/**
 * The skills this command hid and still hides, as far as the settings and our own note agree.
 *
 * This is a plain read on purpose. Showing the diet must not touch anything, not even a lock file in
 * Compressly's own folder, so the note is opened directly instead of going through `changeSettings`.
 * Only the names are used; the note's other fields are none of our business here.
 */
async function ours(env, overrides) {
  let notes = {};
  try {
    const parsed = JSON.parse(await readFile(join(home(env), 'guard-settings.json'), 'utf8'));
    if (isObject(parsed)) notes = parsed;
  } catch {
    return [];
  }
  const file = resolve(configFolder(env), 'settings.json');
  const note = notes[file]?.owners?.diet ?? {};
  const names = new Set();
  for (const name of Array.isArray(note.names) ? note.names : []) {
    if (Object.hasOwn(overrides, name) && overrides[name] === HIDE) names.add(name);
  }
  return [...names];
}

/**
 * The period's requests, skill usage and the person's own characters-per-token. A computer with no logs
 * still gets a diet, from the disk; then the sizes fall back to the old rough rule and say so.
 */
async function logsIn(env, since, now) {
  const guessed = { requests: [], times: new Map(), ratio: GUESSED_RATIO, measured: false };
  const folders = logFolders(env);
  if (!folders.length) return guessed;
  try {
    const { requests, skills, charsPerToken, ratioMeasured } = await readLogs({ folders, since, until: now });
    return { requests, times: skills ?? new Map(), ratio: charsPerToken || GUESSED_RATIO, measured: ratioMeasured === true };
  } catch {
    return guessed;
  }
}

/** The folder Claude Code reads its settings and skills from: the first CLAUDE_CONFIG_DIR, or ~/.claude. */
function configFolder(env) {
  const chosen = String(env.CLAUDE_CONFIG_DIR || '').split(',').map((part) => part.trim()).find(Boolean);
  return chosen ? resolve(chosen) : join(env.HOME || homedir(), '.claude');
}

const activeDaysOf = (requests) => new Set(requests.map((request) => localDay(request.at))).size;

/** How many of the logs' active days came after a moment: the time a skill has been where it could be used. */
function activeDaysAfter(requests) {
  const lastOfDay = new Map(); // local day -> its latest request
  for (const request of requests) lastOfDay.set(localDay(request.at), request.at);
  return (moment) => [...lastOfDay.values()].filter((at) => at >= moment).length;
}
const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);

/** `--keep a,b` or ["a", "b"], compared without regard to case. */
function keepNames(keep) {
  const list = Array.isArray(keep) ? keep : String(keep ?? '').split(',');
  return new Set(list.map((name) => String(name).trim().toLowerCase()).filter(Boolean));
}
