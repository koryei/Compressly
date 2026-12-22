// A separate copy of the project where changes are tried. Your own folder is never edited.
// Every accepted change becomes one commit on its own branch, so each can be undone alone.
import { mkdir, mkdtemp, readFile, writeFile, rm, symlink, lstat, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { git, runCheck } from './shell.js';
import { home } from './config.js';
import { checkPath, checkAdded } from './guard.js';
import { countLines } from './repo.js';
import { fitLoosely } from './fit.js';
import { canRead, reads } from './syntax.js';

const MOST_FILES = 1000;
const MOST_READ = 40; // files looked at for broken code after each change
export const INSTALLED = ['node_modules', '.venv', 'venv', 'vendor', 'target'];

/** Links already installed packages in, so the check can run without downloading anything. */
async function linkInstalled(from, to, names) {
  for (const name of names) {
    const there = await lstat(join(to, name)).catch(() => null);
    const source = await lstat(join(from, name)).catch(() => null);
    if (!there && source) await symlink(join(from, name), join(to, name));
  }
}

/**
 * A throwaway copy of the project as it was at one commit, on no branch. Closing it leaves nothing behind.
 * The project's git hooks stay out of it, because a hook may change things in the person's own folder.
 */
export async function openCopy(project, commit, { installed = INSTALLED } = {}) {
  const work = resolve(home(), 'work');
  await mkdir(work, { recursive: true });
  const dir = await mkdtemp(join(work, `${project.name}-trial-`));
  const close = async () => {
    // The folder goes first, so git is never run inside a copy that something else has written to.
    await rm(dir, { recursive: true, force: true });
    await git(project.root, ['worktree', 'remove', '--force', dir]).catch(() => {}); // fails only if it was never added
  };
  try {
    await git(project.root, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-q', '--detach', dir, commit]);
    await linkInstalled(project.root, dir, installed);
  } catch (error) {
    await close();
    throw error;
  }
  return { dir, close };
}

/** Makes sure a path really lands inside a copy, even if a folder in it is a link to somewhere else. */
export async function locateIn(dir, path) {
  const full = join(dir, path);
  let folder = dirname(full);
  while (!(await lstat(folder).catch(() => null))) folder = dirname(folder);
  const base = await realpath(dir);
  const real = await realpath(folder);
  const link = await lstat(full).catch(() => null);
  if ((real !== base && !real.startsWith(base + sep)) || link?.isSymbolicLink()) throw new Error('It points outside the project.');
  return full;
}

export class Workshop {
  static async open(project, job) {
    const shop = new Workshop();
    const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, '');
    shop.project = project;
    shop.branch = `compressly/${job}-${stamp}`;
    shop.dir = join(home(), 'work', `${project.name}-${stamp}`);
    shop.files = new Map(project.files.map((file) => [file.path, file]));
    shop.made = new Set(); // files added by earlier changes in this run
    await mkdir(dirname(shop.dir), { recursive: true });
    await git(project.root, ['worktree', 'add', '-q', '-b', shop.branch, shop.dir, project.head]);
    await linkInstalled(project.root, shop.dir, INSTALLED);
    return shop;
  }

  check(command, signal, again) { return runCheck(this.dir, command, { signal, again }); }
  async head() { return (await git(this.dir, ['rev-parse', 'HEAD'])).trim(); }
  async backTo(commit) { await git(this.dir, ['reset', '-q', '--hard', commit]); }

  locate(path) { return locateIn(this.dir, path); }

  /** Works out what one file looks like after one edit. Throws a plain reason when the edit doesn't fit. */
  edited(path, now, isNew, edit) {
    if (typeof edit.create === 'string') {
      if (now !== null) throw new Error('It tries to create a file that already exists.');
      return edit.create.endsWith('\n') ? edit.create : `${edit.create}\n`;
    }
    if (now === null || (!isNew && !this.files.has(path) && !this.made.has(path))) throw new Error("It edits a file that wasn't part of what was read.");
    if (edit.delete === true) return null;
    if (typeof edit.replace !== 'string') throw new Error('One of its edits is incomplete.');
    const missing = (text) => new Error(this.files.get(path)?.text.includes(text) ? 'An earlier change already reworked this code.' : "The text it wants to change isn't in the file.");
    if (typeof edit.from === 'string' && typeof edit.to === 'string') {
      // Names only the first and last line of a block, so removing a long one doesn't mean copying all of it.
      const lines = now.split('\n');
      const same = (line, text) => line.trimEnd() === text.trimEnd();
      const starts = lines.flatMap((line, i) => (same(line, edit.from) ? [i] : []));
      if (!edit.from.trim() || !edit.to.trim()) throw new Error('One of its edits is incomplete.');
      if (starts.length > 1) throw new Error('The text it wants to change appears more than once.');
      const end = starts.length ? lines.findIndex((line, i) => i >= starts[0] && same(line, edit.to)) : -1;
      if (end < 0) throw missing(edit.from);
      lines.splice(starts[0], end - starts[0] + 1, ...(edit.replace === '' ? [] : edit.replace.replace(/\n$/, '').split('\n')));
      return lines.join('\n');
    }
    if (typeof edit.find !== 'string' || !edit.find) throw new Error('One of its edits is incomplete.');
    const places = now.split(edit.find).length - 1;
    if (places > 1) throw new Error('The text it wants to change appears more than once.');
    if (!places) {
      const fitted = fitLoosely(now, edit.find, edit.replace);
      if (fitted === null) throw missing(edit.find);
      return fitted;
    }
    return now.replace(edit.find, () => edit.replace);
  }

  async whichRead(paths) {
    const fine = await Promise.all(paths.map((path) => reads(join(this.dir, path))));
    return paths.filter((_, i) => fine[i]);
  }

  /** Writes one change and commits it. Throws a plain reason when the change isn't allowed or doesn't fit. */
  async apply(change, { mustShrink }) {
    if (!Array.isArray(change.edits) || !change.edits.length) throw new Error('It came without any edits.');
    // One edit can name many files. Those files stand alone: if one doesn't fit, it is left as it was.
    const steps = new Map();
    const shared = new Set();
    const off = new Set();
    for (const edit of change.edits) {
      const many = Array.isArray(edit?.paths);
      for (const path of many ? new Set(edit.paths) : [edit?.path]) {
        const blocked = checkPath(this.dir, path);
        if (blocked && many) { off.add(path); continue; } // a protected file in a long list is left alone, never edited
        if (blocked) throw new Error(blocked);
        steps.set(path, [...(steps.get(path) || []), edit]);
        if (many) shared.add(path);
      }
    }
    if (steps.size > MOST_FILES) throw new Error(`It touches more than ${MOST_FILES} files at once.`);
    const after = new Map();
    const before = new Map();
    let skipped = off.size;
    let fitted = 0;
    for (const [path, edits] of steps) {
      const text = await readFile(await this.locate(path), 'utf8').catch((error) => { if (error.code === 'ENOENT') return null; throw error; });
      try {
        let now = text;
        for (const edit of edits) now = this.edited(path, now, text === null, edit);
        before.set(path, text);
        after.set(path, now);
        if (shared.has(path)) fitted++;
      } catch (error) {
        if (!shared.has(path)) throw error;
        skipped++;
      }
    }
    // Every file that did fit still has to pass the check, so a short list of matches is fine. None at all is not.
    if ((shared.size || off.size) && !fitted) throw new Error("It doesn't fit any of the files it names.");
    const all = (side) => [...side.values()].map((text) => text || '').join('\n');
    const added = checkAdded(all(before), all(after));
    if (added) throw new Error(added);
    const total = (side) => [...side.values()].reduce((sum, text) => sum + countLines(text || ''), 0);
    const delta = total(after) - total(before);
    if (mustShrink && delta >= (change.kind === 'slow' ? 11 : 0)) throw new Error("It doesn't make the code smaller.");
    if ([...after].every(([path, text]) => text === before.get(path))) throw new Error("It doesn't change anything.");

    // Only files that could be read before the change are judged after it. Some projects use a dialect we can't read.
    const judged = [...after.keys()].filter((path) => canRead(path) && before.get(path) !== null && after.get(path) !== null).slice(0, MOST_READ);
    const readable = await this.whichRead(judged);
    for (const [path, text] of after) {
      if (before.get(path) === null) this.made.add(path);
      const full = join(this.dir, path);
      if (text === null) { await rm(full, { force: true }); continue; }
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, text);
    }
    await git(this.dir, ['add', '-A', '--', ...after.keys()]).catch(async (error) => {
      // A write git refuses leaves a new file behind, and the next try would call that file already there.
      for (const [path, text] of before) if (text === null) await rm(join(this.dir, path), { force: true });
      throw error;
    });
    // Broken code would fail the whole check too, but finding out here takes a moment instead of minutes.
    if ((await this.whichRead(readable)).length < readable.length) throw new Error("It leaves code that can't be read.");
    const title = change.title || 'Untitled change';
    const subject = String(change.commit || `refactor: ${title}`).replace(/\s+/g, ' ').slice(0, 72).trim();
    const fallback = `refactor: ${title[0].toLowerCase()}${title.slice(1)}`.slice(0, 72).trim();
    // Commit rules often live outside the files Savant read, so try the most common style before giving up.
    await this.commit(subject).catch((error) => { if (subject === fallback) throw error; return this.commit(fallback); });
    return { commit: await this.head(), delta, paths: [...after.keys()], skipped };
  }

  /** Commits normally, so the project's own commit rules get their say and can refuse a change. */
  async commit(subject) {
    await git(this.dir, ['commit', '-q', '-m', subject]).catch((error) => {
      const said = error.message.replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((line) => line.trim()).filter(Boolean)[0] || 'no reason given';
      throw new Error(`Your commit rules refused it: ${said}`);
    });
  }

  async undo(commit) {
    const subject = (await git(this.dir, ['log', '-1', '--format=%s', commit])).trim();
    try {
      await git(this.dir, ['revert', '--no-commit', commit]);
    } catch {
      await this.backTo('HEAD');
      throw new Error('A later change builds on this one. Undo that one first.');
    }
    try {
      await this.commit(`revert: ${subject}`.slice(0, 72).trim());
    } catch (error) {
      await this.backTo('HEAD');
      throw error;
    }
  }

  /** Lines per file right now, for the files that changed since the start. */
  async sizes() {
    const changed = (await git(this.dir, ['diff', '--name-only', '--no-renames', '-z', this.project.head, 'HEAD'])).split('\0').filter(Boolean);
    const sizes = {};
    for (const path of changed) sizes[path] = countLines(await readFile(join(this.dir, path), 'utf8').catch(() => ''));
    return sizes;
  }

  /** Removes the temporary copy. The branch stays in the project if it holds work, and is dropped if it's empty. */
  async close() {
    const empty = (await this.head().catch(() => '')) === this.project.head;
    await git(this.project.root, ['worktree', 'remove', '--force', this.dir]).catch(() => {});
    if (empty) await git(this.project.root, ['branch', '-d', this.branch]).catch(() => {});
    return !empty;
  }
}
