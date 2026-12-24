import test from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { nodePath } from '../src/hookpath.js';
import { setCompress } from '../src/compress.js';
import { setGuard } from '../src/sentry.js';

const made = [];
const temp = async () => made[made.push(await realpath(await mkdtemp(join(tmpdir(), 'compressly-compress-')))) - 1];
test.after(() => Promise.all(made.map((folder) => rm(folder, { recursive: true, force: true }))));
// Nothing here may reach the real home folder, even if the code under test has a bug.
process.env.HOME = await temp();
process.env.COMPRESSLY_HOME = await temp();

const BIN = new URL('../bin/compressly.js', import.meta.url).pathname;

/** Runs the hook the way Claude Code does: a new process, the event on stdin. */
function hook(event) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [BIN, 'hook', 'compress'], { env: process.env });
    let out = '';
    let errors = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { errors += data; });
    child.stdin.on('error', () => {});
    child.on('close', (code) => done({ out, errors, code }));
    child.stdin.end(typeof event === 'string' ? event : JSON.stringify(event));
  });
}

const LOG = [...Array.from({ length: 900 }, (_, i) => `ok ${i} - a test that passed just fine`), 'not ok 901 - the one that "failed"', 'café ✓'].join('\n');
const bash = (stdout = LOG) => ({ stdout, stderr: 'a warning\n', interrupted: false, isImage: false });

let uses = 0;
/** A conversation file, and what Claude Code would send about one Bash result in it. */
async function event(more = {}) {
  const transcript = join(await temp(), 'talk.jsonl');
  await writeFile(transcript, '{}\n');
  return { hook_event_name: 'PostToolUse', session_id: 'session-1', tool_use_id: `toolu_${++uses}`, transcript_path: transcript, tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: bash(), ...more };
}
const copyOf = (sent) => join(dirname(sent.transcript_path), sent.session_id, 'tool-results', `compressly-${sent.tool_use_id}.txt`);

test('a large log is shortened, keeps its shape, and the full copy is saved first', async () => {
  const sent = await event();
  const { out, errors, code } = await hook(sent);
  assert.deepEqual([code, errors], [0, '']);
  const answer = JSON.parse(out);
  assert.deepEqual(Object.keys(answer), ['hookSpecificOutput']);
  assert.deepEqual(Object.keys(answer.hookSpecificOutput), ['hookEventName', 'updatedToolOutput']);
  const short = answer.hookSpecificOutput.updatedToolOutput;
  assert.deepEqual(Object.keys(short), Object.keys(sent.tool_response));
  assert.deepEqual([short.interrupted, short.isImage, short.stderr], [false, false, 'a warning\n']);
  assert.ok(short.stdout.length < LOG.length / 2 && short.stdout.includes(copyOf(sent)) && !short.stdout.includes('{{'));

  assert.equal(await readFile(copyOf(sent), 'utf8'), `${LOG}\n[stderr]\na warning\n`);
  assert.equal((await stat(copyOf(sent))).mode & 0o777, 0o600);
  assert.equal((await stat(dirname(copyOf(sent)))).mode & 0o777, 0o700);
  assert.equal((await hook(sent)).out, '', 'a copy is never written over');
});

test('a list of records from an MCP server is shortened in the same list shape', async () => {
  const records = Array.from({ length: 30 }, (_, id) => ({ id, body: 'word '.repeat(600), empty: null }));
  const sent = await event({ tool_name: 'mcp__tracker__list_cards', tool_response: [{ type: 'text', text: JSON.stringify(records) }] });
  const short = JSON.parse((await hook(sent)).out).hookSpecificOutput.updatedToolOutput;
  assert.deepEqual([short.length, Object.keys(short[0]), short[0].type], [1, ['type', 'text'], 'text']);
  assert.ok(short[0].text.includes(copyOf(sent)));
  assert.equal(await readFile(copyOf(sent), 'utf8'), sent.tool_response[0].text);
});

test('anything small, odd or unsafe prints nothing and exits 0', async () => {
  const outside = await temp();
  const locked = await event();
  await chmod(dirname(locked.transcript_path), 0o500);
  const linked = await event();
  await mkdir(join(dirname(linked.transcript_path), 'session-1'));
  await symlink(outside, join(dirname(linked.transcript_path), 'session-1', 'tool-results'));
  const linkedParent = join(await temp(), 'linked-parent');
  await symlink(outside, linkedParent);
  await writeFile(join(outside, 'talk.jsonl'), '{}\n');
  await mkdir(join(outside, 'sub'));
  await writeFile(join(outside, 'sub', 'talk.jsonl'), '{}\n');

  const cases = {
    small: await event({ tool_response: bash('fine\n') }),
    'broken JSON': `{"hook_event_name":"PostToolUse",${'x'.repeat(20_000)}`,
    'not an object': 'null',
    'unknown shape': await event({ tool_response: LOG }),
    'another tool': await event({ tool_name: 'Edit' }),
    'another event': await event({ hook_event_name: 'PreToolUse' }),
    'folder that can\'t be written': locked,
    'linked results folder': linked,
    'linked parent via dot segment': await event({ transcript_path: `${linkedParent}/./talk.jsonl` }),
    'linked parent via dotdot segment': await event({ transcript_path: `${linkedParent}/sub/../talk.jsonl` }),
    'linked ancestor with real subdir': await event({ transcript_path: join(linkedParent, 'sub', 'talk.jsonl') }),
    'session with a path in it': await event({ session_id: '../../x' }),
    'tool use with a path in it': await event({ tool_use_id: '../../x' }),
    'no session': await event({ session_id: undefined }),
    'relative conversation path': await event({ transcript_path: 'talk.jsonl' }),
    'not a conversation file': await event({ transcript_path: '/etc/hostname' }),
    'missing conversation': await event({ transcript_path: join(outside, 'none.jsonl') }),
    'over 20 MB': await event({ tool_response: bash('line\n'.repeat(4_500_000)) }),
  };
  for (const [name, sent] of Object.entries(cases)) {
    assert.deepEqual(await hook(sent), { out: '', errors: '', code: 0 }, name);
  }
  assert.deepEqual((await readdir(outside)).sort(), ['sub', 'talk.jsonl']);
  assert.deepEqual(await readdir(join(outside, 'sub')), ['talk.jsonl']);
  await chmod(dirname(locked.transcript_path), 0o700);
  assert.deepEqual(await readdir(dirname(cases['session with a path in it'].transcript_path)), ['talk.jsonl']);
  assert.deepEqual(await readdir(dirname(cases['tool use with a path in it'].transcript_path)), ['talk.jsonl']);
});

