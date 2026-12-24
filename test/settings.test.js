import test from 'node:test';
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { nodePath } from '../src/hookpath.js';
import { setCompress } from '../src/compress.js';
import { setGuard } from '../src/sentry.js';
import { changeSettings, readSettings } from '../src/settings.js';

const made = [];
const temp = async () => made[made.push(await mkdtemp(join(tmpdir(), 'compressly-settings-'))) - 1];
test.after(() => Promise.all(made.map((folder) => rm(folder, { recursive: true, force: true }))));
// Nothing here may reach the real home folder, even if the code under test has a bug.
process.env.HOME = await temp();
process.env.COMPRESSLY_HOME = await temp();

/** A stand-in for the diet: it hides two skills and remembers which ones it hid. */
const diet = (mode, env) => changeSettings({
  env,
  owner: 'diet',
  change(settings, note) {
    if (mode === 'on') {
      settings.skillOverrides = { ...settings.skillOverrides, alpha: 'name-only', beta: 'name-only' };
      note.hidden = ['alpha', 'beta'];
    } else {
      for (const name of note.hidden ?? []) delete settings.skillOverrides?.[name];
      delete note.hidden;
    }
  },
});
const FEATURES = { guard: (mode, env) => setGuard(mode, { env }), compress: (mode, env) => setCompress(mode, { env }), diet };
const ORDERS = ['guard compress diet', 'guard diet compress', 'compress guard diet', 'compress diet guard', 'diet guard compress', 'diet compress guard'].map((order) => order.split(' '));

/** A pretend Claude Code settings folder, optionally with the file behind a link. */
async function claude(text, { linked = false } = {}) {
  const folder = join(await temp(), 'claude');
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'settings.json');
  const real = linked ? join(await temp(), 'dotfiles.json') : file;
  if (text !== undefined) await writeFile(real, text);
  if (linked) await symlink(real, file);
  const read = () => readFile(file, 'utf8').catch(() => undefined);
  return { file, real, env: { CLAUDE_CONFIG_DIR: folder }, read, json: async () => JSON.parse((await read()).replace(/^\uFEFF/, '')) };
}

const ODD = {
  'tabs and inline arrays': '{\n\t"permissions": {"allow": ["Read", "Edit"], "deny": []},\n\t"hooks": {"PostToolUse": [{"matcher": "Edit|Write", "hooks": [{"type": "command", "command": "~/mine.sh"}]}]}\n}\n',
  'no final new line': '{ "model": "opus", "env": {} }',
  'windows lines and a mark at the start': '\uFEFF{\r\n    "hooks": {"SessionStart": []},\r\n    "skillOverrides": {"mine": "off"}\r\n}\r\n',
  'behind a link': '{"theme":"dark",  "n": 12345678901234567890}',
  'empty object': '{}\n',
  'no file': undefined,
};

test('three features switched on and off in any order give back the exact file', async () => {
  for (const [name, original] of Object.entries(ODD)) {
    const linked = name === 'behind a link';
    for (const onOrder of ORDERS) {
      for (const offOrder of ORDERS) {
        const place = await claude(original, { linked });
        for (const feature of onOrder) await FEATURES[feature]('on', place.env);
        const all = await place.json();
        assert.ok(all.skillOverrides.alpha && all.env.CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS && all.hooks.PostToolUse, name);
        for (const feature of offOrder) await FEATURES[feature]('off', place.env);
        assert.equal(await place.read(), original, `${name}: on ${onOrder}, off ${offOrder}`);
        if (linked) assert.ok((await lstat(place.file)).isSymbolicLink());
      }
    }
  }
});

test('switching one off and on again in the middle still ends with the exact file', async () => {
  const original = ODD['tabs and inline arrays'];
  const { env, read } = await claude(original);
  for (const [feature, mode] of [['guard', 'on'], ['compress', 'on'], ['guard', 'off'], ['diet', 'on'], ['guard', 'on'], ['compress', 'off'], ['diet', 'off'], ['guard', 'off']]) {
    await FEATURES[feature](mode, env);
  }
  assert.equal(await read(), original);
});

test('what the person changed in between survives, in their own layout', async () => {
  const original = '{\n\t"theme": "dark"\n}\n';
  const { env, file, read, json } = await claude(original);
  await setGuard('on', { env });
  await setCompress('on', { env });
  const theirs = await json();
  theirs.theme = 'light';
  theirs.hooks.PostToolUse.push({ matcher: 'Edit', hooks: [{ type: 'command', command: 'fmt' }] });
  theirs.env.MINE = '1';
  await writeFile(file, `${JSON.stringify(theirs, null, '\t')}\n`);
  await setGuard('off', { env });
  await setCompress('off', { env });
  assert.deepEqual(await json(), { theme: 'light', hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'fmt' }] }] }, env: { MINE: '1' } });
  assert.match(await read(), /^\{\n\t"theme"/);
  assert.equal(await readFile(`${file}.before-compressly`, 'utf8'), original, 'the copy is from before the first change');
});

