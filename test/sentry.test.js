import test from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { nodePath } from '../src/hookpath.js';
import { runHook, setGuard } from '../src/sentry.js';
import { lines, makeTemp } from './helpers.js';

const temp = () => makeTemp('compressly-guard-');
// Nothing here may reach the real home folder, even if the code under test has a bug.
process.env.HOME = await temp();
process.env.COMPRESSLY_HOME = await temp();

const NOW = Date.parse('2026-12-21T12:00:00Z');
const MINUTE = 60_000;
const SECRET = 'PLANTED-PRIVATE-WORDS';

/** One logged answer from Claude, shaped like a real line in a conversation file. */
const reply = ({ ago, context = 200_000, hour = true, written = 1_000, model = 'claude-opus-5-6', ...rest }) => ({
  type: 'assistant',
  timestamp: new Date(NOW - ago * MINUTE).toISOString(),
  message: {
    model,
    content: [{ type: 'text', text: SECRET }],
    usage: {
      input_tokens: 10,
      cache_read_input_tokens: context - written - 10,
      cache_creation_input_tokens: written,
      cache_creation: { ephemeral_5m_input_tokens: hour ? 0 : written, ephemeral_1h_input_tokens: hour ? written : 0 },
    },
  },
  ...rest,
});

let sessions = 0;
/** A conversation file, and what Claude Code would send the hook about it. */
async function conversation(entries, event = {}) {
  const path = join(await temp(), 'talk.jsonl');
  await writeFile(path, `${lines(...entries)}\n`);
  return { session_id: `session-${++sessions}`, transcript_path: path, hook_event_name: 'UserPromptSubmit', prompt: SECRET, ...event };
}

async function hook(event, { entry = 'cli', now = NOW } = {}) {
  let written = '';
  const input = Readable.from([typeof event === 'string' ? event : JSON.stringify(event)]);
  await runHook({ input, output: { write: (text) => { written += text; } }, env: { CLAUDE_CODE_ENTRYPOINT: entry }, now });
  return written && JSON.parse(written);
}

const resume = { hook_event_name: 'SessionStart', source: 'resume' };

test('a cold, big conversation is held once, then let through, and held again after a new silence', async () => {
  const event = await conversation([reply({ ago: 90 })]);
  const first = await hook(event);
  assert.equal(first.decision, 'block');
  assert.match(first.reason, /200,000 tokens.*1 h 30 min.*\$1\.60 at API list prices.*Send it again.*\/clear/);
  assert.equal(await hook(event), '', 'the second try goes through, without saying it all again');
  assert.equal(await hook(event), '', 'and so does every later one');

  await writeFile(event.transcript_path, `${lines(reply({ ago: 90 }), reply({ ago: 70 }))}\n`);
  assert.equal((await hook(event)).decision, 'block');
});

test('nothing is held when nobody is there to send it again', async () => {
  const cases = {
    'claude -p': { entry: 'sdk-cli' },
    'another app': { entry: 't3-code' },
    'no way to tell': { entry: '' },
    'a background task reporting back': { event: { prompt: '<task-notification>\n<task-id>1</task-id>' } },
    'a helper': { event: { agent_id: 'helper' } },
  };
  for (const [name, { entry = 'cli', event }] of Object.entries(cases)) {
    const answer = await hook(await conversation([reply({ ago: 90 })], event), { entry });
    assert.equal(answer.decision, undefined, name);
    assert.match(answer.systemMessage, /200,000 tokens/);
  }
  const timer = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'CronCreate', input: {} }] } };
  const scheduled = await hook(await conversation([timer, reply({ ago: 90 })]));
  assert.equal(scheduled.decision, undefined, 'a conversation with timers sends prompts on its own');
});

test('resuming shows the size, the silence and the price, without holding anything', async () => {
  const answer = await hook(await conversation([reply({ ago: 3 * 24 * 60, hour: false })], resume));
  assert.deepEqual(Object.keys(answer), ['systemMessage']);
  assert.match(answer.systemMessage, /3 days.*\$1\.00 at API list prices/); // the cheaper 5-minute write

  const unknown = await hook(await conversation([reply({ ago: 90, model: 'claude-next-9' })], resume));
  assert.match(unknown.systemMessage, /200,000 tokens/);
  assert.doesNotMatch(unknown.systemMessage, /\$/, 'an unknown model is never priced');

  assert.equal(await hook(await conversation([reply({ ago: 90 })], { ...resume, source: 'startup' })), '');
});

