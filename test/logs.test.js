import test from 'node:test';
import assert from 'node:assert';
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { logFolders, readLogs } from '../src/logs.js';
import { lines } from './helpers.js';

const at = (seconds) => new Date(Date.UTC(2026, 11, 1, 12, 0, seconds)).toISOString();
const ms = (seconds) => Date.parse(at(seconds));

/** One line of an answer. `parts` is its content, `usage` adds to or replaces the usual numbers. */
const answer = (id, seconds, { parts = [], usage = {}, ...line } = {}) => ({
  type: 'assistant', timestamp: at(seconds), cwd: '/home/someone/work/shop', ...line,
  message: { id, model: 'claude-opus-5-6', content: parts, usage: { input_tokens: 10, output_tokens: 20, ...usage } },
});
const call = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
const result = (seconds, id, content, line = {}) => ({
  type: 'user', timestamp: at(seconds), ...line, message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
});
const compacted = (seconds) => ({ type: 'system', subtype: 'compact_boundary', timestamp: at(seconds) });

async function makeLogs(t, files) {
  const folder = await mkdtemp(join(tmpdir(), 'compressly-logs-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), Array.isArray(content) ? lines(...content) : content);
  }
  return folder;
}

const read = async (t, files, options) => readLogs({ folders: [await makeLogs(t, files)], ...options });
const byId = ({ requests }) => Object.fromEntries(requests.map((request) => [request.id, request]));

test('an answer written as several lines counts once, and results between them go to the next request', async (t) => {
  const found = await read(t, {
    'shop/one.jsonl': [
      answer('a', 1, { parts: [call('t1', 'Read')], usage: { output_tokens: 5 } }),
      result(2, 't1', 'x'.repeat(400)),
      answer('a', 3, { parts: [call('t2', 'mcp__tracker__get_card')], usage: { output_tokens: 90 } }),
      result(4, 't2', [{ type: 'text', text: 'y'.repeat(80) }, { type: 'image', source: { data: 'z'.repeat(9000) } }]),
      answer('b', 5),
    ],
  });
  const { a, b } = byId(found);
  assert.equal(found.requests.length, 2);
  assert.equal(a.output, 90); // the last line wins
  assert.equal(a.at, ms(1));
  assert.deepEqual(a.added, []);
  assert.deepEqual(b.added, [{ tool: 'Read', tokens: 100 }, { tool: 'mcp', tokens: 20 }]);
  assert.equal(a.project, 'shop');
});

test('a session is listed under the folder it started in, however often it moves', async (t) => {
  const { requests } = await read(t, { 'shop/one.jsonl': [answer('a', 1), answer('b', 2, { cwd: '/home/someone/work/shop/test' })] });
  assert.deepEqual(requests.map((request) => request.project), ['shop', 'shop']);
});

test('a forked copy is not counted again, and the original keeps what it did first', async (t) => {
  const history = [
    answer('a', 2, { parts: [call('t1', 'Bash')] }),
    result(3, 't1', 'x'.repeat(40)),
    answer('b', 4, { parts: [call('t2', 'Grep')] }),
    result(5, 't2', 'x'.repeat(80)), // the fork was made here, before anything was sent back
  ];
  // Named to sort first and started a moment earlier, so only the mark shows that it is the copy.
  const copy = [
    { type: 'user', timestamp: at(1) },
    ...history.map((line) => ({ ...line, forkedFrom: { sessionId: 'original', messageUuid: 'u' } })),
    answer('c', 6),
  ];
  const found = await read(t, { 'shop/a-copy.jsonl': copy, 'shop/original.jsonl': [...history, answer('d', 90)] });
  const { a, b, c, d } = byId(found);
  assert.equal(found.requests.length, 4);
  assert.deepEqual([a.session, b.session, c.session, d.session], ['original', 'original', 'a-copy', 'original']);
  assert.deepEqual(b.added, [{ tool: 'Bash', tokens: 10 }]);
  // t2 was sent once by each branch, and is counted in one of them only.
  assert.equal([...c.added, ...d.added].length, 1);
});

test('an unmarked resumed copy belongs to the file that stopped first', async (t) => {
  const history = [answer('a', 1, { parts: [call('t1', 'Read')] }), result(2, 't1', 'x'.repeat(40))];
  const found = await read(t, {
    'shop/aaa.jsonl': [...history, answer('b', 30)],
    'shop/zzz.jsonl': history,
  });
  const { a, b } = byId(found);
  assert.equal(found.requests.length, 2);
  assert.equal(a.session, 'zzz');
  // The result had not been sent yet when the first file stopped, so the second file's request carries it.
  assert.deepEqual(b.added, [{ tool: 'Read', tokens: 10 }]);
});

test('the request after a compaction is flagged, and only that one', async (t) => {
  const synthetic = answer('s', 3);
  synthetic.message.model = '<synthetic>';
  const found = await read(t, {
    'shop/one.jsonl': [answer('a', 1), compacted(2), synthetic, { type: 'assistant', timestamp: at(3), message: { id: 'n' } }, answer('b', 4), answer('c', 5)],
  });
  assert.deepEqual(found.requests.map((r) => [r.id, r.compacted]), [['a', false], ['b', true], ['c', false]]);
});

test('subagents are marked, and their results stay out of the main conversation', async (t) => {
  const found = await read(t, {
    'shop/one.jsonl': [
      answer('main', 1, { parts: [call('t1', 'Task')] }),
      answer('inline', 2, { isSidechain: true, parts: [call('t2', 'Read')] }),
      result(3, 't2', 'x'.repeat(40), { isSidechain: true }),
      result(4, 't1', 'x'.repeat(80)),
      answer('next', 5),
    ],
    'shop/one/subagents/agent-1.jsonl': [answer('filed', 6)],
  });
  const rows = byId(found);
  assert.deepEqual(['main', 'inline', 'next', 'filed'].map((id) => rows[id].side), [false, true, false, true]);
  assert.deepEqual(rows.next.added, [{ tool: 'Task', tokens: 20 }]);
  assert.notEqual(rows.filed.session, rows.main.session);
});

test('cache writes, speed and place are read, and an old total counts as 5-minute writes', async (t) => {
  const found = await read(t, {
    'shop/one.jsonl': [
      answer('new', 1, { usage: { cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 4 }, cache_creation_input_tokens: 7, cache_read_input_tokens: 50, speed: 'fast', inference_geo: 'us' } }),
      answer('old', 2, { usage: { cache_creation_input_tokens: 7 } }),
    ],
  });
  const { new: recent, old } = byId(found);
  assert.deepEqual([recent.write5m, recent.write1h, recent.read, recent.fast, recent.geo], [3, 4, 50, true, 'us']);
  assert.deepEqual([old.write5m, old.write1h, old.read, old.fast], [7, 0, 0, false]);
});

