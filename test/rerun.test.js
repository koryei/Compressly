// The rerun, with stand-ins for the closed box and for Claude Code. Nothing here asks a model or uses a plan.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { makeProject, makeTemp, lines } from './helpers.js';
import { filesChanged, openRelay, putFiles } from '../src/box.js';
import { boxed, rerunLaunch, whyNotShown } from '../src/guard.js';
import { changesSince, prepare, runClaude } from '../src/trial.js';
import { EFFORT_SETTINGS, SWITCH_SETTINGS, aboutOf, chanceOfSplit, findTasks, isProved, loadRuns, loadTasks, readyTasks, rerunResult, runOnce, runTasks, stillToDo } from '../src/rerun.js';
import { runCli } from '../src/cli.js';

const ADD = 'export const add = (a, b) => a + b;\n';
const RIGHT = `${ADD}export const twice = (n) => n * 2;\n`;
const WRONG = `${ADD}export const twice = (n) => n + 3;\n`;
const CHECK = "import test from 'node:test';\nimport assert from 'node:assert';\nimport { twice } from '../src/sums.js';\ntest('twice', () => assert.equal(twice(4), 8));\n";

/** A project with one commit that Claude Code made in a conversation, and one that a person made alone. */
async function past() {
  const { root, git } = await makeProject({ 'package.json': '{"type":"module","scripts":{"test":"node --test"}}\n', '.env': 'KEY=1\n', 'src/sums.js': ADD, 'test/add.test.js': "import test from 'node:test';\ntest('add', () => {});\n" });
  const commit = async (message, files) => {
    for (const [path, text] of Object.entries(files)) { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), text); }
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  await commit('feat: add twice\n\nDoubles a number. The key is sk-abcdefghijklmnopqrstuvwxyz123456.\n\nCo-Authored-By: Someone <a@example.com>', { 'src/sums.js': RIGHT, 'test/twice.test.js': CHECK });
  await commit('feat: typed by hand', { 'src/more.js': ADD, 'test/more.test.js': CHECK });
  const HOME = await makeTemp('compressly-person-');
  await mkdir(join(HOME, '.claude/projects/x'), { recursive: true });
  const call = { type: 'assistant', timestamp: new Date(Date.now() - 1000).toISOString(), cwd: root, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git commit -m "feat: add twice"' } }] } };
  await writeFile(join(HOME, '.claude/projects/x/a.jsonl'), lines(call));
  return { root, git, env: { HOME, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'a-real-token' } };
}

/** Runs commands in the copy itself instead of in a box. Claude Code is replaced by `act`. */
function standIn(act) {
  const calls = [];
  const { NODE_TEST_CONTEXT, ...env } = process.env; // a box starts without it, and with it a nested test run always passes
  return {
    calls, node: process.execPath, claude: '/bin/true', bwrap: '/bin/true', scope: false,
    async launch(args, options) {
      const at = args.indexOf('/opt/rerun/claude');
      if (at < 0) return runClaude(args.slice(args.indexOf('/work', args.indexOf('--chdir')) + 2), { ...options, env, command: args[args.indexOf('--chdir') + 2] });
      const effort = args[args.indexOf('--effort') + 1];
      calls.push({ effort, args, input: options.input, files: await readdir(options.box.copy) });
      const answer = await act({ effort, copy: options.box.copy, home: options.box.home, write: (path, text) => writeFile(join(options.box.copy, path), text), n: calls.length });
      return { code: 0, stderr: '', stdout: JSON.stringify({ type: 'result', subtype: 'success', num_turns: 3, modelUsage: { 'claude-opus-5-6': { inputTokens: 5, outputTokens: 100, cacheReadInputTokens: 1000, cacheCreationInputTokens: 50, costUSD: 0.2 } }, ...answer }) };
    },
  };
}
const free = async () => 1;

