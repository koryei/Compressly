import test from 'node:test';
import assert from 'node:assert/strict';
import { askBrief, findingBrief, changeBrief, kindName, severityName } from '../web/brief.js';

const project = { name: 'Compressly', branch: 'feat/agent-brief' };
const source = { path: 'src/jobs.js', line: 42, quote: 'const limit = KINDS.size;' };

test('an answer brief carries the question, the answer, its quotes, the rules and the check', () => {
  const text = askBrief({
    project,
    wish: 'Where do the documents and the code disagree?',
    answer: 'The readme promises a limit. [[1]]',
    sources: [source],
    rules: ['CLAUDE.md', 'AGENTS.md'],
    command: 'npm test',
  });
  assert.match(text, /^# Where do the documents and the code disagree\?/);
  assert.match(text, /Project: Compressly \(branch feat\/agent-brief\)/);
  assert.match(text, /Check: `npm test`/);
  assert.match(text, /The readme promises a limit\./, 'the answer itself is kept');
  assert.doesNotMatch(text, /\[\[1\]\]/, 'the numbering of the window is dropped');
  assert.match(text, /1\. src\/jobs\.js:42\n {3}> const limit = KINDS\.size;/);
  assert.match(text, /Read CLAUDE\.md, AGENTS\.md first/);
  assert.match(text, /Run `npm test` after every step/);
  assert.equal(text.endsWith('\n'), true);
  assert.doesNotMatch(text, /\n{3,}/);
});

test('a brief without a check command says so instead of inventing one', () => {
  const text = findingBrief({ project, finding: { title: 'A key is in the code', severity: 'high', why: 'Anyone can use it.', sources: [source] } });
  assert.match(text, /Check: none is set for this project/);
  assert.match(text, /No check command is set/);
  assert.doesNotMatch(text, /npm test/);
});

test('a problem brief names how serious it is, why, and every place it is', () => {
  const text = findingBrief({
    project,
    command: 'go test ./...',
    finding: {
      title: 'A key is saved in your code',
      severity: 'medium',
      why: 'Anyone who can see the repository can use it.',
      reason: 'The quote was found twice.',
      sources: [source, { path: 'keys.env', line: 3, quote: 'sk-live, hidden' }],
    },
  });
  assert.match(text, /^# Fix: A key is saved in your code/);
  assert.match(text, /Severity: Medium/);
  assert.match(text, /Anyone who can see the repository can use it\./);
  assert.match(text, /1\. src\/jobs\.js:42/);
  assert.match(text, /2\. keys\.env:3/);
  assert.match(text, /## What Compressly saw\n\nThe quote was found twice\./);
  assert.match(text, /Run `go test \.\/\.\.\.` after every step/);
});

test('a change brief lists the kind, the files, the diff and the long-diff note', () => {
  const diff = ['diff --git a/a.js b/a.js', ...Array.from({ length: 200 }, (_, i) => `+ line ${i}`)].join('\n');
  const text = changeBrief({
    project,
    command: 'npm test',
    diff,
    change: { title: 'Two copies of the same helper', kind: 'duplicate', why: 'They can drift apart.', delta: -12, paths: ['a.js', 'b.js'] },
  });
  assert.match(text, /^# Finish this change: Two copies of the same helper/);
  assert.match(text, /Kind: Repeated/);
  assert.match(text, /Files: a\.js, b\.js/);
  assert.match(text, /Lines: −12/);
  assert.match(text, /```diff\n/);
  assert.match(text, /\.\.\. 41 more lines\. Read the branch for the rest\./);
  assert.match(text, /- a\.js\n- b\.js/);
});

test('a blocked change says why it was blocked, and survives with no diff', () => {
  const text = changeBrief({ project, change: { title: 'Unused helper', kind: 'unused', why: 'Nothing calls it.', reason: 'The check failed, so it was undone.', paths: ['src/unused.js'] } });
  assert.match(text, /## Why it was blocked\n\nThe check failed, so it was undone\./);
  assert.doesNotMatch(text, /```diff/);
  assert.equal(text.includes('Kind: Unused'), true);
});

test('an unknown kind or severity still reads like a sentence', () => {
  assert.equal(kindName('something'), 'Change');
  assert.equal(severityName('critical'), 'Problem');
  const text = askBrief({ project, wish: 'What is this?', answer: 'A project.' });
  assert.match(text, /^# What is this\?/);
  assert.match(text, /A project\./);
});
