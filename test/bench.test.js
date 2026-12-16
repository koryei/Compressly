import test from 'node:test';
import assert from 'node:assert/strict';
import { plant, score } from '../bench/score.js';
import { search } from '../bench/search.js';

const facts = [{ id: 1, doc: 'docs/a.md', find: '- **Default:** `5173`', replace: '- **Default:** `5183`', code: 'src/a.js' }];
const project = () => [{ path: 'docs/a.md', text: '# Port\n\n- **Default:** `5173`\n\nThe port. It is not 80.\n' }];

test('a report counts only when it quotes the changed line in the right document', () => {
  const files = project();
  plant(files, facts);
  const check = (row) => score(files, facts, [row]);
  assert.deepEqual(check({ doc: 'docs/a.md', says: 'Default: 5183', code: 'src/a.js' }), { scored: [{ id: 1, found: true, proved: true }], others: 0 });
  assert.deepEqual(check({ doc: 'docs/a.md', says: '- **Default:** `5183`', code: 'src/b.js' }).scored[0], { id: 1, found: true, proved: false });
  assert.equal(check({ doc: 'docs/b.md', says: 'Default: 5183', code: 'src/a.js' }).scored[0].found, false);
  assert.deepEqual(check({ doc: 'docs/a.md', says: 'The port. It is not 80.', code: 'src/a.js' }), { scored: [{ id: 1, found: false, proved: false }], others: 1 });
});

test('a fact that does not fit its document stops the test', () => {
  assert.throws(() => plant([{ path: 'docs/a.md', text: 'nothing here' }], facts), /Fact 1/);
});

test('the text search finds the code a document talks about', () => {
  const code = [{ path: 'src/color.js', text: 'export const red = 1;' }, { path: 'src/port.js', text: 'export const DEFAULT_PORT = 5173;' }];
  const found = search(project(), code, 80);
  assert.equal(found[0].path, 'src/port.js');
});