test('only lines inside since and until make requests, and old files are not opened', async (t) => {
  const folder = await makeLogs(t, {
    'shop/one.jsonl': [answer('early', 1), answer('inside', 10), answer('late', 20)],
    'shop/old.jsonl': 'not even read',
  });
  await utimes(join(folder, 'shop/old.jsonl'), new Date(ms(1)), new Date(ms(1)));
  const found = await readLogs({ folders: [folder], since: ms(5), until: ms(15) });
  assert.deepEqual(found.requests.map((r) => r.id), ['inside']);
  assert.deepEqual([found.files, found.unreadable], [1, 0]);
});

test('broken lines are counted and skipped, and good lines with odd characters stay whole', async (t) => {
  const separators = answer('b', 3, { parts: [{ type: 'text', text: 'one\u2028two\u2029three' }] });
  const found = await read(t, {
    // A line longer than one chunk of the file, so it has to be put back together.
    'shop/one.jsonl': `${lines(answer('a', 1))}\n{"type":"assist\nnull\n\n${lines(separators, result(4, 't', 'é'.repeat(200_000)), answer('c', 5))}\r\n`,
  });
  assert.deepEqual(found.requests.map((r) => r.id), ['a', 'b', 'c']);
  assert.equal(found.unreadable, 2);
  assert.equal(found.requests[2].added[0].tokens, 50_000);
});

