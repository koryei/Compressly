// A separate copy of the project where changes are tried. Your own folder is never edited.
// Every accepted change becomes one commit on its own branch, so each can be undone alone.
import { mkdir, readFile, writeFile, rm, symlink, lstat, realpath } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { git, runCheck } from './shell.js';
import { home } from './config.js';
import { checkPath, checkAdded } from './guard.js';
import { countLines } from './repo.js';

const INSTALLED = ['node_modules', '.venv', 'venv', 'vendor', 'target'];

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
    for (const name of INSTALLED) {
      // Already installed packages are linked in, so the check can run without downloading anything.
      const there = await lstat(join(shop.dir, name)).catch(() => null);
      const source = await lstat(join(project.root, name)).catch(() => null);
      if (!there && source) await symlink(join(project.root, name), join(shop.dir, name));
    }
    return shop;
  }

  check(command, signal) { return runCheck(this.dir, command, { signal }); }
  async head() { return (await git(this.dir, ['rev-parse', 'HEAD'])).trim(); }
  async backTo(commit) { await git(this.dir, ['reset', '-q', '--hard', commit]); }

  /** Makes sure a path really lands inside the copy, even if a folder in it is a link to somewhere else. */
  async locate(path) {
    const full = join(this.dir, path);
    let folder = dirname(full);
    while (!(await lstat(folder).catch(() => null))) folder = dirname(folder);
    const base = await realpath(this.dir);
    const real = await realpath(folder);
    const link = await lstat(full).catch(() => null);
    if ((real !== base && !real.startsWith(base + sep)) || link?.isSymbolicLink()) throw new Error('It points outside the project.');
    return full;
  }

  /** Writes one change and commits it. Throws a plain reason when the change isn't allowed or doesn't fit. */
  async apply(change, { mustShrink }) {
    if (!Array.isArray(change.edits) || !change.edits.length) throw new Error('It came without any edits.');
    const after = new Map();
    const before = new Map();
    for (const edit of change.edits) {
      const blocked = checkPath(this.dir, edit?.path);
      if (blocked) throw new Error(blocked);
      const full = await this.locate(edit.path);
      if (!before.has(edit.path)) {
        const text = await readFile(full, 'utf8').catch(() => null);
        before.set(edit.path, text);
        after.set(edit.path, text);
      }
      const now = after.get(edit.path);
      if (typeof edit.create === 'string') {
        if (now !== null) throw new Error('It tries to create a file that already exists.');
        after.set(edit.path, edit.create.endsWith('\n') ? edit.create : `${edit.create}\n`);
      } else if (now === null || (before.get(edit.path) !== null && !this.files.has(edit.path) && !this.made.has(edit.path))) {
        throw new Error("It edits a file that wasn't part of what was read.");
      } else if (edit.delete === true) {
        after.set(edit.path, null);
      } else {
        if (typeof edit.find !== 'string' || typeof edit.replace !== 'string' || !edit.find) throw new Error('One of its edits is incomplete.');
        const places = now.split(edit.find).length - 1;
        if (places !== 1) {
          if (places) throw new Error('The text it wants to change appears more than once.');
          const overlaps = this.files.get(edit.path)?.text.includes(edit.find);
          throw new Error(overlaps ? 'An earlier change already reworked this code.' : "The text it wants to change isn't in the file.");
        }
        after.set(edit.path, now.replace(edit.find, () => edit.replace));
      }
    }
    const all = (side) => [...side.values()].map((text) => text || '').join('\n');
    const added = checkAdded(all(before), all(after));
    if (added) throw new Error(added);
    const total = (side) => [...side.values()].reduce((sum, text) => sum + countLines(text || ''), 0);
    const delta = total(after) - total(before);
    if (mustShrink && delta >= (change.kind === 'slow' ? 12 : 0)) throw new Error("It doesn't make the code smaller.");
    if ([...after].every(([path, text]) => text === before.get(path))) throw new Error("It doesn't change anything.");

    for (const [path, text] of after) {
      if (before.get(path) === null) this.made.add(path);
      const full = join(this.dir, path);
      if (text === null) { await rm(full, { force: true }); continue; }
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, text);
    }
    await git(this.dir, ['add', '-A', '--', ...after.keys()]);
    const subject = String(change.commit || `refactor: ${change.title}`).replace(/\s+/g, ' ').slice(0, 72).trim();
    const fallback = `refactor: ${change.title[0].toLowerCase()}${change.title.slice(1)}`.slice(0, 72).trim();
    // Commit rules often live outside the files Savant read, so try the most common style before giving up.
    await this.commit(subject).catch((error) => { if (subject === fallback) throw error; return this.commit(fallback); });
    return { commit: await this.head(), delta, paths: [...after.keys()] };
  }

  /** Commits normally, so the project's own commit rules get their say and can refuse a change. */
  async commit(subject) {
    await git(this.dir, ['commit', '-q', '-m', subject]).catch((error) => {
      const said = error.message.replace(/\x1b\[[0-9;]*m/g, '').split('\n').map((line) => line.trim()).filter(Boolean)[0] || 'no reason given';
      throw new Error(`Your commit rules refused it: ${said}`);
    });
  }

  async diff(commit) { return git(this.dir, ['show', '--format=', '--no-color', '--no-ext-diff', '-U3', commit]); }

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
