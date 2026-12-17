// Keeps what Savant already read useful after files change.
// Savant only reuses a project if the request starts with exactly the same text. So the project stays as it was at
// one commit, the base, and whatever changed since goes at the end. One edited line costs a few tokens, not all of them.
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from './shell.js';
import { home } from './config.js';
import { describeFile } from './repo.js';

const MOST_CHANGED = 300; // with more files than this, starting over is simpler and about as cheap
const FRESH = 60 * 60_000; // a base nobody used for an hour is replaced by the latest commit
const note = () => join(home(), 'bases.json');

/** The files as they were at a commit, worked out from the files as they are now. Returns null if that isn't possible. */
export async function filesAt(root, files, commit) {
  const raw = await git(root, ['diff', '--raw', '--no-renames', '--no-abbrev', '-z', commit]).catch(() => null);
  if (raw === null) return null;
  const parts = raw.split('\0').filter(Boolean); // ":oldmode newmode oldid newid status", then the path
  if (parts.length / 2 > MOST_CHANGED) return null;
  const then = new Map(files.map((file) => [file.path, file]));
  for (let i = 0; i < parts.length; i += 2) {
    const [mode, , id] = parts[i].slice(1).split(' ');
    const path = parts[i + 1];
    then.delete(path);
    if (!/^100/.test(mode)) continue; // it didn't exist yet, or it was a link
    const file = describeFile(path, await git(root, ['cat-file', 'blob', id]));
    if (file) then.set(path, file);
  }
  return [...then.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

async function notes() {
  try { return JSON.parse(await readFile(note(), 'utf8')); } catch { return {}; } // it's only a shortcut, so a broken one is no loss
}

/** The commit Savant was last shown for this project, if that was recent. */
export async function lastBase(root) {
  const last = (await notes())[root];
  return last && Date.now() - last.at < FRESH && /^[0-9a-f]{40,64}$/.test(last.commit) ? last.commit : '';
}

export async function rememberBase(root, commit) {
  const recent = Object.entries({ ...await notes(), [root]: { commit, at: Date.now() } }).filter(([, { at }]) => Date.now() - at < FRESH);
  await mkdir(home(), { recursive: true, mode: 0o700 });
  const draft = `${note()}.${process.pid}.new`;
  await writeFile(draft, JSON.stringify(Object.fromEntries(recent)), { mode: 0o600 });
  await rename(draft, note());
}