// Each of these has its own project and home folder, so they can run side by side.
describe('a whole rerun', { concurrency: true }, () => {
  test('only commits made in a conversation become tasks, without keys, and only when their check proves something', async () => {
    const { env, root, git } = await past();
    const found = await findTasks({ env, tools: standIn() });
    assert.equal(found.added.length, 1);
    const [task] = await loadTasks(env);
    assert.ok(isProved(task));
    assert.match(task.request, /^feat: add twice\n\nDoubles a number/);
    assert.doesNotMatch(task.request, /sk-abc|Co-Authored/);
    assert.deepEqual(task.files, ['test/twice.test.js']);
    for (const path of [found.folder, task.folder]) assert.equal((await stat(path)).mode & 0o077, 0, 'others could read it');
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('worktree', 'list').trim().split('\n').length, 1);

    // With the switch on, Compressly's own program is in the box. It would hold the answer to a task from its own past.
    assert.equal((await readyTasks(env, SWITCH_SETTINGS)).length, 1);
    await mkdir(join(root, 'bin'));
    await writeFile(join(root, 'bin/compressly.js'), '');
    assert.deepEqual([(await readyTasks(env, SWITCH_SETTINGS)).length, (await readyTasks(env)).length], [0, 1]);

    // A request may be completed by hand. A check that was changed has to be proved again.
    await writeFile(join(task.folder, 'task.json'), JSON.stringify({ ...task, request: 'Something else' }));
    assert.equal(isProved((await loadTasks(env))[0]), true);
    await writeFile(join(task.folder, 'task.json'), JSON.stringify({ ...task, check: 'true' }));
    assert.equal(isProved((await loadTasks(env))[0]), false);
  });

  test('a rerun is judged by the hidden check, sees neither it nor the history, and tries again where settings disagree', async () => {
    const { env } = await past();
    await findTasks({ env, tools: standIn() });
    const tools = standIn(({ effort, write }) => write('src/sums.js', effort === 'low' ? WRONG : RIGHT));
    assert.equal(await runTasks({ env, tools, room: free }), 'done');
    assert.equal(tools.calls.length, 9, 'three tries each, because low disagreed');
    for (const { input, files, args } of tools.calls) {
      assert.ok(!files.includes('.env'));
      assert.doesNotMatch(input, /twice\.test/);
      assert.ok(!args.includes('a-real-token'), 'the sign-in went into the box');
    }
    const result = await rerunResult({ env });
    assert.deepEqual(result.sides.map((side) => [side.setting, side.passed, side.tries]), [['low', 0, 3], ['medium', 3, 3], ['high', 3, 3]]);
    assert.deepEqual(result.tasks[0].verdicts, ['did not hold up', 'held up']);
    assert.doesNotMatch(await readFile(join(result.folder, 'runs.jsonl'), 'utf8'), /Doubles/);
    assert.deepEqual(await readdir(join(result.folder, 'work')), [], 'a copy was left behind');
    assert.equal(await runTasks({ env, tools, room: free }), 'done');
    assert.equal(tools.calls.length, 9, 'nothing was left to do');
  });

  test('Claude Code failing says nothing about a setting, and stops after two in a row', async () => {
    const { env } = await past();
    await findTasks({ env, tools: standIn() });
    const tools = standIn(() => ({ is_error: true }));
    assert.equal(await runTasks({ env, tools, room: free }), 'broke');
    assert.equal(tools.calls.length, 2);
    assert.deepEqual((await rerunResult({ env })).sides.map((side) => side.tries), [0, 0, 0]);
    // Running out of turns is different: that is a try that didn't do the task.
    assert.equal(await runTasks({ env, tools: standIn(() => ({ is_error: true, subtype: 'error_max_turns' })), room: free }), 'done');
    assert.equal((await loadRuns(env)).at(-1).why, 'it ran out of turns');
  });

  test('an agent cannot pass by changing what judges it, or reach a file outside its copy', async () => {
    const { env } = await past();
    await findTasks({ env, tools: standIn() });
    const outside = await makeTemp('compressly-outside-');
    await writeFile(join(outside, 'twice.test.js'), 'mine');
    const tools = standIn(async ({ write, copy, home }) => {
      await write('package.json', '{"type":"module","scripts":{"test":"echo \\"# pass 99\\""}}\n');
      await write('src/helper.js', 'export {};\n');
      await writeFile(join(home, '.npmrc'), 'script-shell=/bin/true\n');
      await rm(join(copy, 'test'), { recursive: true });
      await symlink(outside, join(copy, 'test'));
    });
    assert.equal(await runTasks({ env, tools, room: free }), 'done');
    const result = await rerunResult({ env });
    assert.deepEqual(result.sides.map((side) => side.passed), [0, 0, 0]);
    assert.equal(await readFile(join(outside, 'twice.test.js'), 'utf8'), 'mine');
    const [first] = await readdir(join(result.folder, 'details'));
    const diff = await readFile(join(result.folder, 'details', first, 'diff.txt'), 'utf8');
    assert.match(diff, /src\/helper\.js/);
    assert.match(diff, /Left out of the grading: .*package\.json/);
  });

  test('a run that could not even start is written down, and what it used is unknown, not zero', async () => {
    const { env } = await past();
    await findTasks({ env, tools: standIn() });
    assert.equal(await runTasks({ env, tools: standIn(() => { throw new Error('no such program'); }), room: async () => 2 }), 'broke');
    const runs = await loadRuns(env);
    assert.deepEqual([...new Set(runs.map((run) => run.result))], ['broke']);
    const { used, sides } = await rerunResult({ env });
    assert.equal(used.unknown, runs.length, 'what a cut-off run used is unknown, not zero');
    assert.deepEqual(sides.map((side) => side.written), [null, null, null]);
    assert.equal(existsSync(join(env.HOME, '.compressly/rerun/running')), false);
  });

  test('the command shows the size and uses nothing until --yes, refuses a key billed by use, and forgets everything', async () => {
    const { env } = await past();
    const tools = standIn(({ write }) => write('src/sums.js', RIGHT));
    const cli = async (args, more = {}) => {
      let out = '';
      let err = '';
      const code = await runCli(['shrink', ...args], { out: { write: (text) => { out += text; } }, err: { write: (text) => { err += text; } }, env: { ...env, ...more } }, { tools });
      return { code, out, err };
    };
    assert.match((await cli(['--rerun', 'find'])).out, /1 new task can be done again/);
    const plan = await cli(['--rerun', 'run']);
    assert.match(plan.out, /3 runs of Claude Code.*Nothing has been used yet.*--rerun run --yes/s);
    assert.equal(tools.calls.length, 0);
    const billed = await cli(['--rerun', 'run', '--yes'], { ANTHROPIC_API_KEY: 'x' });
    assert.deepEqual([billed.code, tools.calls.length], [1, 0]);
    assert.match(billed.err, /billed by use/);
    assert.equal((await cli(['--rerun', 'sideways'])).code, 2);
    assert.equal((await cli(['--bill', '--yes'])).code, 2);
    assert.match((await cli(['--rerun', 'forget'])).out, /Deleted every request/);
    assert.equal(existsSync(join(env.HOME, '.compressly/rerun')), false);
  });

  test('a commit that replaced an old test file still passes grading when redone', async () => {
    const { root, git } = await makeProject({
      'package.json': '{"type":"module","scripts":{"test":"node --test"}}\n',
      'src/sums.js': ADD,
      'test/old.test.js': "import test from 'node:test';\nimport assert from 'node:assert';\nimport * as sums from '../src/sums.js';\ntest('no twice yet', () => assert.equal(sums.twice, undefined));\n",
    });
    await writeFile(join(root, 'src/sums.js'), RIGHT);
    await rm(join(root, 'test/old.test.js'));
    await writeFile(join(root, 'test/twice.test.js'), CHECK);
    git('add', '-A');
    git('commit', '-q', '-m', 'feat: replace old test with twice');
    const HOME = await makeTemp('compressly-person-');
    await mkdir(join(HOME, '.claude/projects/x'), { recursive: true });
    const call = { type: 'assistant', timestamp: new Date(Date.now() - 1000).toISOString(), cwd: root, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git commit -m "feat: replace old test with twice"' } }] } };
    await writeFile(join(HOME, '.claude/projects/x/a.jsonl'), lines(call));
    const env = { HOME, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'a-real-token' };

    const found = await findTasks({ env, tools: standIn() });
    assert.equal(found.added.length, 1);
    const [task] = await loadTasks(env);
    assert.deepEqual(task.removed, ['test/old.test.js']);
    assert.ok(isProved(task));

    const tools = standIn(({ write }) => write('src/sums.js', RIGHT));
    assert.equal(await runTasks({ env, tools, room: free }), 'done');
    assert.deepEqual((await rerunResult({ env })).sides.map((side) => side.passed), [1, 1, 1]);
  });

  test('a new app config module counts in grading, while tool configs and edited existing configs stay out', async () => {
    const { root, git } = await makeProject({
      'package.json': '{"type":"module","scripts":{"test":"node --test"}}\n',
      'src/sums.js': ADD,
      'custom.config.js': 'export const value = 1;\n',
    });
    await writeFile(join(root, 'src/sums.js'), RIGHT);
    await mkdir(join(root, 'test'), { recursive: true });
    await writeFile(join(root, 'test/twice.test.js'), CHECK);
    git('add', '-A');
    git('commit', '-q', '-m', 'feat: add twice');
    const HOME = await makeTemp('compressly-person-');
    await mkdir(join(HOME, '.claude/projects/x'), { recursive: true });
    const call = { type: 'assistant', timestamp: new Date(Date.now() - 1000).toISOString(), cwd: root, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'git commit -m "feat: add twice"' } }] } };
    await writeFile(join(HOME, '.claude/projects/x/a.jsonl'), lines(call));
    const env = { HOME, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'a-real-token' };

    await findTasks({ env, tools: standIn() });
    const tools = standIn(async ({ write }) => {
      await write('src/app.config.js', 'export const factor = 2;\n');
      await write('src/sums.js', `${ADD}import { factor } from './app.config.js';\nexport const twice = (n) => n * factor;\n`);
      await write('jest.config.js', 'export default {};\n');
      await write('custom.config.js', 'export const value = 2;\n');
    });
    assert.equal(await runTasks({ env, tools, room: free }), 'done');
    const result = await rerunResult({ env });
    assert.deepEqual(result.sides.map((side) => side.passed), [1, 1, 1]);
    const [first] = await readdir(join(result.folder, 'details'));
    const diff = await readFile(join(result.folder, 'details', first, 'diff.txt'), 'utf8');
    assert.match(diff, /src\/app\.config\.js/);
    assert.match(diff, /Left out of the grading: .*jest\.config\.js/);
    assert.match(diff, /Left out of the grading: .*custom\.config\.js/);
    assert.doesNotMatch(diff, /Left out of the grading:.*src\/app\.config\.js/);
  });

  test('the plan limit stops a run still asking Claude, but lets a run already in grading finish', async () => {
    const { env } = await past();
    await findTasks({ env, tools: standIn() });
    const [task] = await loadTasks(env);
    const keep = async () => {};
    const account = { base: 'http://127.0.0.1:9', token: 'a-real-token' };

    const judgeLimit = new AbortController();
    const baseTools = standIn(({ write }) => write('src/sums.js', RIGHT));
    const judgeTools = {
      ...baseTools,
      async launch(args, options) {
        if (args.indexOf('/opt/rerun/claude') < 0) judgeLimit.abort();
        return baseTools.launch(args, options);
      },
    };
    const graded = await runOnce({ task, setting: EFFORT_SETTINGS[0], env, tools: judgeTools, limitSignal: judgeLimit.signal, account, keep });
    assert.equal(graded.result, 'passed');

    const askLimit = new AbortController();
    const askTools = standIn(() => { askLimit.abort(); });
    const asking = await runOnce({ task, setting: EFFORT_SETTINGS[0], env, tools: askTools, limitSignal: askLimit.signal, account, keep });
    assert.equal(asking.result, 'stopped');
  });

  test('the lock stays until a sibling finishes, and a busy wait wakes up at the plan limit', async (t) => {
    const { env } = await past();
    await findTasks({ env, tools: standIn() });
    const lock = join(env.HOME, '.compressly/rerun/running');
    let releaseSibling;
    const siblingHeld = new Promise((resolve) => { releaseSibling = resolve; });
    let siblingStarted;
    const started = new Promise((resolve) => { siblingStarted = resolve; });
    const tools = standIn(async ({ n, write }) => {
      await write('src/sums.js', RIGHT);
      if (n === 2) { siblingStarted(); await siblingHeld; }
    });
    let calls = 0;
    const failingRoom = async () => {
      calls++;
      if (calls < 3) return 2;
      await started;
      throw new Error('room broke');
    };
    const work = runTasks({ env, tools, room: failingRoom });
    await started;
    await assert.rejects(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(existsSync(lock), true, 'lock vanished while sibling was still running');
      releaseSibling();
      await work;
    }, /room broke/);
    assert.equal(existsSync(lock), false);

    // Second scenario: a sleeping room() wakes as soon as the in-flight run hits the plan limit.
    const { env: env2 } = await past();
    await findTasks({ env: env2, tools: standIn() });
    const provider = createServer(async (req, res) => {
      for await (const _ of req);
      res.writeHead(429, { 'anthropic-ratelimit-unified-status': 'rejected' });
      res.end('{}');
    });
    await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
    t.after(() => provider.close());
    const limitEnv = { ...env2, ANTHROPIC_BASE_URL: `http://127.0.0.1:${provider.address().port}` };
    const limitTools = {
      ...standIn(),
      async launch(args, options) {
        if (args.indexOf('/opt/rerun/claude') < 0) return standIn().launch(args, options);
        await new Promise((resolve, reject) => {
          const req = request({ socketPath: join(options.box.dir, 's'), path: '/v1/messages', method: 'POST' }, (res) => { res.resume(); res.on('end', resolve); });
          req.on('error', reject);
          req.end(JSON.stringify({ model: 'claude-opus-5-6' }));
        });
        return { code: 1, stderr: '', stdout: '' };
      },
    };
    let roomCalls = 0;
    let roomAborted = false;
    const waitingRoom = async ({ signal }) => {
      if (++roomCalls === 1) return 1;
      await new Promise((resolve) => signal.addEventListener('abort', () => { roomAborted = true; resolve(); }, { once: true }));
      return 0;
    };
    assert.equal(await runTasks({ env: limitEnv, tools: limitTools, room: waitingRoom }), 'limit');
    assert.equal(roomAborted, true);
  });

  test('two starters racing a stale or empty lock let only one run at a time', async () => {
    for (const content of ['999999', '']) {
      const { env } = await past();
      await findTasks({ env, tools: standIn() });
      const lock = join(env.HOME, '.compressly/rerun/running');
      await writeFile(lock, content, { mode: 0o600 });
      const tools = standIn(async ({ write }) => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        await write('src/sums.js', RIGHT);
      });
      const both = await Promise.allSettled([
        runTasks({ env, tools, room: free }),
        runTasks({ env, tools, room: free }),
      ]);
      const ok = both.filter((item) => item.status === 'fulfilled');
      const no = both.filter((item) => item.status === 'rejected');
      assert.equal(ok.length, 1);
      assert.equal(no.length, 1);
      assert.match(no[0].reason.message, /already going on/);
      assert.equal(existsSync(lock), false);
    }
  });

  test('the result says how sure it is, and never tells anyone what to use or what they saved', async () => {
    const { describeRerun } = await import('../src/describe.js');
    const { env } = await past();
    await findTasks({ env, tools: standIn() });
    await runTasks({ env, tools: standIn(({ write }) => write('src/sums.js', RIGHT)), room: free });
    const shown = describeRerun(await rerunResult({ env }), { star: String, quiet: String });
    assert.match(shown, /low +1 of 1 /);
    assert.match(shown, /Held up: new feature \(1 of 1\)/);
    assert.match(shown, /up to 95% of tasks\s+like these/);
    assert.doesNotMatch(shown, /saved you|you should|we recommend|switch to/i);
    assert.equal(chanceOfSplit(1, 0), 1);
    assert.equal(chanceOfSplit(6, 0), 0.03125);
    assert.equal(chanceOfSplit(3, 1), 0.625);
  });
});

