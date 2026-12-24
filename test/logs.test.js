import test from 'node:test';
import assert from 'node:assert';
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { logFolders, readLogs } from '../src/logs.js';
import { isSecretFile } from '../src/repo.js';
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
  assert.deepEqual(b.added, [{ tool: 'Read', tokens: 100 }, { tool: 'tracker (MCP)', tokens: 20 }]);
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

// A PNG header is all it takes to know a picture's size. `filler` follows it, as the picture itself would.
const png = (width, height, filler = 'pixels') => {
  const header = Buffer.alloc(24);
  header.write('\x89PNG\r\n\x1a\n', 0, 'latin1');
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'latin1');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return Buffer.concat([header, Buffer.from(filler)]).toString('base64');
};
const image = (data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
const typed = (seconds, content, line = {}) => ({ type: 'user', timestamp: at(seconds), uuid: `u${seconds}`, ...line, message: { content } });
const attached = (attachment) => ({ type: 'attachment', timestamp: at(0), attachment });

test('a picture is priced for the model that reads it, and a copied one is counted once', async (t) => {
  const reads = (id, seconds, model) => {
    const line = answer(id, seconds);
    line.message.model = model;
    return line;
  };
  const history = [
    reads('a', 1, 'claude-opus-5-6'),
    result(2, 't1', [{ type: 'text', text: 'x'.repeat(40) }, image(png(280, 560)), image('not a picture')]),
    typed(3, [{ type: 'text', text: 'look' }, image(png(2800, 2800))]),
  ];
  const copied = history.map((line, i) => ({ ...line, uuid: `copy${i}`, forkedFrom: { messageUuid: line.uuid } }));
  const found = await read(t, {
    'shop/one.jsonl': [...history, reads('b', 4, 'claude-opus-5-6')],
    // A fork made before the answer: both send the same things, and they are counted in one only.
    'shop/fork.jsonl': [...copied, reads('c', 5, 'claude-opus-5-6')],
    'shop/old.jsonl': [typed(6, [image(png(2800, 2800))]), reads('d', 7, 'claude-opus-4-6')],
    // Lines Claude Code wrote itself are not something a person pasted.
    'shop/meta.jsonl': [typed(8, [image(png(280, 280))], { isMeta: true }), reads('e', 9, 'claude-opus-5-6')],
  });
  const { b, c, d, e } = byId(found);
  assert.deepEqual(b.added, [
    { tool: 'unknown', tokens: 10 + 10 * 20, pictures: [[280, 560]] },
    { tool: 'Pasted picture', tokens: 4761, pictures: [[2800, 2800]] },
  ]);
  assert.deepEqual(c.added, []);
  assert.equal(d.added[0].tokens, 1521); // the older model shrinks the same picture further
  assert.deepEqual(e.added, []);
});

test('the start of a conversation is what was sent before anything the person asked, itemised where the logs say', async (t) => {
  const usage = { input_tokens: 100, cache_creation_input_tokens: 900, cache_read_input_tokens: 9000 };
  const front = [
    attached({ type: 'skill_listing', content: 's'.repeat(400), names: ['a', 'b', 'c'] }),
    attached({ type: 'instructions', files: [{ path: '/home/me/shop/CLAUDE.md', content: 'r'.repeat(80) }, { path: 'C:\\Users\\me\\AGENTS.md', content: 'r'.repeat(40) }] }),
    attached({ type: 'mcp_instructions_delta', addedNames: ['fizzy', 'bad/name'], addedBlocks: ['m'.repeat(40), 'm'.repeat(20)] }),
    attached({ type: 'deferred_tools_delta', addedNames: ['mcp__fizzy__a', 'mcp__fizzy__b', 'WebSearch'], addedLines: ['t'.repeat(12), 't'.repeat(12), 't'.repeat(8)] }),
    attached({ type: 'agent_listing_delta', addedLines: ['g'.repeat(16)] }),
    attached({ type: 'prompt_snapshot', systemPrompt: ['p'.repeat(100), 'p'.repeat(100)] }),
    // Shapes nobody has seen are passed over.
    attached({ type: 'instructions', files: 'soon' }),
    attached({ type: 'mcp_instructions_delta' }),
    attached(null),
  ];
  const found = await read(t, {
    'shop/one.jsonl': [
      ...front,
      typed(1, 'q'.repeat(4000)),
      answer('a', 2, { usage }),
      attached({ type: 'skill_listing', content: 'later'.repeat(100) }),
      typed(3, 'again'),
      answer('b', 4, { usage: { input_tokens: 50_000 } }),
      answer('inline', 5, { isSidechain: true }),
    ],
    // Carries on from a copy: the start still comes from the copied first answer.
    'shop/two.jsonl': [...front, typed(1, 'q'.repeat(4000)), answer('a', 2, { usage }), answer('c', 9)],
    'shop/shortened.jsonl': [compacted(1), answer('d', 3, { usage })],
  });
  const { a, b, c, d, inline } = byId(found);
  assert.equal(a.start, b.start);
  assert.equal(a.start.tokens, 10_000 - 1000);
  assert.deepEqual(a.start.parts.map((part) => [part.kind, part.name, part.tokens]), [
    ['skills', '', 100], ['rules', 'CLAUDE.md', 20], ['rules', 'AGENTS.md', 10], ['mcp', 'fizzy', 10], ['mcp', 'MCP', 5],
    ['tools', 'fizzy', 6], ['tools', '', 2], ['agents', '', 4], ['system', '', 50],
  ]);
  assert.equal(a.start.parts[0].count, 3); // how many skills were listed
  assert.deepEqual(c.start, a.start);
  assert.equal(inline.start.tokens, 10); // a subagent's start is its own
  assert.equal(d.start, null);
});

test('what the model wrote is split by kind once per block, and never exceeds what it reports', async (t) => {
  const block = (uuid, part, output) => answer('a', 1, { uuid, parts: [part], usage: { output_tokens: output } });
  const text = block('l1', { type: 'text', text: 'x'.repeat(400) }, 1000);
  const found = await read(t, {
    'shop/one.jsonl': [
      block('l0', { type: 'thinking', thinking: 'x'.repeat(200) }, 1),
      text,
      text,
      block('l2', call('t1', 'Bash', { command: 'x'.repeat(82) }), 1000), // {"command":"…"} is 96 characters, the name 4
      answer('b', 2, { parts: [{ type: 'text', text: 'x'.repeat(400) }, { type: 'thinking', thinking: 'x'.repeat(1200) }], usage: { output_tokens: 40 } }),
    ],
  });
  const { a, b } = byId(found);
  assert.deepEqual(a.wrote, { replies: 100, thinking: 50, calls: 25 });
  assert.deepEqual(b.wrote, { replies: 10, thinking: 30, calls: 0 });
});

test('skills are counted by name, once per call, and only inside the dates asked for', async (t) => {
  const history = [
    answer('a', 2, {
      parts: [
        call('k1', 'Skill', { skill: 'tidy', args: 'ARGS' }),
        call('k2', 'Read', { file_path: '/home/me/.claude/skills/tidy/SKILL.md' }),
        call('k3', 'Bash', { command: 'cat ~/.agents/skills/plug:in/SKILL.md ~/.agents/skills/tidy/SKILL.md' }),
        call('k4', 'Skill', { skill: 'not a name' }),
        call('k5', 'Read', { file_path: '/home/me/skills/tidy/notes.md' }),
      ],
    }),
  ];
  const { skills } = await read(t, {
    'shop/one.jsonl': history,
    'shop/two.jsonl': [...history, answer('b', 30, { parts: [call('k6', 'Skill', { skill: 'late' })] })],
  }, { until: ms(10) });
  assert.deepEqual([...skills], [['tidy', 3], ['plug:in', 1]]);
});

test('a copy of a project is listed under the project, and a scratch folder is never named', async (t) => {
  const folder = await makeLogs(t, {
    'repo/shop/.git/HEAD': 'ref',
  });
  const copy = join(folder, 'elsewhere/shop-fix');
  await mkdir(copy, { recursive: true });
  await writeFile(join(copy, '.git'), `gitdir: ${join(folder, 'repo/shop/.git/worktrees/shop-fix')}\n`);
  const places = {
    t3: '/home/me/.t3/worktrees/shop/t3-1234/web',
    windows: 'C:\\Users\\me\\.t3\\worktrees\\shop\\t3-1234',
    claude: '/home/me/work/shop/.claude/worktrees/agent-1',
    git: copy,
    scratch: '/home/me/.t3/scratch/PLEASE-FIX-MY-TAXES',
  };
  const logs = await makeLogs(t, Object.fromEntries(Object.entries(places).map(([id, cwd]) => [`${id}/one.jsonl`, [answer(id, 1, { cwd })]])));
  const found = byId(await readLogs({ folders: [logs] }));
  assert.deepEqual(['t3', 'windows', 'claude', 'git', 'scratch'].map((id) => found[id].project), ['shop', 'shop', 'shop', 'shop', 'T3 Code scratch']);
});

test('only with replay, a long result also says how short the hook would make it', async (t) => {
  const noisy = Array.from({ length: 2000 }, (_, i) => `test ${i} ok`).join('\n');
  const files = {
    'shop/one.jsonl': [
      answer('a', 1, { parts: [call('t1', 'Bash', { command: 'npm test' }), call('t2', 'Bash', { command: 'npm test' })] }),
      result(2, 't1', noisy),
      { ...typed(3, []), message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: noisy, is_error: true }] } },
      answer('b', 4),
    ],
  };
  const [plain, failed] = byId(await read(t, files)).b.added;
  assert.equal(plain.short, undefined);
  assert.equal(failed.tokens, plain.tokens);
  const [shortened, kept] = byId(await read(t, files, { replay: true })).b.added;
  assert.ok(shortened.short < shortened.tokens / 2);
  assert.equal(kept.short, undefined); // the hook never sees a failed command
});

