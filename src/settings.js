// The one careful way Compressly changes Claude Code's settings file (settings.json).
// The guard, the compressor and the diet all go through here, so that they can be switched on and off
// in any order and the person ends up with exactly the file they started with.
//
// The idea: before our first change we keep a copy of their file. Each feature keeps a small note of
// what it added. When the last feature is switched off and the settings mean the same as that copy,
// the copy goes back, byte for byte. If they edited the file themselves in between, their edits stay.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, link, mkdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { home } from './config.js';

const OWNERS = ['guard', 'compress', 'diet'];

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Claude Code's settings as they are now. `target` is the real file when `file` is a link to it. */
export async function readSettings(env = process.env) {
  const folder = String(env.CLAUDE_CONFIG_DIR || '').split(',').map((part) => part.trim()).find(Boolean);
  const file = resolve(folder || join(env.HOME || homedir(), '.claude'), 'settings.json');
  // Many people link this file to a copy in their own backups, so we change the real file.
  const target = await followLinks(file);
  const text = await readIfThere(target);
  return { file, target, text, settings: text === null ? {} : parseSettings(text, file) };
}

/**
 * Lets one feature change the settings. `change(settings, note, file)` edits both objects in place:
 * `settings` is the parsed file, `note` is that feature's own memory, kept until its next call.
 * A note left empty means "nothing of mine is in there any more". If `change` throws, nothing happens.
 */
export async function changeSettings({ env = process.env, owner, change }) {
  if (!OWNERS.includes(owner)) throw new Error(`Unknown owner of a settings change: ${owner}`);
  // One command at a time, or two of them could each save notes that forget the other's.
  return oneAtATime(env, async () => {
    const { file, target, text, settings } = await readSettings(env);
    const notes = await readNotes(env);
    const saved = notes[file];
    const record = saved ? await recordFrom(saved, file, settings, env) : null;
    const note = structuredClone(record?.owners[owner] ?? {});
    const before = structuredClone(settings);

    await change(settings, note, file);
    tidy(settings, before, record?.meant ?? {});

    const { [owner]: _previous, ...owners } = record?.owners ?? {};
    if (Object.keys(note).length) owners[owner] = note;
    const anyLeft = Object.keys(owners).length > 0;
    const edited = !isDeepStrictEqual(settings, before);
    // Nobody is left and the settings mean what they did before us: their own file goes back.
    const restore = !anyLeft && record?.original !== undefined && isDeepStrictEqual(settings, record.meant)
      && (text !== null || record.original === null);
    // A first record is only worth keeping if we are about to add something to the file.
    const keepRecord = anyLeft && (record !== null || edited);

    // The notes are saved before the settings: if the settings can't be written, the old notes come back.
    let original = record?.original;
    if (keepRecord) {
      if (!record) {
        original = text === null ? null : await readFile(target);
        if (original !== null) await saveOriginal(file, original, env);
      }
      notes[file] = { original: original === undefined ? undefined : original !== null, owners };
      await saveNotes(notes, env);
    }
    let changed = false;
    try {
      if (restore) changed = await putBack(target, record.original, text);
      else if (edited) {
        await writeSettings({ file, target, text, next: layOut(settings, text), backUp: !record });
        changed = true;
      }
    } catch (error) {
      if (keepRecord) {
        if (saved) notes[file] = saved;
        else delete notes[file];
        await saveNotes(notes, env);
      }
      throw error;
    }
    if (!keepRecord && saved) {
      delete notes[file];
      await saveNotes(notes, env);
      await rm(originalFile(file, env), { force: true });
    }
    return { file, changed, settings: restore ? record.meant : settings };
  });
}

// ---------------------------------------------------------------- shared by the features that add hooks

/** The list of hook groups for one event, made if it isn't there. Refuses a layout we don't understand. */
export function hookList(settings, event, file) {
  const unexpected = () => new Error(`The "hooks" part of ${file} isn't laid out as expected, so nothing was changed.`);
  if (settings.hooks === undefined) settings.hooks = {};
  if (!isObject(settings.hooks)) throw unexpected();
  if (settings.hooks[event] === undefined) settings.hooks[event] = [];
  if (!Array.isArray(settings.hooks[event])) throw unexpected();
  return settings.hooks[event];
}

/** Takes out the hooks `isOurs` points at, and any group that is empty only because we left it. */
export function removeHooks(settings, isOurs) {
  if (!isObject(settings.hooks)) return;
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups) || !groups.some((group) => group?.hooks?.some?.(isOurs))) continue;
    settings.hooks[event] = groups.filter((group) => {
      if (!group?.hooks?.some?.(isOurs)) return true;
      group.hooks = group.hooks.filter((hook) => !isOurs(hook));
      return group.hooks.length > 0;
    });
  }
}