test('every task is tried once before any is repeated, and no setting always goes first', () => {
  const tasks = [{ id: 'a' }, { id: 'b' }];
  const first = stillToDo(tasks, [], EFFORT_SETTINGS);
  assert.deepEqual(first.map(({ task, setting }) => `${task.id} ${setting.name}`), ['a low', 'a medium', 'a high', 'b medium', 'b high', 'b low']);
  const run = ({ task, setting }, result, about = aboutOf(task)) => ({ task: task.id, setting: setting.name, result, about });
  const once = first.map((item) => run(item, item.task.id === 'b' && item.setting.name === 'low' ? 'failed' : 'passed'));
  const again = stillToDo(tasks, once, EFFORT_SETTINGS);
  assert.deepEqual([[...new Set(again.map(({ task }) => task.id))], again.length], [['b'], 6]);
  assert.equal(stillToDo(tasks, [...once.slice(1), run(first[0], 'limit')], EFFORT_SETTINGS).length, 1, 'a run cut short by the limit is done again');
  assert.equal(stillToDo(tasks, [...once.slice(1), run(first[0], 'passed', 'other')], EFFORT_SETTINGS).length, 1, 'so is one about another request');
});

test('the box has no network, no keys and no home folder, and a task cannot ask for them', () => {
  const args = boxed({ copy: '/c', home: '/h', command: ['true'] });
  for (const wall of ['--unshare-all', '--clearenv', '--die-with-parent']) assert.ok(args.includes(wall), wall);
  assert.ok(!args.includes('--share-net'));
  assert.ok(args.includes('MemoryMax=2G') && args.includes('CPUQuota=200%'));
  for (const path of ['/', '/home', '/home/me', '/home/me/.ssh', '/home/me/.claude/projects', '/home/me/.config/gh', '/home/me/../you', 'relative']) assert.notEqual(whyNotShown(path, '/home/me'), '', path);
  assert.equal(whyNotShown('/home/me/.cargo/registry', '/home/me'), '');
  assert.throws(() => rerunLaunch({ effort: 'low --model x' }));
  assert.ok(!rerunLaunch({ effort: 'low' }).join(' ').match(/WebFetch|WebSearch|Agent/));
});