test('nothing private comes out with the start, pictures, skills or the replay', async (t) => {
  const cwd = '/home/MARK_PARENT/.t3/scratch/MARK_SCRATCH';
  const found = await read(t, {
    'x/one.jsonl': [
      attached({ type: 'skill_listing', content: 'MARK_LISTING', names: ['MARK_LISTED'] }),
      attached({ type: 'instructions', files: [{ path: '/home/MARK_FOLDER/CLAUDE.md', content: 'MARK_RULES' }, { path: '/home/MARK_FOLDER/', content: 'MARK_RULES' }] }),
      attached({ type: 'mcp_instructions_delta', addedNames: ['fizzy'], addedBlocks: ['MARK_BLOCK'] }),
      attached({ type: 'deferred_tools_delta', addedNames: ['WebSearch'], addedLines: ['MARK_LINE'] }),
      attached({ type: 'prompt_snapshot', systemPrompt: ['MARK_SYSTEM'] }),
      typed(1, 'MARK_PROMPT'),
      answer('a', 2, {
        cwd,
        parts: [
          { type: 'thinking', thinking: 'MARK_THINKING' },
          { type: 'text', text: 'MARK_REPLY' },
          call('t1', 'Bash', { command: 'echo MARK_INPUT; cat /home/MARK_OUTSIDE/skills/ok/SKILL.md' }),
          call('t2', 'Skill', { skill: 'ok', args: 'MARK_ARGS' }),
          call('t3', 'MARK TOOL', {}),
          call('t4', 'mcp__bad/MARK_SERVER__x', {}),
        ],
      }),
      result(3, 't1', [{ type: 'text', text: 'MARK_RESULT\n'.repeat(3000) }, image(png(28, 28, 'MARK_PIXELS'))]),
      result(4, 't3', 'x'),
      result(5, 't4', 'x'),
      typed(6, [image(png(28, 28, 'MARK_PASTED'))]),
      typed(6, '<command-name>/ok</command-name>\n<command-args>MARK_COMMAND</command-args>'),
      attached({ type: 'invoked_skills', skills: [{ name: 'ok', path: '/home/MARK_FOLDER/SKILL.md', content: 'MARK_SKILL_BODY' }] }),
      compacted(6),
      typed(6, 'MARK_SUMMARY', { isCompactSummary: true }),
      answer('b', 7, { cwd }),
    ],
    // A project opened in the home folder can read into a scratch folder, whose name must stay out too.
    'y/two.jsonl': [
      answer('c', 1, { cwd: '/home/me', parts: [call('t5', 'Read', { file_path: '.t3/scratch/MARK_SCRATCH/a.js' })] }),
      result(2, 't5', 'x'),
      answer('d', 3, { cwd: '/home/me' }),
    ],
  }, { replay: true });
  const out = JSON.stringify({ ...found, skills: [...found.skills] });
  // Base64 hides the words, so the pictures' own data is looked for as well.
  for (const secret of ['MARK', png(28, 28, 'MARK_PIXELS'), Buffer.from('MARK_P').toString('base64').slice(0, 6)]) assert.ok(!out.includes(secret), secret);
  assert.deepEqual(byId(found).b.added.map((item) => item.tool), ['Bash', 'unknown', 'MCP (MCP)', 'Pasted picture']);
});

