import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProject } from '../src/repo.js';
import { Run } from '../src/jobs.js';
import { result, runCli } from '../src/cli.js';
import { makeProject, fakeModel, lines } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

// Unused helpers. Deleting such a file removes its lines without breaking the project's check.
const dead = (name, howMany) => Array.from({ length: howMany }, (_, i) => `export function ${name}${i}(n) {\n  return n + ${i};\n}\n`).join('\n');
const lineCount = (text) => text.split('\n').length - (text.endsWith('\n') ? 1 : 0);

const KEEP = 'export function keep(n) {\n  return n + 1;\n}\n';
const TEST_FILE = "import test from 'node:test';\nimport assert from 'node:assert';\nimport { keep } from '../src/keep.js';\ntest('adds one', () => { assert.equal(keep(1), 2); });\n";
const LEGACY = dead('legacy', 12);
const SMALL = dead('small', 3);

const project = (extra = {}) => ({
  'package.json': '{"name":"sample","type":"module","scripts":{"test":"node --test"}}\n',
  'src/keep.js': KEEP,
  'test/all.test.js': TEST_FILE,
  ...extra,
});

const remove = (path, title) => ({ kind: 'unused', title, why: 'Nothing reaches it.', commit: `refactor: drop ${title.toLowerCase()}`, edits: [{ path, delete: true }] });
const legacy = remove('src/legacy.js', 'Legacy helpers');
const small = remove('src/small.js', 'Small helpers');
const more = remove('src/more.js', 'More helpers');
// Taking out the line keep() works on makes the project's check fail, so this change is undone.
const breaks = { kind: 'simplify', title: 'Break the total', why: 'Wrong.', commit: 'refactor: oops', edits: [{ path: 'src/keep.js', find: '  return n + 1;\n', replace: '' }] };

/** Runs Shrink on a project and answers every request with the script it is given. */
async function go(answer, { files = project(), onChange } = {}) {
  const { root, git } = await makeProject(files);
  const model = await fakeModel(answer);
  const seen = await openProject(root);
  const run = new Run({ project: seen, provider: model.provider, job: 'shrink', check: seen.check, onChange: () => onChange?.(run) });
  await run.start();
  model.close();
  // What each request said, in the order the looks were sent. Four looks per pass.
  const texts = model.requests.map((request) => request.messages[1].content);
  return { run, project: seen, git, model, state: run.state, texts, at: (title) => run.state.changes.find((change) => change.title === title) };
}

/** The part of every request that comes before the task, which has to be the same for all the looks of a pass. */
const startOf = (text) => text.split('=== TASK ===')[0];

test('a second pass reads the shrunk code and finds what the first pass left', async () => {
  const { run, state, model, texts, at } = await go((request) => {
    const text = request.messages[1].content;
    if (text.includes('"src/legacy.js"')) return lines(legacy, breaks);
    if (text.includes('"src/small.js"')) return lines(small);
    return '';
  }, { files: project({ 'src/legacy.js': LEGACY, 'src/small.js': SMALL }) });

  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.pass, 2);
  assert.deepEqual(state.changes.map((change) => change.status), ['kept', 'undone', 'kept']);
  assert.equal(at('Legacy helpers').delta, -lineCount(LEGACY));
  assert.equal(at('Small helpers').delta, -lineCount(SMALL));

  // Four looks per pass, and the second pass only starts once every look of the first has read and every change is tested.
  assert.equal(model.requests.length, 8);
  assert.equal(state.looked, 8);
  assert.equal(state.looks, 8);

  const [first, second] = [texts.slice(0, 4), texts.slice(4)];
  assert.ok(first.every((text) => text.includes('"src/legacy.js"')), 'the first pass sees the original code');
  // A file deleted in the first pass is gone from the copy, so the second pass never sees it again.
  assert.ok(second.every((text) => !text.includes('"src/legacy.js"') && !text.includes('legacy0')), 'the second pass reads the copy as it now is');
  assert.ok(second.every((text) => text.includes('"src/small.js"')));

  // Every request in a pass starts with the same text, and the new pass starts with new text.
  assert.equal(new Set(first.map(startOf)).size, 1);
  assert.equal(new Set(second.map(startOf)).size, 1);
  assert.notEqual(startOf(first[0]), startOf(second[0]));

  // What was already undone is named at the very end, after the project, so the shared start stays the same.
  assert.ok(second.every((text) => text.includes('- Break the total')));
  assert.ok(second.every((text) => text.indexOf('=== TASK ===') < text.indexOf('- Break the total')));
  assert.ok(!first.some((text) => text.includes('- Break the total')), 'the first pass has nothing to avoid yet');
  await run.close();
});

