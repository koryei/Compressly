import test from 'node:test';
import assert from 'node:assert/strict';
import { fitLoosely } from '../src/fit.js';

const FILE = 'function a() {\n\tif (x) {\n\t\treturn 1;\n\t}\n\treturn 2;\n}\n';

test('spaces written for tabs still find the code, and the file keeps its tabs', () => {
  const out = fitLoosely(FILE, '  if (x) {\n    return 1;\n  }', '  if (x) {\n    return 3;\n  }');
  assert.equal(out, FILE.replace('return 1', 'return 3'));
});

test('a block copied one level too shallow is put back at the right depth', () => {
  const file = 'class A {\n    run() {\n        go();\n    }\n}\n';
  assert.equal(fitLoosely(file, 'run() {\n    go();\n}', 'run() {\n    stop();\n    go();\n}'), 'class A {\n    run() {\n        stop();\n        go();\n    }\n}\n');
});

test('trailing spaces and Windows line endings do not matter, and are kept elsewhere', () => {
  assert.equal(fitLoosely('a();  \r\nb();\r\nc();\r\n', 'a();\nb();', 'b();'), 'b();\r\nc();\r\n');
});

test('it refuses when two places match, words differ, or the depth is unclear', () => {
  assert.equal(fitLoosely('go();\n\tgo();\n', '  go();', ''), null);
  assert.equal(fitLoosely(FILE, 'if (y) {', ''), null);
  assert.equal(fitLoosely('if a:\n\tb()\n\t\tc()\n', 'if a:\n  b()\n  c()', 'if a:\n  c()'), null);
  assert.equal(fitLoosely('\ta();\n', '    a();', '    a();\n        b();'), null);
});