// Twenty-odd requests that each add `chars` of results and grow the context by `growth` besides the last output.
const growing = (chars, growth, { count = 21, start = 1000, between = () => [], output = 20 } = {}) => {
  const rows = [answer('g0', 0, { parts: [call('t1', 'Bash')], usage: { input_tokens: start, output_tokens: output } })];
  let context = start;
  for (let i = 1; i <= count; i++) {
    context += growth + output;
    rows.push(result(i, `t${i}`, 'x'.repeat(chars)), ...between(i), answer(`g${i}`, i, { parts: [call(`t${i + 1}`, 'Bash')], usage: { input_tokens: context, output_tokens: output } }));
  }
  return rows;
};

test('characters per token are measured from how much the conversation grew, and every text size uses it', async (t) => {
  const listing = attached({ type: 'skill_listing', content: 's'.repeat(2000) });
  const history = [listing, typed(0, 'q'.repeat(1000)), ...growing(5000, 2000, { output: 500 }), compacted(40), typed(40, 'c'.repeat(750), { isCompactSummary: true }), answer('after', 41)];
  const found = await read(t, { 'shop/one.jsonl': history });
  assert.deepEqual([found.charsPerToken, found.ratioMeasured], [2.5, true]);
  const { g1, after } = byId(found);
  assert.equal(g1.added[0].tokens, 2000);
  assert.equal(g1.start.tokens, 1000 - 400);
  assert.equal(g1.start.parts[0].tokens, 600); // 800 by length, but the parts never exceed the start
  assert.equal(after.summary, 300);

  // Nineteen are too few to trust, so the usual guess stays and says so.
  const few = await read(t, { 'shop/one.jsonl': growing(5000, 2000, { count: 19 }) });
  assert.deepEqual([few.charsPerToken, few.ratioMeasured, byId(few).g1.added[0].tokens], [4, false, 1250]);
});