test('a file or folder that cannot be opened does not stop the others', { skip: process.getuid?.() === 0 || process.platform === 'win32' }, async (t) => {
  const folder = await makeLogs(t, { 'shop/locked.jsonl': [answer('a', 1)], 'shop/open.jsonl': [answer('b', 2)] });
  await chmod(join(folder, 'shop/locked.jsonl'), 0o000);
  const found = await readLogs({ folders: [join(folder, 'gone'), folder] });
  assert.deepEqual(found.requests.map((r) => r.id), ['b']);
  assert.equal(found.files, 1);
});

test('nothing anyone wrote comes out of the reader', async (t) => {
  const found = await read(t, {
    'shop/one.jsonl': `${lines(
      { type: 'user', timestamp: at(1), cwd: '/home/SECRET_PARENT/shop', message: { content: 'SECRET_PROMPT' } },
      answer('a', 2, { cwd: '/home/SECRET_PARENT/shop', parts: [{ type: 'text', text: 'SECRET_ANSWER' }, { type: 'thinking', thinking: 'SECRET_THINKING' }, call('t1', 'Bash', { command: 'SECRET_INPUT' })] }),
      result(3, 't1', 'SECRET_RESULT', { toolUseResult: { stdout: 'SECRET_EXTRA' } }),
      result(4, 't2', [{ type: 'text', text: 'SECRET_PART' }]),
      answer('b', 5),
    )}\n{"message":"SECRET_BROKEN`,
  });
  assert.equal(found.requests.length, 2);
  assert.equal(found.requests[1].added.length, 2);
  assert.equal(found.unreadable, 1);
  assert.doesNotMatch(JSON.stringify(found), /SECRET/);
});

test("Claude Code's own total is read, except from a fork, and a missing file is reported", async (t) => {
  const total = { type: 'cost-state', modelUsage: { 'claude-opus-5-6': { costUSD: 2 } } };
  const { records } = await read(t, { 'shop/one.jsonl': [answer('a', 1), { ...total, modelUsage: { 'claude-opus-5-6': { costUSD: 1 } } }, answer('b', 5), total], 'shop/two.jsonl': [answer('c', 1, { forkedFrom: {} }), total] });
  assert.deepEqual(records, [{ conversation: 'one', from: ms(1), at: ms(5), models: { 'claude-opus-5-6': 2 } }]);
});

test('a new file that carries on from copied answers remembers the last of them', async (t) => {
  const { requests } = await read(t, { 'shop/one.jsonl': [answer('a', 1), answer('b', 2)], 'shop/two.jsonl': [answer('a', 1), answer('b', 2), answer('c', 9)] });
  assert.equal(requests.find((request) => request.id === 'c').previous.id, 'b');
  assert.equal(requests.find((request) => request.id === 'a').previous, undefined);
});

test('text in place of a model name is not passed on', async (t) => {
  const odd = answer('a', 1);
  odd.message.model = 'my key is hunter2 /home/someone/private';
  const { requests } = await read(t, { 'shop/one.jsonl': [odd] });
  assert.equal(requests[0].model, 'unknown model');
  for (const [model, shown] of [['maker/model-7b:free', 'maker/model-7b:free'], ['/Users/someone/models/x', 'unknown model']]) {
    const line = answer('a', 1);
    line.message.model = model;
    assert.equal((await read(t, { 'shop/one.jsonl': [line] })).requests[0].model, shown);
  }
});

test('log folders come from CLAUDE_CONFIG_DIR, otherwise the usual places, and only if they exist', async (t) => {
  const home = await makeLogs(t, {
    '.claude/projects/x/a.jsonl': '', '.config/claude/projects/x/a.jsonl': '', 'work/projects/x/a.jsonl': '', 'other/projects/x/a.jsonl': '',
  });
  assert.deepEqual(logFolders({ HOME: home }), [join(home, '.claude/projects'), join(home, '.config/claude/projects')]);
  const chosen = `${join(home, 'work')}, ${join(home, 'missing')},${join(home, 'other')},`;
  assert.deepEqual(logFolders({ HOME: home, CLAUDE_CONFIG_DIR: chosen }), [join(home, 'work/projects'), join(home, 'other/projects')]);
  assert.deepEqual(logFolders({ HOME: home, CLAUDE_CONFIG_DIR: join(home, 'missing') }), []);
});

