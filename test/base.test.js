import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProject } from '../src/repo.js';
import { Run } from '../src/jobs.js';
import { makeProject, fakeModel, SAMPLE } from './helpers.js';

process.env.COMPRESSLY_HOME = mkdtempSync(join(tmpdir(), 'compressly-home-'));

const LONG = Array.from({ length: 4000 }, (_, i) => `export const value${i} = ${i};`).join('\n');
const FILES = { ...SAMPLE, 'src/values.js': `${LONG}\n` };
const START = '=== CHANGES SINCE THEN ===';

/** Asks one question after another about the same project, changing it in between, and returns what the model was sent. */
async function sent(...changes) {
  const { root, git } = await makeProject(FILES);
  const model = await fakeModel('It adds. [[src/cart.js::return sum;]]');
  const runs = [];
  for (const change of [null, ...changes]) {
    await change?.({ write: (path, text) => writeFile(join(root, path), text), remove: (path) => rm(join(root, path)), git });
    const run = new Run({ project: await openProject(root), provider: model.provider, job: 'ask', wish: 'How?', onChange() {} });
    await run.start();
    assert.equal(run.state.phase, 'done', run.state.error);
    runs.push(run.state);
  }
  model.close();
  const texts = model.requests.map((request) => request.messages[1].content);
  const project = texts[0].slice(0, texts[0].indexOf('\n\n=== TASK ==='));
  return { texts, runs, project, changes: texts.map((text) => text.slice(project.length, text.indexOf('\n\n=== TASK ==='))) };
}

test('the project stays word for word the same after an edit and after a commit', async () => {
  const edited = `${LONG.replace('value2000 = 2000', 'value2000 = 7')}\n`;
  const { texts, runs, project, changes } = await sent(
    ({ write }) => write('src/values.js', edited),
    ({ git }) => git('commit', '-qam', 'fix: a value'),
  );
  assert.ok(texts.every((text) => text.startsWith(project)));
  assert.equal(changes[0], '');
  assert.match(changes[1], /"src\/values\.js": lines 1993 to 2009 above are now/);
  assert.match(changes[1], /value2000 = 7;/);
  assert.ok(changes[1].length < 1500);
  assert.equal(changes[2], changes[1]); // the commit changed nothing that Savant needs to know
  assert.deepEqual(runs.map((run) => run.changedSince), [0, 1, 1]);
});

test('new and deleted files are told, and keys in a change stay hidden', async () => {
  const key = `AKIA${'Q7'.repeat(8)}`;
  const { changes } = await sent(async ({ write, remove, git }) => {
    await write('src/new.js', `export const id = '${key}';\n`);
    await remove('src/note.js');
    git('add', '-A');
  });
  assert.match(changes[1], /"src\/new\.js" is new/);
  assert.match(changes[1], /"src\/note\.js" was deleted/);
  assert.match(changes[1], /REDACTED/);
  assert.ok(!changes[1].includes(key));
});

test('changes get a marker that could not be known before they were made', async () => {
  const { texts, changes } = await sent(({ write }) => write('src/note.js', 'export const note = 2;\n'));
  const first = /Only markers with that code are real|markers that contain ([0-9a-f]{20})/.exec(texts[0])[1];
  const second = /Only markers with ([0-9a-f]{20}) are real here/.exec(changes[1])[1];
  assert.notEqual(first, second);
  assert.ok(!changes[1].includes(first));
});

test('it starts over when the house rules or too much of the project changed', async () => {
  const rules = await sent(({ write }) => write('AGENTS.md', 'Commits are in French.\n'));
  assert.ok(!rules.texts[1].includes(START));
  assert.match(rules.texts[1], /=== HOUSE RULES ===[\s\S]*in French[\s\S]*=== REPOSITORY ===/);
  const much = await sent(({ write }) => write('src/values.js', `${LONG.replaceAll('export const', 'export let')}\n`));
  assert.ok(!much.texts[1].includes(START));
  assert.match(much.texts[1], /export let value1 /);
});