test('requests where something else explains the growth are left out of the measure', async (t) => {
  const measured = async (rows) => (await read(t, { 'shop/one.jsonl': rows })).ratioMeasured;
  assert.equal(await measured(growing(4000, 2000)), true);
  assert.equal(await measured(growing(3999, 2000)), false); // too little added
  assert.equal(await measured(growing(5000, 500)), false); // ten characters a token is not text
  assert.equal(await measured(growing(5000, 2000, { between: (i) => [typed(i, 'p'.repeat(600))] })), false); // a long prompt arrived too
  assert.equal(await measured(growing(5000, 2000, { between: (i) => [compacted(i)] })), false);
  // A picture's own cost comes off the growth first.
  const picture = (i) => [result(i, `p${i}`, [image(png(280, 280))])];
  const found = await read(t, { 'shop/one.jsonl': growing(5000, 2100, { between: picture }) });
  assert.equal(found.charsPerToken, 2.5);
});

test('thinking is the count the model gives, and the rest is shared between replies and calls', async (t) => {
  const usage = (output, thinking) => ({ output_tokens: output, output_tokens_details: { thinking_tokens: thinking } });
  const parts = [{ type: 'text', text: 'x'.repeat(300) }, call('t1', 'Bash', { command: 'x'.repeat(82) })]; // calls: 100 characters
  const found = await read(t, {
    'shop/one.jsonl': [
      answer('a', 1, { parts, usage: usage(1000, 600) }),
      answer('b', 2, { usage: usage(50, 80) }),
      answer('c', 3, { parts: [{ type: 'thinking', thinking: 'short' }], usage: usage(200, 40) }),
    ],
  });
  const { a, b, c } = byId(found);
  assert.deepEqual(a.wrote, { replies: 300, thinking: 600, calls: 100 });
  assert.deepEqual(b.wrote, { replies: 0, thinking: 50, calls: 0 });
  assert.deepEqual(c.wrote, { replies: 0, thinking: 40, calls: 0 });
});

