import test from 'node:test';
import assert from 'node:assert/strict';
import { blocks, findRepeats } from '../src/repeats.js';
import { planLooks } from '../src/prompts.js';

const wait = (name) => `export function ${name}(ms) {\n  const limit = Math.min(ms, 30000);\n  if (limit <= 0) return Promise.resolve();\n  log('waiting for', limit);\n  count.waits += 1;\n  count.total += limit;\n  return new Promise((done) => {\n    setTimeout(done, limit);\n  });\n}\n`;
const file = (path, text, extra = {}) => ({ path, text, code: true, test: false, lines: text.split('\n').length, ...extra });

test('finds whole blocks in different languages', () => {
  assert.deepEqual(blocks('def add(a, b):\n    total = a + b\n\n    return total\n\nx = 1\n').map((b) => [b.name, b.lines]), [['add', 4]]);
  assert.deepEqual(blocks('func (s *Store) Save(x int) error {\n\ts.x = x\n\treturn nil\n}\n').map((b) => [b.name, b.lines]), [['Save', 4]]);
  assert.deepEqual(blocks('export const add = (a, b) => {\n  const c = a + b;\n  return c;\n};\nconst one = 1;\n').map((b) => [b.name, b.lines]), [['add', 4]]);
});

test('counts copies, even under another name, but not unrelated code with the same name', () => {
  const files = [...['a', 'b', 'c', 'd'].map((name) => file(`${name}.js`, wait('sleep'))), file('e.js', wait('pause')), file('t.test.js', wait('sleep'), { test: true })];
  for (const name of ['x', 'y', 'z']) files.push(file(`${name}.js`, `function run() {\n${Array.from({ length: 20 }, (_, i) => `  ${name}Step${i}();`).join('\n')}\n}\n`));
  const groups = findRepeats(files);
  assert.deepEqual(groups.map((group) => [group.names, group.files, group.versions]), [[['sleep', 'pause'], 5, 1], [['sleep'], 4, 1]]);
  assert.match(planLooks(files, 'shrink')[0].focus, /sleep, pause: in 5 files, all the same/);
});
