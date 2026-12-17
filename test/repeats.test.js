import test from 'node:test';
import assert from 'node:assert/strict';
import { blocks, findRepeats, findClones } from '../src/repeats.js';
import { findUnmentioned } from '../src/unused.js';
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

test('finds long copies that use other names, and leaves code that only looks similar', () => {
  const steps = (list, total, extra = '') => `export function sum${list}(${list}) {\n  let ${total} = 0;\n  const seen = new Set();\n  for (const one of ${list}) {\n    if (seen.has(one.id)) continue;\n    seen.add(one.id);\n    ${total} += one.price * 2;\n    if (${total} > 100) {\n      console.log("big ${list}");\n      break;\n    }\n  }\n${extra}  return ${total};\n}\n`;
  const other = 'export function load(path) {\n  const text = read(path);\n  if (!text) return null;\n  try {\n    return JSON.parse(text);\n  } catch (error) {\n    warn(error.message);\n    return {};\n  } finally {\n    close(path);\n    count++;\n    done = true;\n  }\n}\n';
  const file = (path, text) => ({ path, text, code: true, test: false });
  const groups = findClones([file('a.js', steps('rows', 'amount')), file('b.js', steps('items', 'cost', '  items.length = 0;\n')), file('c.js', other)]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].places, ['sumrows in a.js', 'sumitems in b.js']);
});

test('finds names that nothing else mentions, in any kind of file', () => {
  const files = [
    { path: 'a.js', text: 'export function lonely() {}\nexport function documented() {}\nexport const used = 1;\n', code: true, test: false },
    { path: 'b.js', text: "import { used } from './a.js';\n", code: true, test: false },
    { path: 'README.md', text: 'Call documented() first.', code: false, test: false },
  ];
  assert.deepEqual(findUnmentioned(files), [{ name: 'lonely', path: 'a.js' }]);
});