/** The notes and settings the released guard left behind: no "owners" box, and a hash of what it wrote. */
async function releasedGuard(original) {
  const place = await claude(original);
  const bin = new URL('../bin/compressly.js', import.meta.url).pathname;
  const hooks = [{ type: 'command', command: nodePath(), args: [bin, 'hook'], timeout: 5 }];
  const written = `${JSON.stringify({ ...JSON.parse(original ?? '{}'), hooks: { SessionStart: [{ matcher: 'resume', hooks }], UserPromptSubmit: [{ hooks }] }, env: { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '100000' } }, null, 2)}\n`;
  await writeFile(place.file, written);
  const home = process.env.COMPRESSLY_HOME;
  const hash = (text) => createHash('sha256').update(text).digest('hex');
  if (original !== undefined) await writeFile(join(home, `guard-original-${hash(place.file).slice(0, 16)}`), original, { mode: 0o600 });
  await writeFile(join(home, 'guard-settings.json'), JSON.stringify({ [place.file]: { hooks: false, events: [], shortens: true, env: false, original: original !== undefined, wrote: hash(written) } }), { mode: 0o600 });
  return place;
}

test('someone who has the released guard on can switch it off, or add to it, and still get their file back', async () => {
  for (const original of ['{"theme": "dark"}', undefined]) {
    const plain = await releasedGuard(original);
    await setGuard('off', { env: plain.env });
    assert.equal(await plain.read(), original);

    for (const order of [['guard', 'compress'], ['compress', 'guard']]) {
      const more = await releasedGuard(original);
      await setCompress('on', { env: more.env });
      for (const feature of order) await FEATURES[feature]('off', more.env);
      assert.equal(await more.read(), original, `off in the order ${order}`);
    }
  }
});

test('the notes are private, and empty once everything is off', async () => {
  process.env.COMPRESSLY_HOME = join(await temp(), 'home');
  const { env } = await claude('{"a": 1}');
  await setCompress('on', { env });
  const notes = join(process.env.COMPRESSLY_HOME, 'guard-settings.json');
  assert.equal((await stat(notes)).mode & 0o777, 0o600);
  assert.equal((await stat(process.env.COMPRESSLY_HOME)).mode & 0o777, 0o700);
  await setCompress('off', { env });
  assert.deepEqual(JSON.parse(await readFile(notes, 'utf8')), {});
});

test('a change that fails leaves the file and the notes as they were', async () => {
  const { env, read } = await claude('{"a": 1}');
  await setGuard('on', { env });
  const before = await read();
  await assert.rejects(changeSettings({ env, owner: 'diet', change(settings) { settings.a = 2; throw new Error('no'); } }), /no/);
  assert.equal(await read(), before);
  assert.equal((await readSettings(env)).settings.a, 1);
  await setGuard('off', { env });
  assert.equal(await read(), '{"a": 1}');
});

test('commands run at the same moment take turns, so no note is lost', async () => {
  const original = '{"theme": "dark"}';
  const { env, read, json } = await claude(original);
  const run = promisify(execFile);
  const src = new URL('../src/', import.meta.url).href;
  const scripts = [
    `import { setGuard } from '${src}sentry.js'; await setGuard(process.argv[1]);`,
    `import { setCompress } from '${src}compress.js'; await setCompress(process.argv[1]);`,
    `import { changeSettings } from '${src}settings.js';
     await changeSettings({ owner: 'diet', change: async (settings, note) => {
       await new Promise((done) => setTimeout(done, 150));
       if (process.argv[1] === 'on') { settings.skillOverrides = { alpha: 'off' }; note.hidden = true; }
       else { delete settings.skillOverrides.alpha; delete note.hidden; }
     } });`,
  ];
  const all = (mode) => Promise.all(scripts.map((script) => run(process.execPath, ['--input-type=module', '-e', script, mode], { env: { ...process.env, ...env } })));
  await all('on');
  const settings = await json();
  assert.deepEqual([settings.hooks.UserPromptSubmit.length, settings.hooks.PostToolUse.length, settings.skillOverrides.alpha], [1, 2, 'off']);
  await all('off');
  assert.equal(await read(), original);
});

test('a lock left behind by a killed command is cleared', async () => {
  const { env } = await claude('{}');
  const gone = await promisify(execFile)(process.execPath, ['-p', 'process.pid']);
  const lock = join(process.env.COMPRESSLY_HOME, 'settings.lock');
  await writeFile(lock, gone.stdout.trim());
  assert.equal((await setGuard('on', { env })).on, true);
  await assert.rejects(stat(lock), /ENOENT/);
  await rm(env.CLAUDE_CONFIG_DIR, { recursive: true });
});

/** A lock as some earlier command left it, `seconds` ago. */
async function leftLock(text, seconds) {
  process.env.COMPRESSLY_HOME = await temp();
  const lock = join(process.env.COMPRESSLY_HOME, 'settings.lock');
  await writeFile(lock, text);
  const then = new Date(Date.now() - seconds * 1000);
  await utimes(lock, then, then);
  return lock;
}

