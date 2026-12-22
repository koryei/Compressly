import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FULL_COPY, fullText, shorten, shortenLogged } from '../src/shorten.js';

// ---------------------------------------------------------------- helpers

/** The same "random" numbers every run, so a failure can be repeated. */
function random(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (n) => Math.floor(next() * n);
  return { next, upTo, pick: (list) => list[upTo(list.length)], chance: (p) => next() < p };
}

const bash = (stdout, command = 'npm test', stderr = '') => shorten({
  tool: 'Bash', input: { command }, response: { stdout, stderr, interrupted: false, isImage: false, noOutputExpected: false },
});
const web = (result) => shorten({ tool: 'WebFetch', input: { url: 'x' }, response: { result, code: 200 } });
const mcp = (value, tool = 'mcp__s__list_things') => shorten({ tool, input: {}, response: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
const jsonOf = (made) => JSON.parse(made.response[0].text.slice(made.response[0].text.indexOf('\n') + 1));
const many = (count, line) => Array.from({ length: count }, (_, i) => line(i));
const MARK = /^\[\.\.\. ([\d,]+) (?:line|lines) (of links )?left out: (\d+)-(\d+) \.\.\.\]$/;

/** The lines of a text the way a file viewer numbers them. */
function numbered(text) {
  const lines = text.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines.map((line) => line.replace(/\r+$/, ''));
}

/**
 * Walks a shortened text beside the full copy: every line must be the next one, word for word,
 * or a mark that covers exactly the next ones. Returns the next line number not yet accounted for.
 */
function follow(sent, full, start, progress = new Set()) {
  let at = start;
  for (const line of typeof sent === 'string' ? numbered(sent) : sent) {
    const mark = MARK.exec(line);
    if (mark) {
      assert.deepEqual([Number(mark[3]), Number(mark[1].replaceAll(',', ''))], [at, Number(mark[4]) - at + 1], `mark ${line} at line ${at}`);
      at = Number(mark[4]) + 1;
      continue;
    }
    const original = full[at - 1];
    assert.ok(line === original || (progress.has(at) && line === original.split('\r').at(-1)), `line ${at}: ${JSON.stringify(line)} is not ${JSON.stringify(original)}`);
    at++;
  }
  return at;
}

function statedSizes(made, tool) {
  const note = fullText({ tool, response: made.response });
  const [, before, after] = /from ([\d,]+) to ([\d,]+) characters/.exec(note).map((n) => String(n).replaceAll(',', ''));
  assert.deepEqual([Number(before), Number(after)], [made.before, made.after]);
  assert.equal(made.after, note.length);
  assert.ok(made.after <= made.before * 0.75);
  assert.ok(note.includes(FULL_COPY) && !/Nothing was lost/i.test(note));
}

// ---------------------------------------------------------------- property tests: logs

const FAILURES = [
  '✖ adds two numbers (1.2ms)', 'ℹ fail 1', '--- FAIL: TestPayment (0.00s)', 'ValueError: invalid literal for int()', 'TypeError: x is not a function',
  'java.lang.NullPointerException', 'AssertionError [ERR_ASSERTION]: 1 !== 2', "thread 'main' panicked at src/main.rs:3", '  ✕ renders the cart (12 ms)',
  '  ● Cart › renders', 'E       assert 3 == 4', 'Segmentation fault (core dumped)', '  # aws_db_instance.prod will be destroyed', 'Killed', "undefined reference to `foo'",
  'error: could not compile `cart`', 'npm ERR! code 1', 'bash: jest: command not found', 'Module not found: ./x', 'connect ECONNREFUSED 127.0.0.1:5432',
  'Permission denied', 'request timed out', 'process exited with code 2', 'exit status 1', '! [rejected] main -> main', 'not ok 4 - totals', 'CONFLICT (content): a.js',
  'aws_instance.a must be replaced', 'unable to resolve host', 'Traceback (most recent call last):', 'fatal: not a git repository', '3 warnings generated.',
  '  expected: 4', 'unicode ✗ café 漢字 🎉 failed', `a very long failure line: error ${'detail '.repeat(150)}`,
];
const TOTALS = ['ℹ tests 400', 'ℹ pass 390', '# skipped 2', 'Tests:       2 failed, 398 passed, 400 total', '===== 12 passed in 3.1s =====', 'duration_ms 1234.5'];
const PLAIN = [(i) => `✔ passing case ${i} does what it says (0.1ms)`, (i) => `ok ${i} - value ${i * 7} compiled`, () => '', () => '    at Module._compile (node:internal/modules:1554)',
  (i) => `café ${i} 漢字 🎉 done`, (i) => `long ${i} ${'data '.repeat(300)}`, (i) => `\tindented   spaces   ${i}   `];

test('thousands of logs: every line is there word for word or inside a numbered mark, and every failure is there', () => {
  const rng = random(7);
  let shortened = 0;
  const runs = 3_000;
  for (let run = 0; run < runs; run++) {
    const end = rng.pick(['\n', '\r\n']);
    const failureRate = rng.pick([0, 0.002, 0.01, 0.05]);
    const stream = (size) => many(size, (i) => (rng.chance(failureRate) ? rng.pick(FAILURES)
      : rng.chance(0.01) ? rng.pick(TOTALS)
        : rng.chance(0.01) ? `fetching 10%\rfetching 55%\rfetching 100% of pack ${i}`
          : PLAIN[rng.chance(0.02) ? rng.upTo(PLAIN.length) : rng.upTo(3)](i)));
    const out = stream(200 + rng.upTo(500));
    const err = rng.chance(0.7) ? [] : stream(rng.chance(0.5) ? 1 + rng.upTo(5) : 100 + rng.upTo(300));
    const response = {
      stdout: out.join(end) + (rng.chance(0.8) ? end : ''), stderr: err.join(end),
      interrupted: false, isImage: false, noOutputExpected: false, extra: { code: 1 },
    };
    const original = structuredClone(response);
    const made = shorten({ tool: 'Bash', input: { command: 'npm test' }, response });
    assert.deepEqual(response, original, 'the caller keeps its own object');
    if (!made) continue;
    shortened++;
    statedSizes(made, 'Bash');
    assert.ok(made.after <= 12_000, `run ${run}`);
    assert.deepEqual(Object.keys(made.response), Object.keys(response));
    assert.deepEqual([made.response.interrupted, made.response.extra], [false, { code: 1 }]);

    const full = numbered(fullText({ tool: 'Bash', response }));
    const progress = new Set(full.flatMap((line, i) => (line.startsWith('fetching 10%\r') ? [i + 1] : [])));
    const body = made.response.stdout.slice(made.response.stdout.indexOf('\n') + 1);
    const afterOut = follow(body, full, 1, progress);
    assert.equal(afterOut - 1, numbered(response.stdout).length, `run ${run}: all of stdout is accounted for`);
    if (made.response.stderr !== response.stderr) {
      const start = full.indexOf('[stderr]') + 2;
      assert.equal(follow(made.response.stderr, full, start, progress) - 1, full.length, `run ${run}: all of stderr is accounted for`);
    }
    const sent = `${made.response.stdout}\n${made.response.stderr}`;
    const lines = new Set(sent.split('\n').map((line) => line.replace(/\r+$/, '')));
    for (const line of [...out, ...err]) {
      if (FAILURES.includes(line) || TOTALS.includes(line)) assert.ok(lines.has(line), `run ${run} lost: ${line}`);
    }
  }
  assert.ok(shortened > runs / 3, `only ${shortened} of ${runs} were shortened, so this proves little`);
});

// ---------------------------------------------------------------- property tests: pages

test('thousands of pages: only menus and the end are left out, each by line number, and code is never cut', () => {
  const rng = random(11);
  let shortened = 0;
  const runs = 2_000;
  for (let run = 0; run < runs; run++) {
    const end = rng.pick(['\n', '\r\n']);
    const lines = [];
    const fenced = new Set();
    const menuRate = rng.pick([0, 0.03, 0.15]);
    while (lines.length < 300 + rng.upTo(400)) {
      if (rng.chance(0.06)) lines.push(`${'#'.repeat(1 + rng.upTo(3))} Heading ${lines.length}`, '');
      else if (rng.chance(menuRate)) lines.push(...many(1 + rng.upTo(30), (i) => `- [Entry ${i} 漢字](/e/${i})`));
      else if (rng.chance(0.05)) {
        const fence = rng.pick(['```', '~~~', '````']);
        const code = [fence + rng.pick(['js', '']), '# not a heading', '<script>', '- [a](b)', '', '', ...many(rng.upTo(40), (i) => `  const same = await call(${i % 3});`), fence];
        for (let i = 0; i < code.length; i++) fenced.add(lines.length + i + 1);
        lines.push(...code);
      } else lines.push(rng.pick([`A sentence number ${lines.length} about the library, café 🎉, and how it behaves.`, 'The same paragraph, repeated word for word on purpose.', 'Accept all', 'Use the <script> tag.', '<div class="x">', '', `${'wide '.repeat(200)}`]));
    }
    const text = lines.join(end);
    const made = web(text);
    if (!made) continue;
    shortened++;
    statedSizes(made, 'WebFetch');
    assert.equal(made.response.code, 200);
    const full = numbered(text);
    let body = made.response.result.split('\n').slice(1);
    const outlineAt = body.indexOf('Headings in the part left out, by line number:');
    const rows = outlineAt < 0 ? [] : body.slice(outlineAt + 1);
    if (outlineAt >= 0) body = body.slice(0, outlineAt);
    assert.equal(follow(body, full, 1) - 1, full.length, `run ${run}: the whole page is accounted for`);
    for (const line of body) {
      const mark = MARK.exec(line);
      if (!mark) continue;
      const [, , links, from, to] = mark;
      const covered = many(Number(to) - Number(from) + 1, (i) => Number(from) + i);
      if (links) assert.ok(covered.length >= 8 && covered.every((n) => !fenced.has(n)), `run ${run}: a menu mark covers code`);
      // A code block is never half shown: the cut starts outside one.
      else assert.ok(!(fenced.has(Number(from)) && fenced.has(Number(from) - 1) && !/^(```|~~~)/.test(full[Number(from) - 1])), `run ${run}: cut inside code at ${from}`);
    }
    for (const row of rows.filter((line) => /^ {2}\d+ {2}/.test(line))) {
      const [, n, heading] = /^ {2}(\d+) {2}(.*)$/.exec(row);
      assert.equal(full[n - 1], heading);
      assert.ok(!fenced.has(Number(n)));
    }
  }
  assert.ok(shortened > runs / 4, `only ${shortened} of ${runs} were shortened`);
});

// ---------------------------------------------------------------- property tests: data

/** Records that collide on purpose: few ids, repeated values, empties at every depth. */
function payload(rng) {
  const long = (tail) => `${'é🎉 words and more '.repeat(100)}${tail}`;
  const record = (depth) => {
    const text = rng.pick(['short', long('approve'), long('REJECT'), '', 'Contract']);
    const made = { id: rng.pick([1, 2, 5, 'a-7']), name: rng.pick(['sam', 'kim']), count: rng.pick([0, 3, -2.5]), ok: rng.chance(0.5), at: '2026-01-02T03:04:05Z' };
    if (rng.chance(0.5)) made.body = text;
    if (rng.chance(0.3)) made.body_html = rng.pick([`<p>${made.body}</p>`, '<h1>Full contract</h1>', `<p><a href="/x">${made.body}</a></p>`]);
    for (const key of ['deleted_at', 'tags', 'meta', 'note']) if (rng.chance(0.4)) made[key] = rng.pick([null, [], {}, '']);
    if (depth < 3 && rng.chance(0.3)) made.child = record(depth + 1);
    if (depth < 2 && rng.chance(0.2)) made.users = many(rng.upTo(5), () => record(depth + 1));
    return rng.chance(0.3) && depth ? { id: 1, name: 'sam', roles: [], extra: null } : made;
  };
  return { results: [], errors: [], next_cursor: null, users: many(rng.upTo(30), () => record(0)), invoices: many(rng.upTo(30), () => record(0)), single: record(0) };
}

const empty = (v) => v === null || v === '' || (typeof v === 'object' && Object.keys(v).length === 0);

test('thousands of payloads: ids, numbers, dates and booleans survive or sit under an identical earlier record', () => {
  const rng = random(23);
  let shortened = 0;
  const runs = 1_500;
  for (let run = 0; run < runs; run++) {
    const original = payload(rng);
    const made = mcp(rng.chance(0.5) ? JSON.stringify(original, null, 2) : original);
    if (!made) continue;
    shortened++;
    statedSizes(made, 'mcp__s__list_things');
    assert.deepEqual([made.response.length, Object.keys(made.response[0])], [1, ['type', 'text']]);
    const seen = new Set();
    const check = (before, after, key, depth) => {
      if (before === null || typeof before !== 'object') {
        if (before === after) return;
        assert.ok(typeof before === 'string' && before.length > 1_500, `run ${run}: ${JSON.stringify(before)} became ${JSON.stringify(after)}`);
        const [head, tail] = after.split(/ \[\.\.\. [\d,]+ characters left out of this text, see the full copy \.\.\.\] /);
        assert.ok(before.startsWith(head) && before.endsWith(tail) && head.length >= 699 && tail.length >= 300);
        return;
      }
      const mine = `${key} ${JSON.stringify(before)}`;
      if (after.same_as_above) {
        assert.ok(seen.has(mine), `run ${run}: nothing identical above ${mine.slice(0, 200)}`);
        assert.equal(after.id, before.id);
        return;
      }
      if (before.id !== undefined) seen.add(mine);
      if (Array.isArray(before)) {
        assert.equal(after.length, before.length);
        before.forEach((item, i) => check(item, after[i], key, depth + 1));
        return;
      }
      assert.deepEqual(Object.keys(after), Object.keys(before).filter((name) => name in after), 'no new keys, same order');
      for (const [name, value] of Object.entries(before)) {
        if (name in after) check(value, after[name], name, depth + 1);
        else if (empty(value)) assert.ok(depth > 2, `run ${run}: ${name} dropped at depth ${depth}`);
        else assert.equal(value, `<p>${before.body}</p>`, `run ${run}: ${name} was dropped`);
      }
    };
    check(original, jsonOf(made), '', 0);
  }
  assert.ok(shortened > runs / 4, `only ${shortened} of ${runs} were shortened`);
});

test('random junk never throws and never gives back anything longer', () => {
  const rng = random(5);
  const junk = ['{', '}', '[', ']', '"', ':', ',', '\\', '\n', '\r', '`', '~', '#', '-', '(', ')', '<', '>', '&', ';', '|', "'", '$', ' ', 'a', '1', 'é', '🎉', 'error', 'npm test', 'bash -c '];
  const some = (n) => many(n, () => rng.pick(junk)).join('');
  for (let run = 0; run < 3_000; run++) {
    const text = some(rng.upTo(60)).repeat(1 + rng.upTo(600));
    for (const made of [bash(text, some(rng.upTo(12))), web(text), mcp(text), bash(text, 'npm test', some(9))]) {
      if (made) assert.ok(made.after < made.before);
    }
    assert.doesNotThrow(() => shorten({ tool: some(3), input: some(3), response: text }));
  }
});

// ---------------------------------------------------------------- the cases the review found

const passing = (i) => `✔ passing test number ${i} does the thing it says (0.1ms)`;

test('each single failure line in the middle of 900 passing lines is still there', () => {
  for (const failure of FAILURES.slice(0, 15)) {
    const lines = many(900, passing);
    lines[450] = failure;
    const made = bash(lines.join('\n'));
    assert.ok(made?.response.stdout.split('\n').includes(failure), failure);
  }
});

test('100 error lines: nothing is shortened, or every one is there', () => {
  const lines = many(900, (i) => (i % 9 === 0 ? `error: test_${i} expected 1 got 2` : `ok test ${i} passed quietly and with some padding text here`));
  const made = bash(lines.join('\n'));
  if (made) for (const line of lines.filter((l) => l.startsWith('error'))) assert.ok(made.response.stdout.includes(line), line);
});

test('a real node --test run with 10 of 400 tests failing loses none of them', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'compressly-shorten-'));
  await writeFile(join(folder, 'orders.test.mjs'), `import test from 'node:test';\nimport assert from 'node:assert';\n`
    + `for (let i = 0; i < 400; i++) test('case number ' + i + ' keeps the price', () => { assert.equal(i % 40, i % 40 === 7 ? -1 : i % 40, 'price for order ' + i + ' is wrong'); });\n`);
  let stdout;
  try {
    execFileSync(process.execPath, ['--test', '--test-reporter=spec', 'orders.test.mjs'], { cwd: folder, env: { PATH: process.env.PATH }, encoding: 'utf8', stdio: 'pipe' });
  } catch (failed) {
    stdout = failed.stdout;
  }
  await rm(folder, { recursive: true });
  assert.ok(stdout.length > 12_000);
  const made = bash(stdout, 'node --test');
  if (!made) return;
  const failing = stdout.split('\n').filter((line) => /price for order \d+ is wrong|✖ case number/.test(line));
  assert.ok(failing.length >= 20);
  for (const line of failing) assert.ok(made.response.stdout.includes(line), line);
});

test('Windows line ends do not blank a log', () => {
  const made = bash(many(600, (i) => `line ${i} value=${i * 7} compiled module successfully`).join('\r\n'), 'dotnet build');
  assert.match(made.response.stdout, /\nline 0 value=0 compiled module successfully\nline 1 /);
});

test('lines that only look like a total do not stop a log being shortened', () => {
  assert.ok(bash(many(2_000, (i) => `test ${i} ok`).join('\n')));
});

test('a redraw that says something failed is not collapsed away', () => {
  const lines = many(900, passing);
  lines[450] = 'step 1/3 error: disk full\rstep 3/3 done 100%';
  lines[451] = 'the real message\rdownloading 100%';
  const made = bash(lines.join('\n'));
  assert.ok(made.response.stdout.includes(lines[450]));
  assert.ok(made.response.stdout.includes(lines[451]));
});

const LEFT_ALONE = ['cat app.py', 'curl -s https://raw.githubusercontent.com/o/r/main/app.py', 'curl -s file:///srv/app.py', 'wget -qO- https://example.com/app.py',
  'bash -lc "cat app.py"', "sh -ec 'cat app.py'", 'perl -ne "print" app.py', 'python3 -Ic "print(open(1).read())"', "node -pe \"require('fs').readFileSync('app.py','utf8')\"",
  'docker compose exec web cat app.py', 'docker compose run --rm web cat app.py', 'docker compose config', 'docker compose logs', 'docker logs api', 'docker exec web cat app.py',
  'uv run cat app.py', 'poetry run cat app.py', 'bundle exec cat app.py', 'npm exec -- cat app.py', 'npx prettier app.js', 'terraform show', 'terraform plan',
  'python3 scripts/dump_schema.py', './latest.sh', 'node scripts/report.js', 'bash deploy.sh', 'git -C sub show HEAD:app.py', 'gh pr diff 1', 'journalctl -u api', 'kubectl logs api-1',
  'npm test | grep FAIL', 'npm test && cat coverage.txt', 'npm ls', 'npm view react', 'yarn info test-lib', 'npm audit --json', 'cargo metadata', 'go doc net/http', 'pip list',
  'python -m pip list', 'eslint --print-config x.js', 'jest --listTests', 'make -n', 'echo $(cat app.py) && npm test', 'npm test <<EOF\nx\nEOF', 'xargs npm test', 'echo "never closed', 'head -50 build.log', 'echo done', ''];
const SHORTENED = ['npm test', 'npm run build', 'npm ci', 'pnpm run lint:fix', 'yarn', 'yarn build', 'bun test', 'npx -y vitest run', 'node --test test/a.test.js 2>/dev/null', 'pytest -q',
  'python -m pytest', 'python3 -m pip install -r requirements.txt', 'cargo +nightly build --release', 'go test ./...', 'make -j8', './gradlew assemble', 'mvn clean install', 'dotnet test',
  'docker build .', 'docker compose -f ci.yml up -d', 'docker exec -e CI=1 web npm test', 'terraform init', 'apt-get install -y jq', 'brew upgrade', 'uv run pytest', 'bundle exec rspec',
  'bash -lc "cd app && npm test"', 'bash build.sh', './run-tests.sh', 'python3 scripts/run_tests.py', 'sudo timeout 300 env CI=1 npm test', 'cd app && npm test 2>&1 | tail -400',
  'export CI=1; set -e; mkdir -p out && npm test > /dev/stdout || true', 'npm test # then commit'];

test('only what is surely a build, test or install log is shortened', () => {
  const log = many(700, (i) => `def function_${i}(a, b): return a + b + ${i}`).join('\n');
  for (const command of LEFT_ALONE) assert.equal(bash(log, command), null, command);
  for (const command of SHORTENED) assert.ok(bash(log, command), command);
});

test('a result that is not ours to touch is left alone', () => {
  const response = { stdout: many(900, passing).join('\n'), stderr: '' };
  for (const more of [{ persistedOutputPath: '/x' }, { backgroundTaskId: 'b' }, { interrupted: true }, { isImage: true }]) {
    assert.equal(shorten({ tool: 'Bash', input: { command: 'npm test' }, response: { ...response, ...more } }), null);
  }
  assert.equal(bash(`${response.stdout}\n${FULL_COPY}`), null);
  assert.equal(bash(`${response.stdout}\n[... 3 lines left out: 1-3 ...]`), null, 'its marks could not be told from ours');
  assert.equal(bash('x'.repeat(100_000)), null, 'one huge line cannot be shown in part');
  for (const bad of [undefined, {}, { tool: 'Bash' }, { tool: 'Bash', response: null }, { tool: 'WebFetch', response: 4 }, { tool: 'mcp__a__b', response: {} }, { tool: 'Read', response: 'x'.repeat(20_000) }]) {
    assert.equal(shorten(bad), null);
  }
  assert.equal(fullText(), '');
});

const filler = many(500, (i) => `Sentence ${i} explains something useful about the library in detail.`).join('\n');

test('two functions that share a body in one code block are both there, or the whole block is marked', () => {
  const body = '    const connection = await pool.connect({ timeout: 30_000, retries: 5 });\n    await connection.query("BEGIN ISOLATION LEVEL SERIALIZABLE");';
  const sample = `\`\`\`js\nasync function debit() {\n\n${body}\n\n}\n\nasync function credit() {\n\n${body}\n\n}\n\`\`\``;
  assert.ok(web(`# Example\n\n${sample}\n${filler}\n${filler}`).response.result.includes(sample));
  const late = web(`${filler}\n${filler}\n${sample}\n`);
  assert.ok(!late.response.result.includes('async function'));
  assert.match(late.response.result, /lines left out: \d+-\d+/);
});

test('prose that mentions <script> keeps what follows it, and repeated blocks are not dropped', () => {
  const warning = 'IMPORTANT: never put your secret key in the browser.';
  const made = web(`Intro.\nUse the <script> tag to load it.\n${warning}\n${filler}\nEnd with </script>.\n${filler}\n${filler}`);
  assert.ok(made.response.result.includes(warning));
  const params = '- `force` (boolean): overwrite existing data without asking. Default false.';
  const twice = web(`# deleteUser\n\n${params}\n\n# deleteDatabase\n\n${params}\n\n${filler}\n${filler}\n${filler}`);
  assert.equal(twice.response.result.split(params).length - 1, 2);
});

test('a menu leaves a numbered mark, unless the page is mostly links', () => {
  const menu = many(37, (i) => `- [Link ${i}](/page/${i})`);
  const made = web(['# Guide', ...menu, filler, filler].join('\n'));
  assert.ok(made.response.result.split('\n').includes('[... 37 lines of links left out: 2-38 ...]'));
  const index = web([...many(900, (i) => `- [A long descriptive title for entry ${i}](/entry/${i})`), 'The end.'].join('\n'));
  assert.ok(index.response.result.includes('entry 3](/entry/3)') && !index.response.result.includes('of links left out'));
  assert.equal(typeof web(filler + filler + filler).response.result, 'string');
});

const rows = (count, row) => many(count, row);
const padding = rows(40, (i) => ({ id: 1000 + i, body: 'z'.repeat(2_500) }));

test('same_as_above needs identical originals under the same name', () => {
  const head = 'H'.repeat(1_000);
  const revisions = [{ id: 5, v: 1, body: `${head}approve the payment of 100${'.'.repeat(1_500)}` }, { id: 5, v: 1, body: `${head}REJECT  the payment of 100${'.'.repeat(1_500)}` }, ...padding];
  assert.equal(jsonOf(mcp({ revisions })).revisions[1].same_as_above, undefined);
  const made = jsonOf(mcp({ users: [{ id: 1, name: 'sam', deleted_at: null, roles: [] }, ...padding], invoices: [{ id: 1, name: 'sam', deleted_at: null }, ...padding] }));
  assert.equal(made.invoices[0].same_as_above, undefined);
});

test('a contract in HTML beside the word "Contract" stays, and a true copy goes', () => {
  const html = `<h1>Full contract</h1>${'<p>clause</p>'.repeat(200)}`;
  const kept = jsonOf(mcp({ rows: rows(30, (i) => ({ id: i, html, text: 'Contract' })) }));
  assert.ok(kept.rows.every((row) => row.html.startsWith('<h1>Full contract</h1>') && row.html.includes('characters left out')));
  const words = 'The price is 5 &amp; the term is one year. '.repeat(30);
  const made = jsonOf(mcp({ rows: rows(30, (i) => ({ id: i, body: words.replaceAll('&amp;', '&'), body_html: `<p><b>${words}</b></p>` })) }));
  assert.ok(!('body_html' in made.rows[0]));
});

test('empty answers near the top are kept, long texts keep their end, and a doubled key is left alone', () => {
  const made = jsonOf(mcp({ results: [], errors: [], next_cursor: null, has_more: false, log: rows(30, (i) => ({ id: i, body: `${'Dear all, '.repeat(300)}P.S. cancel the order ${i}` })) }, 'mcp__mail__get_messages'));
  assert.deepEqual(Object.keys(made), ['results', 'errors', 'next_cursor', 'has_more', 'log']);
  assert.ok(made.log[3].body.endsWith('P.S. cancel the order 3'));
  assert.equal(mcp(`{"a":1,"a":2,"l":[${Array(900).fill('{"x":null,"y":""}').join(',')}]}`), null);
  for (const bad of ['{"id":9007199254740993}', '{"ratio":1e400}', '{"__proto__":{}}']) {
    assert.equal(mcp(`{"big":${bad},"rows":${JSON.stringify(padding)}}`), null, bad);
  }
  assert.equal(mcp(padding, 'mcp__fs__read_file'), null);
  assert.equal(shorten({ tool: 'mcp__s__list', response: 'not json '.repeat(2_000) }), null);
});

test('shortenLogged answers with the characters left, or null', () => {
  const text = many(900, passing).join('\n');
  assert.ok(shortenLogged({ tool: 'Bash', input: { command: 'npm test' }, text }) < 12_000);
  assert.equal(shortenLogged({ tool: 'Bash', input: { command: 'cat a' }, text }), null);
  assert.ok(shortenLogged({ tool: 'WebFetch', text: filler + filler + filler }) > 0);
  assert.ok(shortenLogged({ tool: 'mcp__a__list', text: JSON.stringify(padding) }) > 0);
  assert.equal(shortenLogged({ tool: 'Bash', text: 4 }), null);
});

// ---------------------------------------------------------------- speed

test('200 KB and hostile spacing take under 100 ms each', () => {
  const N = 200_000;
  const pad = 'filler sentence here\n'.repeat(700);
  const lines = {
    spaces: `accept all${' '.repeat(N)}x`, u2028: `we use cookies${' '.repeat(N)}\u2028x`, image: '!['.repeat(N / 2), tag: `<a ${'/'.repeat(N)}`, link: `- [a](x)${' '.repeat(N)}y`,
    open: '['.repeat(N), fence: '```'.repeat(N / 3), heading: `# a${' '.repeat(N)}b`, digits: '1'.repeat(N), exit: `exit${' '.repeat(N)}`, marks: '[... 1'.repeat(N / 6), escapes: `"${'\\"'.repeat(N / 2)}"`, tags: '<p'.repeat(N / 2), entity: '&#x'.repeat(N / 3),
  };
  const cases = Object.entries(lines).flatMap(([name, line]) => [
    [`page ${name}`, () => web(`${pad}${line}\n${pad}`)],
    [`log ${name}`, () => bash(`${pad}${line}\n${pad}`)],
    [`data ${name}`, () => mcp(rows(4, (i) => ({ id: i, text: line.slice(0, N / 4), body_html: line.slice(0, N / 4), body: 'x' })))],
  ]);
  let deep = `"${'z'.repeat(N)}"`;
  for (let i = 0; i < 3_000; i++) deep = `{"id":${i},"e":null,"c":${deep}}`;
  cases.push(['a 200 KB log', () => bash(many(4_000, passing).join('\n'))], ['a long menu that stays', () => web('- [a](b)\n'.repeat(N / 9))],
    ['ids nested 3,000 deep', () => mcp(deep)], ['a command of many words', () => bash(pad, `npm test ${'a '.repeat(N)}`)], ['many redraws', () => bash(`${pad}${'1%\r'.repeat(N / 3)}done\n`)]);
  for (const [name, run] of cases) {
    const started = process.hrtime.bigint();
    run();
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 100, `${name}: ${ms.toFixed(0)} ms`);
  }
});