/**
 * Removes boxes like `"env": {}` or `"PostToolUse": []` that this change emptied and that the person
 * never had. Without this, switching features off in a different order would leave our empty boxes behind.
 */
function tidy(settings, before, original) {
  for (const [key, value] of Object.entries(settings)) {
    if (value === null || typeof value !== 'object') continue;
    if (isObject(value)) tidy(value, before?.[key] ?? {}, original?.[key] ?? {});
    const emptiedNow = !Object.keys(value).length && Object.keys(before?.[key] ?? {}).length > 0;
    if (emptiedNow && !Object.hasOwn(original ?? {}, key)) delete settings[key];
  }
}

// ---------------------------------------------------------------- notes

// The name is from when only the guard existed. People already have this file, so it stays.
const notesFile = (env) => join(home(env), 'guard-settings.json');
const originalFile = (file, env) => join(home(env), `guard-original-${createHash('sha256').update(file).digest('hex').slice(0, 16)}`);

/**
 * What we know about one settings file: the original bytes (`null`: there was no file, `undefined`:
 * we don't know) and each feature's note. Returns null when nothing of ours can still be in the file.
 */
async function recordFrom(saved, file, settings, env) {
  // The first released guard kept its note directly here, without an `owners` box.
  const { original: hadFile, wrote: _unused, ...oldGuardNote } = saved;
  const owners = isObject(saved.owners) ? saved.owners : { guard: oldGuardNote };
  let original = hadFile === false ? null : undefined;
  let meant = {};
  if (hadFile === true) {
    try {
      original = await readFile(originalFile(file, env));
      meant = parseSettings(original.toString('utf8'), file);
    } catch {
      original = undefined; // the copy is gone or damaged: take our additions out one by one instead
    }
  }
  // The person undid everything by hand. The old copy is out of date, and a fresh one is needed next time.
  if (original !== undefined && isDeepStrictEqual(settings, meant)) return null;
  return { original, meant, owners };
}

async function readNotes(env) {
  try {
    const notes = JSON.parse(await readFile(notesFile(env), 'utf8'));
    if (isObject(notes)) return notes;
  } catch {
    // without a note, "off" still removes our hooks and tidies what they leave empty
  }
  return {};
}

async function saveNotes(notes, env) {
  await mkdir(home(env), { recursive: true, mode: 0o700 });
  const draft = `${notesFile(env)}.${process.pid}.new`;
  await writeFile(draft, JSON.stringify(notes, null, 2), { mode: 0o600 });
  await rename(draft, notesFile(env));
}

async function saveOriginal(file, bytes, env) {
  await mkdir(home(env), { recursive: true, mode: 0o700 });
  await writeFile(originalFile(file, env), bytes, { mode: 0o600 });
}

// ---------------------------------------------------------------- the lock

const WAIT = 5_000; // how long a command waits for its turn
const EMPTY_AFTER = 3_000; // a lock with nothing in it this long was left by a command that failed to write it
const STALE_AFTER = 60_000; // no change takes this long, whoever the number in the lock now belongs to

/** Runs `work` while holding a lock file, so two Compressly commands take turns. */
async function oneAtATime(env, work) {
  const lock = join(home(env), 'settings.lock');
  await mkdir(home(env), { recursive: true, mode: 0o700 });
  const mine = `${process.pid} ${randomUUID()}`;
  const giveUpAt = Date.now() + WAIT;
  while (!await claim(lock, mine)) {
    await clearIfAbandoned(lock, mine);
    if (Date.now() > giveUpAt) {
      throw new Error(`Another Compressly command is changing the settings. Try again. If none is running, delete ${lock}`);
    }
    await new Promise((done) => setTimeout(done, 20));
  }
  try {
    return await work();
  } finally {
    // Only ours: if we were slow enough to be taken for abandoned, the lock is someone else's now.
    if (await readIfThere(lock) === mine) await rm(lock, { force: true });
  }
}

/**
 * Takes the lock, or says false when someone else has it. The text is written to a file of our own
 * first and then linked into place, so a lock is never seen half made, even when the disk is full.
 */
async function claim(lock, mine) {
  const draft = `${lock}.${mine.replace(' ', '.')}`;
  try {
    await writeFile(draft, mine, { mode: 0o600 });
    await link(draft, lock).catch(async (error) => {
      if (error.code === 'EEXIST') throw error;
      await writeFile(lock, mine, { flag: 'wx', mode: 0o600 }); // a disk that has no links
    });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    await rm(draft, { force: true });
  }
}

/** A command that was killed can't remove its lock. Only one waiting command at a time may do it instead. */
async function clearIfAbandoned(lock, mine) {
  const clearing = `${lock}.clearing`;
  if (!await claim(clearing, mine)) {
    // Left by a command killed in the middle of clearing, which takes well under this long.
    const staleClearing = await abandonedHolder(clearing, WAIT);
    if (staleClearing !== null && await readIfThere(clearing) === staleClearing) await rm(clearing, { force: true });
    return;
  }
  try {
    const stale = await abandonedHolder(lock, STALE_AFTER);
    if (stale !== null && await readIfThere(lock) === stale) await rm(lock, { force: true });
  } finally {
    if (await readIfThere(clearing) === mine) await rm(clearing, { force: true });
  }
}