test('the full-copy placeholder is only filled into shortened text fields, not unrelated ones', async () => {
  const { FULL_COPY } = await import('../src/shorten.js');
  const sent = await event({
    tool_response: { stdout: LOG, stderr: 'a warning\n', extra: FULL_COPY, interrupted: false, isImage: false },
  });
  const short = JSON.parse((await hook(sent)).out).hookSpecificOutput.updatedToolOutput;
  assert.ok(short.stdout.includes(copyOf(sent)));
  assert.equal(short.extra, FULL_COPY);
  assert.equal(short.stderr, 'a warning\n');
});

/** The first bytes of a PNG, which is all that says how big it is. */
async function png(width, height) {
  const bytes = Buffer.alloc(33);
  bytes.write('\x89PNG\r\n\x1a\n', 0, 'latin1');
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  const path = join(await temp(), 'shot.png');
  await writeFile(path, bytes);
  return path;
}

test('a large picture gets one note about what it costs, and is never replaced', async () => {
  const read = async (path, more = {}) => event({ tool_name: 'Read', tool_input: { file_path: path }, tool_response: { type: 'image', file: {} }, model: 'claude-opus-5-6[1m]', ...more });
  const big = await png(3000, 2000);
  const answer = JSON.parse((await hook(await read(big))).out).hookSpecificOutput;
  assert.deepEqual(Object.keys(answer), ['hookEventName', 'additionalContext']);
  assert.match(answer.additionalContext, /^This picture is 3000x2000, about 4,\d{3} tokens that stay in the conversation; .*1,000 px[^.]*\) is enough\.$/);

  // What Claude Code says it sent counts for more than what is in the file.
  const resized = { type: 'image', file: { dimensions: { originalWidth: 3000, originalHeight: 2000, displayWidth: 800, displayHeight: 533 } } };
  const quiet = {
    'resized before sending': await read(big, { tool_response: resized }),
    'small picture': await read(await png(800, 600)),
    'a model with a low limit': await read(big, { model: 'claude-sonnet-4-5' }),
    'a model we were not told': await read(big, { model: undefined }),
    'no picture sent this time': await read(big, { tool_response: { type: 'file_unchanged', file: {} } }),
    'not a picture': await read(BIN),
    'no such file': await read('/no/such.png'),
    'a folder': await read(tmpdir()),
  };
  for (const [name, sent] of Object.entries(quiet)) assert.deepEqual(await hook(sent), { out: '', errors: '', code: 0 }, name);
});

test('on adds our hooks beside other people\'s and the guard\'s, once, and each off takes only its own', async () => {
  const folder = await temp();
  const env = { CLAUDE_CONFIG_DIR: folder };
  const file = join(folder, 'settings.json');
  const theirs = { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'fmt' }] };
  await writeFile(file, JSON.stringify({ hooks: { PostToolUse: [theirs] } }));
  const json = async () => JSON.parse(await readFile(file, 'utf8'));

  assert.deepEqual(await setCompress('status', { env }), { on: false, file, changed: false, broken: false });
  await setGuard('on', { env });
  assert.equal((await setCompress('status', { env })).on, false, 'the guard\'s hooks are not ours');
  assert.deepEqual(await setCompress('on', { env }), { on: true, file, changed: true });
  const [first, shell, read] = (await json()).hooks.PostToolUse;
  assert.deepEqual(first, theirs);
  assert.equal(shell.matcher, 'Bash|WebFetch|mcp__.*');
  assert.deepEqual(shell.hooks, [{ type: 'command', command: nodePath(), args: [BIN, 'hook', 'compress'], timeout: 5 }]);
  assert.equal(read.matcher, 'Read');
  assert.deepEqual(read.hooks.map((one) => one.if), ['png', 'jpg', 'jpeg', 'webp', 'gif'].map((kind) => `Read(//**/*.${kind})`));

  const once = await readFile(file, 'utf8');
  assert.deepEqual(await setCompress('on', { env }), { on: true, file, changed: false });
  assert.equal(await readFile(file, 'utf8'), once);

  const moved = await json();
  moved.hooks.PostToolUse[1].hooks[0].args[0] = '/old/place/compressly.js';
  await writeFile(file, JSON.stringify(moved));
  assert.equal((await setCompress('on', { env })).changed, true);
  assert.equal((await json()).hooks.PostToolUse.length, 3);
  assert.doesNotMatch(await readFile(file, 'utf8'), /old\/place/);

  await setGuard('off', { env });
  assert.equal((await setCompress('status', { env })).on, true);
  await setGuard('on', { env });
  assert.equal((await setCompress('off', { env })).on, false);
  assert.equal((await setGuard('status', { env })).on, true);
  assert.deepEqual((await json()).hooks.PostToolUse, [theirs]);
  await assert.rejects(setCompress('maybe', { env }), /on, off or status/);
});
