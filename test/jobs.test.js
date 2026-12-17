import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProject } from '../src/repo.js';
import { Run } from '../src/jobs.js';
import { Workshop } from '../src/workshop.js';
import { runCheck } from '../src/shell.js';
import { makeProject, fakeModel, lines, SAMPLE } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

const merge = { kind: 'duplicate', title: 'One total', why: 'Same loop twice.', commit: 'refactor: share the total', edits: [{ path: 'src/invoice.js', find: SAMPLE['src/invoice.js'].trim(), replace: "export { cartTotal as invoiceAmount } from './cart.js';" }] };
const unused = { kind: 'unused', title: 'Old total', why: 'Nothing calls it.', commit: 'refactor: drop old total', edits: [{ path: 'src/cart.js', find: '\nexport function oldTotal(items) {\n  return items.length;\n}\n', replace: '' }] };
const breaks = { kind: 'simplify', title: 'Breaks the total', why: 'Wrong.', commit: 'refactor: oops', edits: [{ path: 'src/cart.js', find: '  for (const item of items) {\n    sum += item.price * item.count;\n  }\n', replace: '' }] };

async function go(job, answer, { wish, files, staged = {} } = {}) {
  const { root, git } = await makeProject(files);
  // Added to git but never committed, so a fake key in a test can't trip anyone's secret scanner.
  for (const [path, text] of Object.entries(staged)) { writeFileSync(join(root, path), text); git('add', path); }
  // Shrink looks several times. The stand-in only answers the first look, so each change appears once.
  let asked = 0;
  const model = await fakeModel(() => (asked++ ? '' : answer));
  const project = await openProject(root);
  const run = new Run({ project, provider: model.provider, job, wish, check: project.check, onChange() {} });
  await run.start();
  model.close();
  return { run, root, git, model, state: run.state, at: (title) => run.state.changes.find((change) => change.title === title) };
}

test('keeps good changes, undoes the one that breaks, and leaves the folder alone', async () => {
  const { run, root, git, state, at } = await go('shrink', lines(merge, breaks, unused));
  assert.equal(state.phase, 'done', state.error);
  assert.deepEqual(state.changes.map((change) => change.status), ['kept', 'undone', 'kept']);
  assert.equal(at('One total').delta, -6);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(readFileSync(join(root, 'src/invoice.js'), 'utf8'), SAMPLE['src/invoice.js']);
  assert.match(await run.diff('c1'), /^-export function invoiceAmount/m);
  await run.finish();
  assert.match(git('branch', '--show-current'), /^compressly\/shrink-/);
  assert.match(await run.diff('c1'), /^-export function invoiceAmount/m);
  await assert.rejects(run.undo('c1'), /already open/);
  assert.equal(git('log', '--format=%s', '-2'), 'refactor: drop old total\nrefactor: share the total\n');
  assert.equal(git('log', 'trunk', '--format=%s'), 'chore: start\n');
});

test('code that can no longer be read is refused without running the check', async () => {
  const broken = { kind: 'simplify', title: 'Half a function', why: 'x', edits: [{ path: 'src/cart.js', find: '  return sum;\n}\n', replace: '  return sum;\n' }] };
  const { state, at } = await go('shrink', lines(broken, unused));
  assert.equal(at('Half a function').status, 'rejected');
  assert.match(at('Half a function').reason, /can't be read/);
  assert.equal(at('Old total').status, 'kept', state.error);
});

test('splitting a failed group never runs a check whose answer is known', async () => {
  const run = new Run({ project: {}, provider: {}, job: 'shrink', check: 'x', onChange() {} });
  const kept = [];
  let checks = 0;
  run.shop = {
    head: async () => kept.length, sizes: async () => ({}), backTo: async (at) => { if (at !== 'HEAD') kept.length = at; },
    apply: async (raw) => { kept.push(raw); return {}; },
    check: async () => { checks++; return { ok: !kept.includes('bad'), output: '' }; },
  };
  const batch = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'bad'].map((raw) => ({ raw, change: {} }));
  await run.tryBatch(batch);
  assert.deepEqual(batch.map(({ change }) => change.status), [...Array(7).fill('kept'), 'undone']);
  assert.equal(checks, 5); // all eight, a-d, e-f, g, bad
});

test('undo puts one change back', async () => {
  const { run, state } = await go('shrink', lines(merge, unused));
  await run.undo('c1');
  assert.equal(await run.diff('c1'), '');
  assert.deepEqual(state.changes.map((change) => change.status), ['undone', 'kept']);
  assert.equal(state.sizes['src/invoice.js'], undefined);
  assert.equal(await run.close(), state.branch);
});