/** Returns the exact lock text when the lock is abandoned, or null when live or already gone. */
async function abandonedHolder(lock, maxAge) {
  const age = await ageOf(lock);
  const holder = await readIfThere(lock);
  if (holder === null) return null; // already gone
  if (age > maxAge) return holder;
  if (!holder.trim()) return age > EMPTY_AFTER ? holder : null;
  const pid = Number.parseInt(holder, 10);
  // A non-empty lock without a positive PID cannot belong to a live Compressly command.
  return !(pid > 0) || !isOurProcess(pid) ? holder : null;
}

/** How long since the file was written; 0 when it isn't there. A time in the future counts as old too. */
async function ageOf(path) {
  const info = await stat(path).catch(() => null);
  return info ? Math.abs(Date.now() - info.mtimeMs) : 0;
}

/** False when nothing has this number, or it now belongs to another user, so it can't be our command. */
function isOurProcess(pid) {
  try {
    process.kill(pid, 0); // signal 0 sends nothing; it only asks whether we could signal that process
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the settings file itself

function parseSettings(text, file) {
  let settings;
  try {
    settings = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`${file} isn't valid JSON, so it was left alone. Fix it, then try again.`);
  }
  if (!isObject(settings)) throw new Error(`${file} doesn't hold a settings object, so it was left alone.`);
  return settings;
}

/** Writes a finished copy and swaps it in, so a crash can't leave half a settings file. */
async function writeSettings({ file, target, text, next, backUp }) {
  await mkdir(dirname(target), { recursive: true });
  let mode = 0o600;
  if (text !== null) {
    // Check before making the backup, so an aborted write doesn't save someone else's concurrent edit as "before".
    await refuseIfChanged(target, text);
    mode = (await stat(target)).mode & 0o7777;
    // Kept from before our first change only, so it is never replaced. If `file` is a link inside a read-only
    // folder pointing to a writable target, save the backup beside `target` instead.
    if (backUp) {
      await copyFile(target, `${file}.before-compressly`, constants.COPYFILE_EXCL).catch(async (error) => {
        if (error.code === 'EEXIST') return;
        if ((error.code === 'EACCES' || error.code === 'EROFS') && file !== target) {
          await copyFile(target, `${target}.before-compressly`, constants.COPYFILE_EXCL).catch((inner) => {
            if (inner.code !== 'EEXIST') throw inner;
          });
          return;
        }
        throw error;
      });
    }
  }
  await swapIn(target, next, mode, text);
}

/** The exact original goes back, spacing and all, or the file goes if there was none. True when anything changed. */
async function putBack(target, original, text) {
  if (original === null) {
    if (text === null) return false;
    await refuseIfChanged(target, text);
    await rm(target, { force: true });
  } else {
    await swapIn(target, original, (await stat(target)).mode & 0o7777, text);
  }
  return true;
}

/** The settings as text, in the person's own layout: their indentation, line endings and last new line. */
function layOut(settings, text) {
  const indent = text === null ? 2 : /^([ \t]+)\S/m.exec(text)?.[1] ?? (text.trim().includes('\n') || text.trim() === '{}' ? 2 : 0);
  let next = JSON.stringify(settings, null, indent);
  if (text === null || text.endsWith('\n')) next += '\n';
  if (text?.includes('\r\n')) next = next.replaceAll('\n', '\r\n');
  return text?.startsWith('\uFEFF') ? `\uFEFF${next}` : next;
}

/** Claude Code edits this file too. If it did so just now, its change must not be lost. */
async function refuseIfChanged(target, expected) {
  if (await readIfThere(target) !== expected) throw new Error('Claude Code changed its settings at the same moment, so nothing was changed. Try again.');
}

async function swapIn(target, next, mode, expected) {
  const draft = `${target}.${process.pid}.compressly-new`;
  try {
    await writeFile(draft, next, { mode });
    await chmod(draft, mode);
    await refuseIfChanged(target, expected);
    await rename(draft, target);
  } finally {
    await rm(draft, { force: true });
  }
}

/** The real file behind a chain of links, even one that doesn't exist yet. */
async function followLinks(path) {
  for (let hops = 0; hops < 40; hops++) {
    let link;
    try {
      link = await readlink(path);
    } catch (error) {
      if (error.code === 'EINVAL' || error.code === 'ENOENT') return path; // not a link
      throw error;
    }
    path = resolve(await realpath(dirname(path)), link);
  }
  throw new Error(`${path} is a link that leads back to itself.`);
}

export async function readIfThere(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
