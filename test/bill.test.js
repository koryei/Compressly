import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../src/cli.js';
import { hotFilesForProject } from '../src/bill.js';
import { planLooks } from '../src/prompts.js';
import { makeProject, lines } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

const HOUR = 60 * 60 * 1000;
const SECRET = 'PLANTED-SECRET';

/** A made-up log folder. Each request is one answer, `daysAgo` days old, with the tokens given. */
async function logs(requests, { project = 'shop', said = SECRET } = {}) {
  const config = mkdtempSync(join(tmpdir(), 'compressly-claude-'));
  await mkdir(join(config, 'projects', 'p'), { recursive: true });
  const entries = requests.flatMap(({ daysAgo = 0, model = 'claude-sonnet-5-6', input = 0, write = 0, read = 0, output = 0 }, i) => {
    const timestamp = new Date(Date.now() - daysAgo * 24 * HOUR - (requests.length - i) * 1000).toISOString();
    const cwd = `/work/${project}`;
    return [
      { type: 'user', timestamp, cwd, message: { content: [{ type: 'text', text: said }, { type: 'tool_result', tool_use_id: `t${i}`, content: said }] } },
      { type: 'assistant', timestamp, cwd, message: { id: `m${i}`, model, content: [{ type: 'text', text: said }, { type: 'tool_use', id: `u${i}`, name: 'Bash', input: { command: said } }], usage: { input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output } } },
    ];
  });
  await writeFile(join(config, 'projects', 'p', 'session.jsonl'), lines(...entries));
  return config;
}

async function cli(args, config, standIns) {
  const said = { out: '', err: '' };
  const pipe = (name) => ({ write: (text) => { said[name] += text; } });
  // No key and no connected model: the bill must not ask for either.
  const code = await runCli(args, { out: pipe('out'), err: pipe('err'), env: { CLAUDE_CONFIG_DIR: config, T3CODE_HOME: config } }, standIns);
  return { code, ...said };
}

// At Sonnet 5.6 prices: 0.1M input $0.20, 0.2M written $0.50, 1M read $0.10, 0.05M output $0.50.
const ONE = { input: 100_000, write: 200_000, read: 1_000_000, output: 50_000 };

test('--bill --json adds up the period, keeps the earlier one apart and needs no key', async () => {
  const config = await logs([...[42, 41, 40].map((daysAgo) => ({ ...ONE, output: 0, daysAgo })), ...[2, 1, 0].map((daysAgo) => ({ ...ONE, daysAgo }))]);
  const { code, out } = await cli(['shrink', '--bill', '--json'], config);
  const bill = JSON.parse(out);
  assert.equal(code, 0);
  assert.deepEqual([bill.job, bill.kind, bill.status, bill.days, bill.requests], ['shrink', 'bill', 'done', 30, 3]);
  assert.ok(Math.abs(bill.dollars - 3.9) < 1e-9, `${bill.dollars}`);
  assert.equal(bill.before.enough, true);
  assert.ok(Math.abs(bill.before.dollarsPerActiveDay[0] - 0.8) < 1e-9);
  for (const field of ['pricesReadOn', 'sessions', 'activeDays', 'from', 'to', 'unpriced', 'parts', 'models', 'projects', 'files', 'waste', 'redone', 'redoneShare']) assert.ok(field in bill, field);
});

test('--bill lists most-read files within 80 columns and hotFilesForProject feeds Shrink first', async () => {
  const project = await makeProject({
    'src/deep/nested/folder/very-long-file-name-for-testing.js': 'export const a = 1;\n',
    'test/unit.test.js': 'export const t = 1;\n',
    'README.md': '# hi\n',
  });
  const config = mkdtempSync(join(tmpdir(), 'compressly-claude-'));
  await mkdir(join(config, 'projects', 'p'), { recursive: true });
  const t0 = new Date(Date.now() - 60_000).toISOString();
  const t1 = new Date(Date.now() - 50_000).toISOString();
  const longRel = 'src/deep/nested/folder/very-long-file-name-for-testing.js';
  await writeFile(join(config, 'projects', 'p', 'session.jsonl'), lines(
    {
      type: 'assistant', timestamp: t0, cwd: project.root,
      message: {
        id: 'm1', model: 'claude-opus-5-6',
        content: [
          { type: 'tool_use', id: 'u1', name: 'Read', input: { file_path: join(project.root, longRel) } },
          { type: 'tool_use', id: 'u2', name: 'Read', input: { file_path: join(project.root, 'test/unit.test.js') } },
          { type: 'tool_use', id: 'u3', name: 'Read', input: { file_path: join(project.root, 'README.md') } },
        ],
        usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 50 },
      },
    },
    {
      type: 'user', timestamp: t0, cwd: project.root,
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'u1', content: 'x'.repeat(20_000) },
          { type: 'tool_result', tool_use_id: 'u2', content: 'y'.repeat(16_000) },
          { type: 'tool_result', tool_use_id: 'u3', content: 'z'.repeat(12_000) },
        ],
      },
    },
    {
      type: 'assistant', timestamp: t1, cwd: project.root,
      message: {
        id: 'm2', model: 'claude-opus-5-6', content: [],
        usage: { input_tokens: 0, cache_creation: { ephemeral_1h_input_tokens: 15_000, ephemeral_5m_input_tokens: 0 }, cache_read_input_tokens: 0, output_tokens: 10 },
      },
    },
  ));
  const { code, out } = await cli(['shrink', '--bill'], config);
  assert.equal(code, 0);
  assert.match(out, /Most-read files \(rough upper limits\)/);
  assert.match(out, /very-long-file-name-for-testing\.js/);
  assert.doesNotMatch(out, /you saved|saved you|saved money|savings/i);
  for (const line of out.split('\n')) assert.ok(line.length <= 80, line);

  const hot = await hotFilesForProject(project.root, { env: { CLAUDE_CONFIG_DIR: config } });
  assert.deepEqual(hot.map((item) => item.path), [longRel, 'test/unit.test.js', 'README.md']);
  const looks = planLooks([
    { path: longRel, text: 'export const a = 1;\n', lines: 1, code: true, test: false, rules: false },
    { path: 'test/unit.test.js', text: 'export const t = 1;\n', lines: 1, code: true, test: true, rules: false },
    { path: 'README.md', text: '# hi\n', lines: 1, code: false, test: false, rules: false },
  ], 'shrink', false, hot);
  assert.equal(looks[0].name, 'files your AI reads most');
  assert.match(looks[0].focus, new RegExp(longRel));
  assert.doesNotMatch(looks[0].focus, /unit\.test\.js|README\.md/);
});