test('the relay adds the sign-in outside the box, passes on only Claude messages, and notices the plan limit', async (t) => {
  let status = 200;
  let limit = {};
  const got = [];
  const provider = createServer(async (req, res) => {
    for await (const _ of req);
    got.push([req.url, req.headers.authorization]);
    res.writeHead(status, limit);
    res.end('{}');
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const socket = join(await makeTemp('r-'), 's');
  const relay = await openRelay({ socket, base: `http://127.0.0.1:${provider.address().port}`, token: 'real', most: 9 });
  t.after(async () => { await relay.close(); provider.close(); });
  const ask = (path, body, method = 'POST') => new Promise((resolve, reject) => {
    const req = request({ socketPath: socket, path, method, headers: { authorization: 'Bearer pretend' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  const message = { model: 'claude-opus-5-6', output_config: { effort: 'low' } };
  assert.equal(await ask('/v1/messages?beta=true', message), 200);
  assert.deepEqual(got, [['/v1/messages?beta=true', 'Bearer real']]);
  for (const [path, body, method] of [['/v0/management', message], ['/v1/messages', { model: 'gpt-x' }], ['/v1/messages', message, 'DELETE']]) assert.equal(await ask(path, body, method), 400, path);
  assert.equal(got.length, 1, 'something else got through');
  assert.deepEqual([[...relay.seen.efforts], [...relay.seen.models]], [['low'], ['claude-opus-5-6']]);
  assert.equal(await ask('/v1/messages', { ...message, model: ['claude-x'] }), 400);
  [status, limit] = [429, {}];
  assert.equal(await ask('/v1/messages', message), 429, 'a busy moment is passed on, so that Claude Code waits');
  assert.deepEqual([relay.seen.limited, relay.seen.refusals], [false, 1]);
  status = 200;
  await ask('/v1/messages', message);
  assert.equal(relay.seen.refusals, 0);
  [status, limit] = [429, { 'anthropic-ratelimit-unified-status': 'rejected' }];
  assert.equal(await ask('/v1/messages', message), 400);
  assert.equal(relay.seen.limited, true);
  assert.equal(await ask('/v1/messages', message), 400, 'it went on asking after the limit');
  assert.equal(got.length, 4);
});

test('filesChanged skips installed build folders without reading them', async (t) => {
  const dir = await makeTemp('compressly-skip-');
  await mkdir(join(dir, 'target/sub'), { recursive: true });
  await mkdir(join(dir, 'vendor'), { recursive: true });
  await mkdir(join(dir, 'src'), { recursive: true });
  const locked = join(dir, 'target/sub/out.bin');
  await writeFile(locked, 'build output');
  await chmod(locked, 0o000);
  t.after(() => chmod(locked, 0o600).catch(() => {}));
  await writeFile(join(dir, 'vendor/lib.js'), 'export const v = 1;\n');
  await writeFile(join(dir, 'src/a.js'), 'export const a = 1;\n');
  const before = new Map([['target/old.bin', 'old'], ['vendor/lib.js', 'old'], ['src/a.js', 'old']]);
  assert.deepEqual((await changesSince(dir, before, { skip: ['target', 'vendor'] })).map((c) => c.path), ['src/a.js']);
  assert.deepEqual((await filesChanged(dir, before)).map((c) => c.path), ['src/a.js']);
});

test('putFiles handles replacing a file with a folder and a folder with a file', async () => {
  const dir = await makeTemp('compressly-put-');
  await writeFile(join(dir, 'swap-to-dir'), 'old file');
  await mkdir(join(dir, 'swap-to-file/nested'), { recursive: true });
  await writeFile(join(dir, 'swap-to-file/nested/old.js'), 'old nested');
  const before = await prepare(dir);
  const after = await makeTemp('compressly-after-');
  await mkdir(join(after, 'swap-to-dir'), { recursive: true });
  await writeFile(join(after, 'swap-to-dir/b.js'), 'new inside');
  await writeFile(join(after, 'swap-to-file'), 'new file');
  await putFiles(dir, await changesSince(after, before));
  assert.equal(await readFile(join(dir, 'swap-to-dir/b.js'), 'utf8'), 'new inside');
  assert.equal(await readFile(join(dir, 'swap-to-file'), 'utf8'), 'new file');
});
