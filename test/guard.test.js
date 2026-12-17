import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { redact, checkAdded, checkPath } from '../src/guard.js';
import { isSecretFile, isTest } from '../src/repo.js';
import { stream } from '../src/model.js';
import { runCheck } from '../src/shell.js';

test('files that hold secrets are never read, but code about secrets is', () => {
  for (const path of ['.env', '.env.local', 'config/secrets.yml', 'credentials.json', 'my-service-account.json', '.npmrc', 'infra/terraform.tfstate']) assert.ok(isSecretFile(path), path);
  for (const path of ['.env.example', 'src/secrets.go', 'src/credentials.js', 'docs/secrets.md']) assert.ok(!isSecretFile(path), path);
});

test('hides a random looking value next to a secret name, and keeps line numbers right', () => {
  const value = `${'aB3'.repeat(9)}`;
  const { clean, found } = redact(`one\nconst apiKey = "${value}";\nconst tokenLabel = "a-plain-sentence-with-words";\n`);
  assert.ok(!clean.includes(value));
  assert.deepEqual(found, [{ kind: 'secret value', line: 2 }]);
  assert.match(clean, /a-plain-sentence-with-words/);
  const block = `-----BEGIN ${'PRIVATE'} KEY-----\nabc\n-----END ${'PRIVATE'} KEY-----\nlast`;
  assert.equal(redact(block).clean.split('\n').indexOf('last'), 3);
});

test('hides keys without quotes, but not ordinary names', () => {
  const value = 'aB3'.repeat(9);
  for (const line of [`export AWS_SECRET_ACCESS_KEY=${value}`, `api_key: ${value}`]) assert.ok(!redact(line).clean.includes(value), line);
  const code = 'const token = createTokenForSignedInUser2;\nlet password: PasswordFieldFromSettings;';
  assert.equal(redact(code).clean, code);
});

test('swapping a web address for another one is blocked', () => {
  assert.match(checkAdded("fetch('https://good.example/a')", "fetch('https://other.example/a')"), /new web address/);
  assert.equal(checkAdded("fetch('https://good.example/a')", "fetch('https://good.example/b')"), '');
});

test('sharing code may move a network import, but may not add one', () => {
  assert.equal(checkAdded("import http from 'node:http';", "import http from 'node:http';\nimport 'node:http';"), '');
  assert.match(checkAdded('', "const https = require('https');"), /network/);
  assert.match(checkAdded('', "cluster.fork('x')"), /another program/);
});

test('tests inside ordinary source files are protected too', () => {
  assert.match(checkAdded('#[test]\nfn works() {}', ''), /tests/);
  assert.match(checkAdded('def test_total():\n  pass', 'x = 1'), /tests/);
  assert.ok(isTest('test.js') && isTest('a/test-cart.mjs') && !isTest('src/latest.js') && !isTest('src/contest.js'));
  assert.match(checkPath('/project', 'jest.config.ts'), /settings/);
});

test('one garbled line from the model does not end the run', async (t) => {
  const events = 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"choi\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n';
  t.mock.method(globalThis, 'fetch', async () => new Response(events));
  let text = '';
  for await (const piece of stream({ id: 'custom', label: 'Fake', model: 'x', baseUrl: 'http://127.0.0.1:1', key: '' }, [])) text += piece;
  assert.equal(text, 'hello');
});

test('a change may not delete files or touch the link to the real repository', () => {
  assert.match(checkAdded('', "fs.rmSync(home, { recursive: true })"), /deletes files/);
  assert.match(checkAdded('', 'shutil.rmtree(home)'), /deletes files/);
  assert.equal(checkAdded('', 'const short = truncate(title);'), '');
  assert.match(checkPath('/project', '.git'), /settings/);
  assert.equal(checkPath('/project', 'src/.gitkeep'), '');
});

test("the project's check can't read the model key", async () => {
  process.env.COMPRESSLY_API_KEY = 'private';
  const result = await runCheck('.', 'test -z "$COMPRESSLY_API_KEY"');
  delete process.env.COMPRESSLY_API_KEY;
  assert.ok(result.ok);
});

test('a call reached through a quoted name is caught too', () => {
  assert.match(checkAdded('', "fs['rmSync'](home, { recursive: true })"), /deletes files/);
  assert.match(checkAdded('', "globalThis['eval']('code')"), /text as code/);
  assert.match(checkAdded('', "globalThis['Function']('return 1')()"), /text as code/);
  assert.equal(checkAdded('', "const label = props['title'](row);"), '');
});

test('a link can leave the scheme out and still count as a new address', () => {
  assert.match(checkAdded("fetch('https://good.example/a')", "fetch('//evil.example/a')"), /new web address/);
  assert.equal(checkAdded("// one note\nfetch('https://good.example/a')", "// another note\nfetch('https://good.example/a')"), '');
});

test('a stream that says it is done stops reading at once', async () => {
  // A provider that never closes the connection after the last line, the way a proxy may keep it open.
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
      res.write('data: [DONE]\n\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const provider = { id: 'custom', label: 'Fake', model: 'x', baseUrl: `http://127.0.0.1:${server.address().port}`, key: '' };
  const stopper = new AbortController();
  let text = '';
  const reading = (async () => {
    try {
      for await (const piece of stream(provider, [], { signal: stopper.signal })) text += piece;
      return 'finished';
    } catch (error) { return error.message; }
  })();
  let timer;
  const winner = await Promise.race([reading, new Promise((resolve) => { timer = setTimeout(() => resolve('still reading'), 2000); })]);
  clearTimeout(timer);
  stopper.abort(new Error('Stopped.'));
  await reading;
  server.closeAllConnections();
  server.close();
  assert.equal(winner, 'finished');
  assert.equal(text, 'hello');
});

test('recognises keys from common services, and leaves words that only start alike', () => {
  // Built from pieces, so this file never holds anything that looks like a real key.
  const part = (length) => 'aB3'.repeat(40).slice(0, length);
  const keys = { 'GitHub token': `github_${'pat_'}${part(60)}`, 'GitLab token': `gl${'pat-'}${part(20)}`, 'npm token': `npm${'_'}${part(36)}`, 'PyPI token': `py${'pi-'}${part(60)}`, 'SendGrid key': `S${'G.'}${part(22)}.${part(43)}`, 'Hugging Face token': `h${'f_'}${part(34)}`, 'Azure storage key': `Account${'Key='}${part(86)}==` };
  for (const [kind, key] of Object.entries(keys)) {
    const { clean, found } = redact(`value ${key} end`);
    assert.equal(found[0]?.kind, kind);
    assert.ok(!clean.includes(key), kind);
  }
  for (const word of ['npm_config_registry', 'hf_hub_download', 'pypi-publish', 'glpat-short']) assert.equal(redact(word).found.length, 0, word);
});