test('conversation text and control codes never reach the terminal', async () => {
  const config = await logs([{ ...ONE, read: 1 }, { model: 'mystery\u001b[2J', input: 5 }], { project: 'sh\u001b]0;x\u0007op\u202e' });
  for (const extra of [[], ['--json']]) {
    const { code, out, err } = await cli(['shrink', '--bill', ...extra], config);
    assert.equal(code, 0);
    assert.doesNotMatch(out + err, /PLANTED|[\u001b\u0007\u202e]|\\u001b/);
  }
});

test('requests without a price are pointed out', async () => {
  const config = await logs([ONE, { model: 'claude-opus-9', input: 5 }]);
  const { out } = await cli(['shrink', '--bill'], config);
  assert.match(out, /Not priced\n {2}1 request had no list price/);
});

test('the bill in words claims no savings and never adds the upper limits together', async () => {
  // A long conversation holding a long result has two upper limits: one for each.
  const config = await logs([{ model: 'claude-opus-5-6', input: 100_000, write: 1000, read: 1_000_000, output: 100_000 }], { said: 'x'.repeat(48_000) });
  const { out } = await cli(['shrink', '--bill'], config);
  const { waste } = JSON.parse((await cli(['shrink', '--bill', '--json'], config)).out);
  const limits = waste.filter((entry) => entry.kind === 'ceiling');
  assert.equal(limits.length, 2);
  assert.ok(!out.includes((limits[0].dollars + limits[1].dollars).toFixed(2)));
  assert.doesNotMatch(out, /you saved|saved you|saved money|savings/i);
  assert.match(out, /don't add them up/);
  assert.match(out, /<\$0\.01/, 'a tiny amount is not shown as nothing');
  for (const line of out.split('\n')) assert.ok(line.length <= 80, line);
});

test('no sessions is a failure with a plain message', async () => {
  const { code, out } = await cli(['shrink', '--bill', '--json'], await logs([{ ...ONE, daysAgo: 45 }]));
  assert.equal(code, 1);
  assert.equal(JSON.parse(out).status, 'failed');
  assert.match(JSON.parse(out).error, /couldn't find any Claude Code sessions from the last 30 days/);
});

test('options that do not belong together are a wrong command', async () => {
  const config = await logs([ONE]);
  for (const args of [
    ['shrink', '--bill', '--trial'], ['shrink', '--bill', '--guard', 'on'], ['protect', '--bill'], ['shrink', '--days', '3'],
    ['shrink', '--bill', '--yes'], ['shrink', '--models', 'x'], ['shrink', '--bill', '--days', '0'], ['shrink', '--guard', 'maybe'],
    ['shrink', '--bill', '--in', '.'], ['shrink', '--trial', '--budget', 'lots'],
  ]) assert.equal((await cli(args, config)).code, 2, args.join(' '));
});

// Adding was broken, then fixed together with a test: a commit a trial can redo.
async function trialProject() {
  const project = await makeProject({ 'src/add.js': 'export const add = (a, b) => a - b;\n' });
  await mkdir(join(project.root, 'test'));
  await writeFile(join(project.root, 'src/add.js'), 'export const add = (a, b) => a + b;\n');
  await writeFile(join(project.root, 'test/add.test.js'), "import test from 'node:test';\nimport assert from 'node:assert';\nimport { add } from '../src/add.js';\ntest('adds', () => assert.equal(add(2, 3), 5));\n");
  project.git('add', '-A');
  project.git('commit', '-q', '-m', 'fix: add the numbers');
  const args = ['shrink', '--trial', '--in', project.root, '--check', 'node --test test/add.test.js', '--models', 'claude-haiku-5-5', '--budget', '1'];
  return { ...project, args };
}

test('a trial only spends with --yes, and says how to say yes', async () => {
  const { root, git, args } = await trialProject();
  let launches = 0;
  const launch = async (_, { cwd }) => {
    launches++;
    await writeFile(join(cwd, 'src/add.js'), 'export const add = (a, b) => a + b;\n');
    return { code: 0, stderr: '', stdout: JSON.stringify({ subtype: 'success', total_cost_usd: 0.25 }) };
  };

  const plan = await cli(args, '', { launch });
  assert.equal(plan.code, 0, plan.err);
  assert.equal(launches, 0);
  assert.match(plan.out, /fix: add the numbers/);
  assert.match(plan.out, /Nothing has been spent/);
  assert.ok(plan.out.includes(`compressly shrink --yes --trial --in ${root} --check 'node --test test/add.test.js'`), plan.out);

  const run = await cli([...args, '--yes', '--json'], '', { launch });
  const answer = JSON.parse(run.out);
  assert.equal(run.code, 0, run.err);
  assert.equal(launches, 1);
  assert.deepEqual([answer.kind, answer.status, answer.spent, answer.models[0].solved], ['trial', 'done', 0.25, 1]);
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1);
});