test('an empty lock, an old one, or one holding a number that isn\'t ours does not block for good', async () => {
  const cases = {
    'empty, a few seconds old': ['', 4],
    'empty, just made': ['', 0],
    'older than a minute, held by a running process': [`${process.pid} x`, 120],
    'dated in the future': [`${process.pid} x`, -3600],
    'nonsense, older than a minute': ['nonsense', 90],
  };
  if (process.getuid?.() !== 0) cases['another user\'s process'] = ['1 x', 0];
  for (const [name, [text, seconds]] of Object.entries(cases)) {
    const lock = await leftLock(text, seconds);
    const { env } = await claude('{}');
    assert.equal((await setGuard('on', { env })).on, true, name);
    await assert.rejects(stat(lock), /ENOENT/, name);
  }
});

test('a lock held by a running command is waited for, then reported, never taken', async () => {
  const lock = await leftLock(`${process.pid} someone-else`, 0);
  const { env, read } = await claude('{}');
  await assert.rejects(setGuard('on', { env }), /Another Compressly command.*settings\.lock/s);
  assert.deepEqual([await read(), await readFile(lock, 'utf8')], ['{}', `${process.pid} someone-else`]);
});

test('the lock is never empty, and leaves nothing behind', async () => {
  process.env.COMPRESSLY_HOME = await temp();
  const { env } = await claude('{}');
  let held;
  await changeSettings({ env, owner: 'diet', async change() { held = await readFile(join(process.env.COMPRESSLY_HOME, 'settings.lock'), 'utf8'); } });
  assert.match(held, new RegExp(`^${process.pid} [\\w-]{36}$`));
  assert.deepEqual(await readdir(process.env.COMPRESSLY_HOME), []);
});

test('when the lock can\'t be written, as on a full disk, no lock is left to block the next command', { skip: process.platform === 'win32' }, async () => {
  process.env.COMPRESSLY_HOME = await temp();
  const { env, read } = await claude('{}');
  const sentry = new URL('../src/sentry.js', import.meta.url).href;
  const script = `process.on('SIGXFSZ', () => {}); const { setGuard } = await import('${sentry}'); await setGuard('on').catch((error) => console.log(error.code));`;
  // `ulimit -f 0` lets files be created but not written to, which is what a full disk does.
  const { stdout } = await promisify(execFile)('bash', ['-c', 'ulimit -f 0; exec "$0" --input-type=module -e "$1"', process.execPath, script], { env: { ...process.env, ...env } });
  assert.equal(stdout.trim(), 'EFBIG');
  assert.deepEqual([await read(), await readdir(process.env.COMPRESSLY_HOME)], ['{}', []]);
  assert.equal((await setGuard('on', { env })).on, true);
});

test('explicit env.HOME isolates notes and locks from process.env.COMPRESSLY_HOME', async () => {
  const globalHome = await temp();
  process.env.COMPRESSLY_HOME = globalHome;
  const isolatedHome = await temp();
  const folder = join(isolatedHome, '.claude');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'settings.json'), '{"a":1}\n');
  await setCompress('on', { env: { HOME: isolatedHome } });
  assert.deepEqual(await readdir(globalHome), [], 'global COMPRESSLY_HOME was not touched');
  assert.ok((await readdir(join(isolatedHome, '.compressly'))).includes('guard-settings.json'));
});

test('a corrupt lock or dead-PID .clearing lock recovers immediately without waiting 5s', async () => {
  const homeDir = await temp();
  const { env } = await claude('{}');
  const runEnv = { ...env, COMPRESSLY_HOME: homeDir };
  const lock = join(homeDir, 'settings.lock');
  await writeFile(lock, '0 bad-pid');
  await writeFile(`${lock}.clearing`, '999999999 dead');
  const started = Date.now();
  assert.equal((await setGuard('on', { env: runEnv })).on, true);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started}ms`);
});

test('a concurrent edit aborts before writing .before-compressly, and a read-only link dir falls back beside target', { skip: process.platform === 'win32' }, async () => {
  const { env, file, read } = await claude('{"a": 1}\n');
  await assert.rejects(changeSettings({
    env,
    owner: 'diet',
    async change(settings) {
      await writeFile(file, '{"a": 99}\n');
      settings.b = 2;
    },
  }), /Claude Code changed its settings/);
  assert.equal(await read(), '{"a": 99}\n');
  await assert.rejects(stat(`${file}.before-compressly`), /ENOENT/);

  if (process.getuid?.() !== 0) {
    const roDir = join(await temp(), 'ro-claude');
    const realDir = await temp();
    await mkdir(roDir, { recursive: true });
    const target = join(realDir, 'real-settings.json');
    const linkPath = join(roDir, 'settings.json');
    await writeFile(target, '{"a": 1}\n');
    await symlink(target, linkPath);
    await chmod(roDir, 0o555);
    try {
      await setCompress('on', { env: { CLAUDE_CONFIG_DIR: roDir, COMPRESSLY_HOME: await temp() } });
      assert.equal(await readFile(`${target}.before-compressly`, 'utf8'), '{"a": 1}\n');
    } finally {
      await chmod(roDir, 0o755);
    }
  }
});