test('it stays quiet while the cache is still warm, or the conversation is small', async () => {
  const quiet = {
    recent: [reply({ ago: 59 })],
    'recent, 5-minute cache': [reply({ ago: 4, hour: false })],
    small: [reply({ ago: 90, context: 100_000 })],
    'summarised since': [reply({ ago: 90 }), { type: 'system', subtype: 'compact_boundary' }],
    'only a helper was big': [reply({ ago: 90, context: 5_000 }), reply({ ago: 90, isSidechain: true })],
    'no answer yet': [{ type: 'user', message: { content: SECRET } }],
  };
  for (const [name, entries] of Object.entries(quiet)) assert.equal(await hook(await conversation(entries)), '', name);

  assert.ok(await hook(await conversation([reply({ ago: 6, hour: false })])), 'a 5-minute cache is cold after 6 minutes');
  // A request that only read from the cache leaves the lifetime to the last one that wrote.
  const read = [reply({ ago: 40 }), reply({ ago: 30, written: 0 })];
  assert.equal(await hook(await conversation(read)), '');
  const failed = reply({ ago: 1, model: '<synthetic>' });
  failed.message.usage = { input_tokens: 0, output_tokens: 0 };
  assert.ok(await hook(await conversation([reply({ ago: 90 }), failed])), 'an error notice is not a request');
});

test('it finds the last request even behind more than a megabyte of later lines', async () => {
  const bulky = { type: 'user', message: { content: 'x'.repeat(1_500_000) } };
  assert.ok(await hook(await conversation([reply({ ago: 90 }), bulky])));
});

test('odd input gives no output and never throws', async () => {
  const good = await conversation([reply({ ago: 90 })]);
  const odd = [
    '', 'not json', 'null', '[]', '{}',
    { ...good, hook_event_name: 'Stop' },
    { ...good, transcript_path: undefined },
    { ...good, transcript_path: join(tmpdir(), 'no-such-file.jsonl') },
    { ...good, transcript_path: tmpdir() },
    await conversation([{ broken: true }]),
  ];
  for (const event of odd) assert.equal(await hook(event), '', JSON.stringify(event));
});

test('no message text reaches the answer or anything saved', async () => {
  process.env.COMPRESSLY_HOME = await temp();
  const event = await conversation([{ type: 'user', message: { content: SECRET } }, reply({ ago: 90 })]);
  const answers = [await hook(event), await hook(event, { entry: 'sdk-cli' }), await hook({ ...event, ...resume })];
  assert.equal(answers[0].decision, 'block');
  assert.doesNotMatch(JSON.stringify(answers), new RegExp(SECRET));
  const saved = await readdir(process.env.COMPRESSLY_HOME, { recursive: true, withFileTypes: true });
  for (const item of saved.filter((entry) => entry.isFile())) {
    const text = await readFile(join(item.parentPath, item.name), 'utf8');
    assert.doesNotMatch(text + item.name, new RegExp(`${SECRET}|${event.session_id}`));
  }
});

// ---------------------------------------------------------------- settings

/** A pretend Claude Code settings folder. */
async function claude(text) {
  const folder = join(await temp(), 'claude config');
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'settings.json');
  if (text !== undefined) await writeFile(file, text);
  const env = { CLAUDE_CONFIG_DIR: folder };
  return { folder, file, env, read: () => readFile(file, 'utf8'), json: async () => JSON.parse(await readFile(file, 'utf8')) };
}

const theirs = {
  model: 'opus',
  hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }],
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: '~/mine.sh' }] }],
  },
  permissions: { allow: ['Bash(ls)'] },
};