test('a skill is seen however it was used, and one use is not counted twice', async (t) => {
  const prompt = (seconds, promptId, content) => typed(seconds, content, { promptId, sessionId: 's1' });
  const made = (id, seconds, attributionSkill, parts = []) => answer(id, seconds, { parts, attributionSkill, sessionId: 's1' });
  const history = [
    prompt(1, 'p1', '<command-message>typed</command-message>\n<command-name>/typed</command-name>'),
    made('a', 2, 'typed'),
    made('b', 3, 'typed'),
    prompt(4, 'p2', 'please'),
    made('c', 5, 'tool', [call('k1', 'Skill', { skill: 'tool' })]),
    made('d', 6, 'tool'),
    prompt(7, 'p3', 'again'),
    made('e', 8, 'marked'),
    made('f', 9, 'marked'),
    attached({ type: 'invoked_skills', skills: [{ name: 'typed', content: 'BODY' }, { name: 'earlier', content: 'BODY' }] }),
    // Neither is a command: one only quotes the tags, one was written by Claude Code itself.
    prompt(11, 'p4', 'see <command-name>/quoted</command-name>'),
    typed(12, '<command-name>/meta</command-name>', { isMeta: true, promptId: 'p5' }),
  ].map((line) => ({ sessionId: 's1', timestamp: at(10), ...line }));
  const { skills } = await read(t, { 'shop/one.jsonl': history, 'shop/fork.jsonl': history.map((line) => ({ ...line, sessionId: 's2', forkedFrom: { sessionId: 's1' } })) });
  // The fork repeats the list kept after a compaction under its own session, so that one is counted again.
  assert.deepEqual(Object.fromEntries(skills), { typed: 1, tool: 1, marked: 1, earlier: 2 });
});

test('secret file detection catches .env variants, trailing slashes, and leaves plain env and examples alone', async (t) => {
  for (const secret of ['.env', '.env.local', 'dir/secret.env', 'prod.env.staging']) assert.equal(isSecretFile(secret), true, secret);
  for (const ok of ['env', 'src/env', '.env.example', 'secret.env.example', 'src/env.js']) assert.equal(isSecretFile(ok), false, ok);

  const found = await read(t, {
    'shop/one.jsonl': [
      answer('a', 1, {
        cwd: '/home/me/.T3/scratch/SECRET_PROMPT_NAME',
        parts: [
          call('t1', 'Read', { file_path: '/home/me/.T3/scratch/SECRET_PROMPT_NAME/.env\\' }),
          call('t2', 'Read', { file_path: '/home/me/.T3/scratch/SECRET_PROMPT_NAME/secret.env' }),
          call('t3', 'Read', { file_path: '/home/me/.T3/scratch/SECRET_PROMPT_NAME/env' }),
        ],
      }),
      result(2, 't1', 'x'),
      result(2, 't2', 'x'),
      result(2, 't3', 'x'),
      answer('b', 3, { cwd: '/home/me/.T3/scratch/SECRET_PROMPT_NAME' }),
    ],
    'shop/two.jsonl': [
      answer('c', 4, { cwd: '/home/me/work/bad\u001b[31m\u202ename' }),
    ],
  });
  const { b, c } = byId(found);
  assert.equal(b.project, 'T3 Code scratch');
  assert.deepEqual(b.added.map((item) => item.file), [undefined, undefined, 'env']);
  assert.ok(!JSON.stringify(found).includes('SECRET_PROMPT_NAME'));
  assert.equal(c.project, 'bad[31mname');
});
