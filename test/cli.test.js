import test from 'node:test';
import assert from 'node:assert/strict';
import { runCli, pickProvider, HELP } from '../src/cli.js';
import { makeProject, makeTempSync, fakeModel, lines, SAMPLE } from './helpers.js';

// The one pattern for a claim Compressly must never make, the same one the other screens are checked against.
const BANNED = /sav(e|ed|ing)s? (you|money)|you saved|saved you|change model/i;

process.env.COMPRESSLY_HOME = makeTempSync('compressly-home-');

const merge = { kind: 'duplicate', title: 'One total', why: 'Same loop twice.', commit: 'refactor: share the total', edits: [{ path: 'src/invoice.js', find: SAMPLE['src/invoice.js'].trim(), replace: "export { cartTotal as invoiceAmount } from './cart.js';" }] };
const guard = { severity: 'high', title: 'Bad input crashes it', why: 'x', commit: 'fix: guard', sources: [{ path: 'src/cart.js', quote: 'let sum = 0;' }], edits: [{ path: 'src/cart.js', find: '  let sum = 0;', replace: '  if (!Array.isArray(items)) return 0;\n  let sum = 0;' }] };

async function cli(args, answer = '') {
  const model = await fakeModel(answer);
  const { root, git } = await makeProject();
  const said = { out: '', err: '' };
  const pipe = (name) => ({ write: (text) => { said[name] += text; } });
  const code = await runCli([...args, '--in', root], { out: pipe('out'), err: pipe('err'), env: { COMPRESSLY_BASE_URL: model.provider.baseUrl, COMPRESSLY_MODEL: 'fake' } });
  model.close();
  return { code, git, root, ...said };
}

test('shrink prints only JSON on stdout and leaves the work on a branch', async () => {
  const { code, out, git } = await cli(['shrink', '--json'], lines(merge));
  const answer = JSON.parse(out);
  assert.equal(code, 0);
  assert.equal(answer.linesRemoved, 6);
  assert.equal(answer.changes[0].status, 'kept');
  assert.equal(git('branch', '--show-current').trim(), 'trunk');
  assert.equal(git('status', '--porcelain'), '');
  assert.match(git('branch', '--list', answer.branch), /compressly\/shrink-/);
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1);
});

test('protect --fix saves the fix on a branch', async () => {
  const { code, out, git } = await cli(['protect', '--fix', '--json'], lines(guard));
  const answer = JSON.parse(out);
  assert.equal(code, 0);
  assert.equal(answer.problems[0].status, 'kept');
  assert.match(git('show', `${answer.branch}:src/cart.js`), /Array\.isArray/);
});

test('ask answers a person in plain text with its sources', async () => {
  const { code, out } = await cli(['ask', 'How do totals work?'], '\u001b[2JThey add up. [[src/cart.js::return sum;]]');
  assert.equal(code, 0);
  assert.ok(!out.includes('\u001b'), 'control codes are removed');
  assert.match(out, /They add up\. \[1\]\n\n\[1\] src\/cart\.js:6 {2}return sum;/);
});

test('a wrong command and a failed run have different exit codes', async () => {
  assert.equal((await cli(['ask'])).code, 2);
  assert.equal((await cli(['shrink', '--nope'])).code, 2);
  const failed = await cli(['shrink', '--check', 'exit 1', '--json']);
  assert.equal(failed.code, 1);
  assert.match(JSON.parse(failed.out).error, /even before any change/);
});

test('uses the connected model, then the key from the environment', () => {
  assert.equal(pickProvider({ provider: { id: 'saved' } }, { SUBQ_API_KEY: 'x' }).id, 'saved');
  assert.equal(pickProvider({ provider: null }, { SUBQ_API_KEY: 'x' }).id, 'savant');
  assert.throws(() => pickProvider({ provider: null }, {}), /No model is connected/);
});

test("a failing check can't write control codes to the terminal", async () => {
  // The check's own output reaches the person too, so it is cleaned like everything else.
  const { code, err } = await cli(['shrink', '--check', String.raw`printf '\033[2J\033[H\r'; exit 1`]);
  assert.equal(code, 1);
  assert.ok(!err.includes('\u001b'), 'no escape codes');
  assert.ok(!err.includes('\r'), 'no carriage returns');
  assert.match(err, /even before any change/);
});

test('the help lists every AI-bill command and says what each one costs to run', () => {
  for (const flag of ['--bill', '--simulate', '--compress on', '--diet', '--guard on', '--trial', '--rerun find', '--rerun run']) assert.ok(HELP.includes(flag), flag);
  assert.match(HELP, /--days <n> sets the period for --bill, --simulate, --diet and --rerun find/);
  // Free and private, or it changes a setting, or it spends money: never a surprise afterwards.
  assert.match(HELP, /Free and private: it only reads logs here\./);
  assert.match(HELP, /Free and private: nothing is sent\./);
  assert.match(HELP, /Free: it changes\s+nothing until you add --apply, which changes a setting\./);
  assert.match(HELP, /THIS COSTS MONEY/);
  assert.match(HELP, /THIS USES YOUR PLAN/);
  assert.match(HELP, /One of these at a time, and only with shrink/);
  assert.doesNotMatch(HELP, BANNED);
});

test('bill is a short name for shrink --bill, and a mistyped command opens nothing', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const home = makeTempSync('compressly-empty-');
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/compressly.js', import.meta.url)), ...args], { encoding: 'utf8', timeout: 20_000, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home } });
  const [short, long] = [run('bill', '--json'), run('shrink', '--bill', '--json')];
  assert.equal(JSON.parse(short.stdout).kind, 'bill');
  assert.deepEqual([short.status, short.stdout], [long.status, long.stdout]);
  assert.equal(run('bill', 'folder').status, 2);
  const typo = run('bil');
  assert.equal(typo.status, 2);
  assert.match(typo.stderr, /don't know "bil"[\s\S]*--help/);
});