test('Read and single-file shell reads keep project-relative paths only, dropping writes, multi-file reads and secrets', async (t) => {
  const found = await read(t, {
    'shop/one.jsonl': [
      answer('a', 1, {
        cwd: '/home/SECRET_PARENT/shop',
        parts: [
          call('r1', 'Read', { file_path: '/home/SECRET_PARENT/shop/src/app.js' }),
          call('r2', 'Read', { file_path: '/home/SECRET_PARENT/other/secret.js' }),
          call('r3', 'Read', { file_path: '/home/SECRET_PARENT/shop/.env' }),
          call('b1', 'Bash', { command: "cd src && sed -n '1,10p;20,30p' util.js | head -n 5" }),
          call('b2', 'Bash', { command: 'nl -ba src/app.js 2>/dev/null' }),
          call('b3', 'Bash', { command: 'cat src/a.js src/b.js' }),
          call('b4', 'Bash', { command: 'cat > src/app.js' }),
          call('b5', 'Bash', { command: "sed -i 's/a/b/' src/app.js" }),
          call('b6', 'Bash', { command: 'grep foo src/app.js | head -n 5' }),
          call('b7', 'Bash', { command: 'tail +10 src/tail.js' }),
        ],
      }),
      result(2, 'r1', 'x'.repeat(400)),
      result(3, 'r2', 'x'.repeat(400)),
      result(4, 'r3', 'x'.repeat(400)),
      result(5, 'b1', 'x'.repeat(800)),
      result(6, 'b2', 'x'.repeat(200)),
      result(7, 'b3', 'x'.repeat(400)),
      result(8, 'b4', 'x'.repeat(400)),
      result(9, 'b5', 'x'.repeat(400)),
      result(10, 'b6', 'x'.repeat(400)),
      result(11, 'b7', 'x'.repeat(120)),
      answer('b', 12, { cwd: '/home/SECRET_PARENT/shop' }),
    ],
  });
  const added = byId(found).b.added;
  assert.deepEqual(added.filter((item) => item.file).map((item) => [item.tool, item.file, item.tokens]), [
    ['Read', 'src/app.js', 100],
    ['Bash', 'src/util.js', 200],
    ['Bash', 'src/app.js', 50],
    ['Bash', 'src/tail.js', 30],
  ]);
  assert.doesNotMatch(JSON.stringify(found), /SECRET_PARENT|\.env/);
});

test('Windows paths normalize to POSIX relative paths, and projectRoot filters to one project', async (t) => {
  const folder = await makeLogs(t, {
    'win/one.jsonl': [
      answer('w1', 1, { cwd: 'C:\\work\\shop', parts: [call('t1', 'Read', { file_path: 'C:\\work\\shop\\src\\main.ts' })] }),
      result(2, 't1', 'x'.repeat(40)),
      answer('w2', 3, { cwd: 'C:\\work\\shop' }),
    ],
    'a/sub.jsonl': [
      answer('s1', 1, { cwd: '/work/alpha/packages/web', parts: [call('t2', 'Read', { file_path: 'index.js' })] }),
      result(2, 't2', 'x'.repeat(80)),
      answer('s2', 3, { cwd: '/work/alpha/packages/web' }),
    ],
    'b/other.jsonl': [
      answer('o1', 1, { cwd: '/work/beta', parts: [call('t3', 'Read', { file_path: 'other.js' })] }),
      result(2, 't3', 'x'.repeat(80)),
      answer('o2', 3, { cwd: '/work/beta' }),
    ],
  });
  const all = await readLogs({ folders: [folder] });
  assert.equal(byId(all).w2.added[0].file, 'src/main.ts');
  const alpha = await readLogs({ folders: [folder], projectRoot: '/work/alpha' });
  assert.deepEqual(alpha.requests.map((r) => r.id), ['s1', 's2']);
  assert.equal(alpha.requests[1].added[0].file, 'packages/web/index.js');
  assert.equal(alpha.missingFiles, 0);
});