test('on adds both hooks beside other people\'s, on again changes nothing, off puts it all back', async () => {
  const original = `${JSON.stringify(theirs, null, 4)}\n`;
  const { file, env, read, json } = await claude(original);
  assert.deepEqual(await setGuard('status', { env }), { on: false, file, changed: false, broken: false, idle: { turnedOff: false, from: null } });

  assert.deepEqual(await setGuard('on', { env }), { on: true, file, changed: true, idle: { turnedOff: false, from: 100_000 } });
  const added = await json();
  assert.deepEqual(added.hooks.UserPromptSubmit[0], theirs.hooks.UserPromptSubmit[0]);
  assert.deepEqual(added.hooks.PreToolUse, theirs.hooks.PreToolUse);
  assert.deepEqual(Object.keys(added), [...Object.keys(theirs), 'env']);
  assert.deepEqual(added.env, { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '100000' });
  assert.equal(added.hooks.SessionStart[0].matcher, 'resume');
  const [ours] = added.hooks.UserPromptSubmit[1].hooks;
  assert.equal(ours.command, nodePath());
  assert.equal(ours.args[0], new URL('../bin/compressly.js', import.meta.url).pathname);
  assert.deepEqual([ours.args[1], ours.timeout], ['hook', 5]);
  assert.match(await read(), /\n {4}"model"/, 'their indentation is kept');

  const once = await read();
  assert.deepEqual(await setGuard('on', { env }), { on: true, file, changed: false, idle: { turnedOff: false, from: 100_000 } });
  assert.equal(await read(), once);

  assert.deepEqual(await setGuard('off', { env }), { on: false, file, changed: true, idle: { turnedOff: false, from: null } });
  assert.equal(await read(), original);
  assert.equal(await readFile(`${file}.before-compressly`, 'utf8'), original);
});

test('off leaves empty boxes that were already there, and no others', async () => {
  const originals = [
    {},
    { hooks: {} },
    { hooks: { SessionStart: [] } },
    { hooks: { UserPromptSubmit: [], Stop: [] }, theme: 'dark' },
  ];
  for (const original of originals) {
    const { env, file, json, read } = await claude(JSON.stringify(original));
    await setGuard('on', { env });
    await setGuard('on', { env }); // must not forget what was there the first time
    await writeFile(file, `${await read()} `); // edited since, so the hooks are taken out one by one
    await setGuard('off', { env });
    assert.deepEqual(await json(), original);
  }
});

test('off gives back the exact file, even where rewriting it would lose something', async () => {
  const original = '{\n  "permissions": {"deny": ["Read"]}, "permissions": {"allow": ["Read", "Edit"]},\n  "id": 12345678901234567890\n}';
  const { env, read } = await claude(original);
  await setGuard('on', { env });
  await setGuard('off', { env });
  assert.equal(await read(), original);

  const none = await claude();
  await setGuard('on', none);
  await setGuard('off', none);
  await assert.rejects(stat(none.file), /ENOENT/, 'a file we made is taken away again');
});

test('off keeps what someone changed while the guard was on', async () => {
  const { env, file, json } = await claude('{"theme":"dark"}');
  await setGuard('on', { env });
  await writeFile(file, JSON.stringify({ ...await json(), theme: 'light' }));
  await setGuard('off', { env });
  assert.deepEqual(await json(), { theme: 'light' });
});

const SIZE = 'CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS';

test('a size the person chose, or shortening they turned off, is left alone', async () => {
  const chosen = await claude(JSON.stringify({ env: { [SIZE]: '150000' } }));
  assert.deepEqual((await setGuard('on', chosen)).idle, { turnedOff: false, from: 150_000 });
  await writeFile(chosen.file, `${await chosen.read()} `); // edited since, so it is undone piece by piece
  await setGuard('off', chosen);
  assert.deepEqual(await chosen.json(), { env: { [SIZE]: '150000' } });

  for (const original of [{ idleCompaction: false }, { autoCompactEnabled: false }, { env: { DISABLE_AUTO_COMPACT: '1' } }]) {
    const { env, json } = await claude(JSON.stringify(original));
    const result = await setGuard('on', { env });
    assert.deepEqual([result.on, result.idle], [true, { turnedOff: true, from: null }]);
    assert.deepEqual((await json()).env, original.env);
  }
});

test('off takes out only the size we added, even after other edits', async () => {
  const cases = [
    [{}, (settings) => settings, {}],
    [{ env: {} }, (settings) => settings, { env: {} }],
    [{ env: { MINE: '1' } }, (settings) => settings, { env: { MINE: '1' } }],
    [{}, (settings) => { settings.env[SIZE] = '300000'; return settings; }, { env: { [SIZE]: '300000' } }],
  ];
  for (const [original, edit, expected] of cases) {
    const { env, file, json } = await claude(JSON.stringify(original));
    await setGuard('on', { env });
    await writeFile(file, `${JSON.stringify(edit(await json()))} `);
    await setGuard('off', { env });
    assert.deepEqual(await json(), expected);
  }
});