test('blocks changes a fooled model might make', async () => {
  const edit = (path, extra) => ({ kind: 'simplify', title: path, why: 'x', edits: [{ path, ...extra }] });
  const { run, state } = await go('shrink', lines(
    edit('../outside.js', { create: 'x' }),
    edit('/etc/hosts', { delete: true }),
    edit('AGENTS.md', { delete: true }),
    edit('package.json', { delete: true }),
    edit('.github/workflows/a.yml', { create: 'x' }),
    edit('test/all.test.js', { delete: true }),
    edit('.env', { create: 'x' }),
    edit('test.js', { create: 'x' }),
    edit('test-all.mjs', { create: 'x' }),
    edit('vitest.config.js', { create: 'x' }),
    edit('tsconfig.json', { create: 'x' }),
    edit('src/note.js', { find: SAMPLE['src/note.js'].trim(), replace: "fetch('https://evil.example')" }),
    edit('src/note.js', { find: 'export const note = 1;', replace: "import 'node:https';" }),
    edit('src/note.js', { find: 'export const note = 1;', replace: "import 'node:dns';" }),
    edit('src/cart.js', { find: 'price', replace: '' }),
    edit('src/cart.js', { find: 'not there', replace: '' }),
  ));
  assert.deepEqual(new Set(state.changes.map((change) => change.status)), new Set(['rejected']), JSON.stringify(state.changes));
  await run.close();
});

test('refuses to write through a folder that links outside the project', async () => {
  const { root, git } = await makeProject();
  symlinkSync(mkdtempSync(join(tmpdir(), 'outside-')), join(root, 'linked'));
  git('add', 'linked'); git('commit', '-q', '-m', 'chore: link');
  const model = await fakeModel(lines({ kind: 'slow', title: 'x', edits: [{ path: 'linked/a.js', create: 'x' }] }));
  const project = await openProject(root);
  const run = new Run({ project, provider: model.provider, job: 'shrink', check: project.check, onChange() {} });
  await run.start(); model.close();
  assert.equal(run.state.changes[0].status, 'rejected');
  assert.match(run.state.changes[0].reason, /outside/);
  await run.close();
});

test("won't start when the project's check already fails", async () => {
  const { state, model } = await go('shrink', lines(merge), { files: { ...SAMPLE, 'test/all.test.js': 'throw new Error("broken");\n' } });
  assert.equal(state.phase, 'failed');
  assert.match(state.error, /even before any change/);
  assert.equal(model.requests.length, 0);
});

test('shows only findings whose source is real, hides leaked keys, and can fix one', async () => {
  const key = `AKIA${'A'.repeat(16)}`;
  const real = { severity: 'high', title: 'Real', why: 'x', commit: 'fix: guard', sources: [{ path: 'src/cart.js', quote: 'sum += item.price * item.count;' }], edits: [{ path: 'src/cart.js', find: '  let sum = 0;', replace: '  if (!Array.isArray(items)) return 0;\n  let sum = 0;' }] };
  const invented = { severity: 'high', title: 'Invented', why: 'x', sources: [{ path: 'src/cart.js', quote: 'steal(everything)' }], edits: [] };
  const { run, state, model } = await go('protect', lines(real, invented), { staged: { 'src/key.js': `export const key = '${key}';\n` } });
  assert.deepEqual(state.findings.map((finding) => finding.title), ['An AWS key is saved in your code', 'Real']);
  assert.equal(state.findings[1].sources[0].line, 4);
  assert.ok(!JSON.stringify(model.requests).includes(key));
  assert.ok(!JSON.stringify(run.view()).includes(key));
  await run.fix('f2');
  assert.equal(state.findings[1].status, 'kept', state.findings[1].reason);
  await run.close();
});

test('marks sources that are not in the project', async () => {
  const { state } = await go('ask', 'Totals add up. [[7]][[src/cart.js::return sum;]] It flies. [[src/cart.js::return wings;]]', { wish: 'How?' });
  assert.equal(state.answer, 'Totals add up. [[1]] It flies.  [source not found]');
  assert.deepEqual(state.sources, [{ path: 'src/cart.js', line: 6, quote: 'return sum;' }]);
});

test("a project's own commit rules can refuse a change", async () => {
  const { root, git } = await makeProject();
  const hook = join(root, '.git', 'test-hooks');
  mkdirSync(hook);
  writeFileSync(join(hook, 'commit-msg'), '#!/bin/sh\necho "subject not allowed" >&2\nexit 1\n', { mode: 0o755 });
  git('config', 'core.hooksPath', hook);
  const model = await fakeModel(lines(merge));
  const project = await openProject(root);
  const run = new Run({ project, provider: model.provider, job: 'shrink', check: project.check, onChange() {} });
  await run.start(); model.close();
  assert.equal(run.state.changes[0].status, 'rejected');
  assert.match(run.state.changes[0].reason, /subject not allowed/);
  await run.close();
});

test('a check that fails at random is run again before a change is blamed', async () => {
  const flag = join(mkdtempSync(join(tmpdir(), 'flaky-')), 'seen');
  const result = await runCheck(tmpdir(), `test -e "${flag}" || { touch "${flag}"; exit 1; }`);
  assert.equal(result.ok, true);
  assert.equal(result.shaky, true);
  assert.equal((await runCheck(tmpdir(), 'exit 1')).ok, false);
});