test('a pass that finds nothing ends Shrink', async () => {
  const { run, state, model } = await go((request) => (request.messages[1].content.includes('"src/legacy.js"') ? lines(legacy) : ''), { files: project({ 'src/legacy.js': LEGACY }) });
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.pass, 2);
  assert.equal(model.requests.length, 8);
  assert.deepEqual(state.changes.map((change) => change.status), ['kept']);
  assert.equal(state.missed, 0);
  await run.close();
});

test('Shrink stops after the third pass', async () => {
  const three = { 'src/legacy.js': LEGACY, 'src/small.js': LEGACY.replace(/legacy/g, 'small'), 'src/more.js': LEGACY.replace(/legacy/g, 'more') };
  const { run, state, model } = await go((request) => {
    const text = request.messages[1].content;
    if (text.includes('"src/legacy.js"')) return lines(legacy);
    if (text.includes('"src/small.js"')) return lines(small);
    if (text.includes('"src/more.js"')) return lines(more);
    return '';
  }, { files: project(three) });
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.pass, 3);
  assert.equal(model.requests.length, 12);
  assert.deepEqual(state.changes.map((change) => change.status), ['kept', 'kept', 'kept']);
  await run.close();
});

test('Stop during the second pass keeps what the first pass saved', async () => {
  const { run, state, git } = await go(
    (request) => (request.messages[1].content.includes('"src/legacy.js"') ? lines(legacy) : ''),
    { files: project({ 'src/legacy.js': LEGACY }), onChange: (thisRun) => { if (thisRun.state.pass === 2 && thisRun.state.phase === 'reading') thisRun.stop(); } },
  );
  assert.equal(state.phase, 'stopped');
  assert.equal(state.pass, 2);
  assert.equal(state.error, '');
  assert.equal(state.changes[0].status, 'kept');
  assert.equal(state.sizes['src/legacy.js'], 0);
  assert.equal(git('status', '--porcelain'), '');
  assert.match(git('log', state.branch, '--format=%s'), /refactor: drop legacy helpers/);
  assert.equal(await run.close(), state.branch);
});

test('a provider that fails in the second pass ends as done, reporting the lost looks', async () => {
  const { run, project: seen, state, model, texts } = await go(
    (request) => (request.messages[1].content.includes('"src/legacy.js"') ? lines(legacy) : { status: 402 }),
    { files: project({ 'src/legacy.js': LEGACY }) },
  );
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.error, '');
  assert.equal(state.pass, 2);
  assert.equal(model.requests.length, 8);
  assert.equal(state.missed, 4);
  assert.equal(state.looked, 8, 'a look that was lost still finished');
  assert.equal(state.changes[0].status, 'kept');
  assert.equal(state.sizes['src/legacy.js'], 0);
  assert.equal(texts.slice(4).length, 4);
  // A script reading --json is told how many passes ran and how many looks were lost.
  const answer = result(run, seen);
  assert.equal(answer.status, 'done');
  assert.equal(answer.passes, 2);
  assert.equal(answer.missedLooks, 4);
  assert.equal(answer.linesRemoved, lineCount(LEGACY));
  await run.close();
});

test('requests in a later pass contain no secret file', async () => {
  const { run, state, texts } = await go(
    (request) => (request.messages[1].content.includes('"src/legacy.js"') ? lines(legacy) : ''),
    { files: project({ 'src/legacy.js': LEGACY, 'config/secrets.json': '{"token":"SUPERSECRETVALUE1234567890"}\n' }) },
  );
  assert.equal(state.phase, 'done', state.error);
  assert.equal(state.pass, 2);
  // Reading the copy again follows the same rules, so the file is skipped and never sent.
  assert.equal(texts.slice(0, 4).length, 4);
  assert.equal(texts.slice(4).length, 4);
  assert.ok(!texts.some((text) => text.includes('SUPERSECRET')));
  await run.close();
});

test('the terminal names each new pass, and --json counts them', async () => {
  const { root } = await makeProject(project({ 'src/legacy.js': LEGACY }));
  const model = await fakeModel((request) => (request.messages[1].content.includes('"src/legacy.js"') ? lines(legacy) : ''));
  const said = { out: '', err: '' };
  const pipe = (name) => ({ write: (text) => { said[name] += text; } });
  const env = { COMPRESSLY_BASE_URL: model.provider.baseUrl, COMPRESSLY_MODEL: 'fake' };
  const code = await runCli(['shrink', '--json', '--in', root], { out: pipe('out'), err: pipe('err'), env });
  model.close();
  assert.equal(code, 0);
  assert.equal(JSON.parse(said.out).passes, 2);
  assert.match(said.err, /Pass 2: reading the project again/);
  // Both passes have a look with this name, and each one is reported.
  assert.equal(said.err.match(/Looked at unused code/g).length, 2);
});