test('on again adds shortening for someone who had the older guard, and off still gives back their file', async () => {
  const original = '{"theme":"dark"}';
  const { env, file, json, read } = await claude(original);
  await setGuard('on', { env });
  // The older guard: the same hooks and the same notes, without the size.
  const notesPath = join(process.env.COMPRESSLY_HOME, 'guard-settings.json');
  const older = await json();
  delete older.env;
  await writeFile(file, JSON.stringify(older));
  const notes = JSON.parse(await readFile(notesPath, 'utf8'));
  delete notes[file].shortens;
  delete notes[file].env;
  notes[file].wrote = createHash('sha256').update(await read()).digest('hex');
  await writeFile(notesPath, JSON.stringify(notes));

  assert.deepEqual(await setGuard('status', { env }), { on: true, file, changed: false, broken: false, idle: { turnedOff: false, from: null } });
  assert.equal((await setGuard('on', { env })).idle.from, 100_000);
  await setGuard('off', { env });
  assert.equal(await read(), original);
});

test('a timer set long ago in a big conversation still means nothing is held', async () => {
  const timer = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'CronCreate', input: {} }] } };
  const filler = Array.from({ length: 30 }, () => ({ type: 'user', message: { content: 'x'.repeat(50_000) } }));
  const answer = await hook(await conversation([timer, ...filler, reply({ ago: 90 })]));
  assert.equal(answer.decision, undefined);
  assert.match(answer.systemMessage, /Compressly Guard/);
});

test('a missing settings file is created, and an old path is brought up to date, not doubled', async () => {
  const { env, json, file } = await claude();
  assert.equal((await setGuard('off', { env })).changed, false);
  await assert.rejects(stat(file), /ENOENT/);
  await setGuard('on', { env });

  const moved = await json();
  moved.hooks.UserPromptSubmit[0].hooks[0].command = '/old/node';
  await writeFile(file, JSON.stringify(moved));
  assert.equal((await setGuard('on', { env })).changed, true);
  const now = await json();
  assert.equal(now.hooks.UserPromptSubmit.length, 1);
  assert.equal(now.hooks.UserPromptSubmit[0].hooks[0].command, nodePath());
});

test('a settings file that can\'t be understood is not touched at all', async () => {
  for (const original of ['{ "model": "opus", }', '', '[1, 2]', 'null', '{"hooks": []}', '{"hooks": "x"}', '{"hooks": null}', '{"hooks": {"SessionStart": "x"}}', '{"env": "x"}', '{"env": null}']) {
    const { folder, env, read } = await claude(original);
    await assert.rejects(setGuard('on', { env }), /settings\.json/, original);
    assert.equal(await read(), original);
    assert.deepEqual(await readdir(folder), ['settings.json']);
  }
});

test('a linked settings file stays a link, keeps its mode, and the first backup is never replaced', async () => {
  const { folder, file, env } = await claude();
  const real = join(await temp(), 'dotfiles.json');
  await writeFile(real, '{"model":"opus"}');
  await chmod(real, 0o640);
  await symlink(real, file);
  await writeFile(`${file}.before-compressly`, 'older backup');

  await setGuard('on', { env });
  assert.ok((await lstat(file)).isSymbolicLink());
  assert.match(await readFile(real, 'utf8'), /compressly\.js/);
  assert.equal((await stat(real)).mode & 0o777, 0o640);
  assert.equal(await readFile(`${file}.before-compressly`, 'utf8'), 'older backup');
  assert.deepEqual((await readdir(folder)).sort(), ['settings.json', 'settings.json.before-compressly']);
});

test('with several config folders, the first one is used', async () => {
  const [one, two] = [await claude('{}'), await claude('{}')];
  const env = { CLAUDE_CONFIG_DIR: `${one.folder},${two.folder}` };
  assert.equal((await setGuard('on', { env })).file, one.file);
  assert.equal(await two.read(), '{}');
});