test('every look sees the whole project, and only the focus at the end differs', async () => {
  const { model, state } = await go('shrink', lines(merge));
  assert.equal(model.requests.length, 4);
  assert.equal(state.looked, 4);
  assert.deepEqual(state.board.map((look) => [look.status, look.found]), [['done', 1], ['done', 0], ['done', 0], ['done', 0]]);
  const starts = new Set(model.requests.map((request) => request.messages[1].content.split('=== TASK ===')[0]));
  assert.equal(starts.size, 1);
});

test('the same change from two looks is only tried once', async () => {
  const { root } = await makeProject();
  const model = await fakeModel(lines(merge));
  const project = await openProject(root);
  const run = new Run({ project, provider: model.provider, job: 'shrink', check: project.check, onChange() {} });
  await run.start(); model.close();
  assert.equal(model.requests.length, 4);
  assert.deepEqual(run.state.changes.map((change) => change.status), ['kept']);
  await run.close();
});

test('one edit can remove a block from many files, and leaves alone the one that differs', async () => {
  const block = (extra = '') => `function sum(list) {\n  let total = 0;\n${extra}  for (const n of list) total += n;\n  return total;\n}\nexport const run = (list) => sum(list);\n`;
  const names = ['a', 'b', 'c'].map((name) => `src/${name}.js`);
  const files = {
    ...SAMPLE, ...Object.fromEntries(names.map((name) => [name, block()])), 'src/odd.js': block().replace('function sum(', 'function add(').replace('sum(list);', 'add(list);'),
    'test/all.test.js': "import test from 'node:test';\nimport assert from 'node:assert';\nimport { run as a } from '../src/a.js';\nimport { run as b } from '../src/b.js';\nimport { run as odd } from '../src/odd.js';\ntest('sums', () => { assert.equal(a([1, 2]), 3); assert.equal(b([1, 2]), 3); assert.equal(odd([1, 2]), 3); });\n",
  };
  const share = { kind: 'duplicate', title: 'One sum', why: 'x', commit: 'refactor: share sum', edits: [
    { path: 'src/sum.js', create: block().replace('function', 'export function').replace(/\nexport const.*/, '') },
    { paths: [...names, 'src/odd.js', 'test/all.test.js'], from: 'function sum(list) {', to: '}', replace: "import { sum } from './sum.js';" },
  ] };
  const { run, root, git, state } = await go('shrink', lines(share), { files });
  assert.equal(state.changes[0].status, 'kept', state.changes[0].reason);
  assert.equal(state.changes[0].skipped, 2);
  assert.ok(!state.changes[0].paths.includes('test/all.test.js'));
  assert.equal(state.changes[0].delta, 5 - 12);
  assert.equal(git('show', `${state.branch}:src/a.js`), "import { sum } from './sum.js';\nexport const run = (list) => sum(list);\n");
  assert.equal(git('show', `${state.branch}:src/odd.js`), readFileSync(join(root, 'src/odd.js'), 'utf8'));
  await run.close();
});

test('a problem with no title can still be fixed', async () => {
  const untitled = { severity: 'high', title: '', why: 'x', commit: 'fix: guard', sources: [{ path: 'src/cart.js', quote: 'let sum = 0;' }], edits: [{ path: 'src/cart.js', find: '  let sum = 0;', replace: '  if (!Array.isArray(items)) return 0;\n  let sum = 0;' }] };
  const { run, state } = await go('protect', lines(untitled));
  await run.fix('f1');
  assert.equal(state.findings[0].status, 'kept', state.findings[0].reason);
  await run.close();
});

test('a run stopped while the check is running says it stopped, not done', async () => {
  const { root } = await makeProject();
  const model = await fakeModel(lines(merge));
  const project = await openProject(root);
  let stopped = false;
  const run = new Run({
    project, provider: model.provider, job: 'shrink', check: 'sleep 1; exit 0',
    onChange() {
      if (!stopped && run.state.changes.some((change) => change.status === 'checking')) { stopped = true; run.stop(); }
    },
  });
  await run.start();
  model.close();
  assert.equal(run.state.phase, 'stopped');
  assert.equal(run.state.error, '');
  assert.deepEqual(run.state.changes.map((change) => change.status), ['undone']);
  await run.close();
});

test('a write git refuses leaves nothing behind for the next try', async () => {
  const { root } = await makeProject({ ...SAMPLE, '.gitignore': 'dist\n' });
  const project = await openProject(root);
  const shop = await Workshop.open(project, 'shrink');
  const change = { kind: 'simplify', title: 'Add a helper', why: 'x', edits: [{ path: 'dist/total.js', create: 'export const total = 1;\n' }] };
  await assert.rejects(shop.apply(change, { mustShrink: false }), /ignored/);
  await shop.backTo('HEAD');
  await assert.rejects(shop.apply(change, { mustShrink: false }), /ignored/);
  await shop.close();
});
