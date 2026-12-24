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
  assert.equal(Number(/which was ([\d,]+) characters\./.exec(note)[1].replaceAll(',', '')), made.before);
  assert.equal(made.after, note.length);
  assert.ok(made.after <= made.before * 0.75);
  assert.ok(note.includes(FULL_COPY) && note.includes('anything left out') && !/Nothing was lost/i.test(note));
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

test('thousands of logs: every line is there word for word or inside a numbered mark, and only lines of an often repeated kind are marked', () => {
  const rng = random(7);
  let shortened = 0;
  const runs = 3_000;
  for (let run = 0; run < runs; run++) {
    const end = rng.pick(['\n', '\r\n']);
    const failureRate = rng.pick([0, 0.002, 0.01, 0.05]);
    const oneOffs = new Set(); // lines no other line resembles, and kinds seen at most 7 times
    const word = () => many(4 + rng.upTo(5), () => 'bcdfghjklmnpqrstvxz'[rng.upTo(19)]).join('');
    const oneOff = (line) => {
      oneOffs.add(line);
      return line;
    };
    const stream = (size) => {
      let rare = 0;
      return many(size, (i) => (rng.chance(failureRate) ? rng.pick(FAILURES)
        : rng.chance(0.01) ? rng.pick(TOTALS)
          : rng.chance(0.01) ? `fetching 10%\rfetching 55%\rfetching 100% of pack ${i}`
            : rng.chance(0.01) ? oneOff(`${word()} ${word()} ${word()} ${word()}`)
              : rng.chance(0.01) && rare < 7 ? oneOff(`restored the old ledger ${++rare} from tape`)
                : PLAIN[rng.chance(0.02) ? rng.upTo(PLAIN.length) : rng.upTo(3)](i)));
    };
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
      if (FAILURES.includes(line) || TOTALS.includes(line) || oneOffs.has(line)) assert.ok(lines.has(line), `run ${run} lost: ${line}`);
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

const empty = (v) => v === null || v === '';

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

// ---------------------------------------------------------------- real tool output

/**
 * Puts each informative block well apart among ordinary lines, shortens, and checks that the
 * blocks are all there word for word while most of the ordinary lines are gone.
 */
function keepsWhatMatters(command, ordinary, blocks, { stream = 'stdout' } = {}) {
  const lines = many(1_200, ordinary);
  blocks.forEach((block, i) => lines.splice(60 + i * Math.floor(1_000 / blocks.length), 0, ...block));
  const text = lines.join('\n');
  const made = stream === 'stdout' ? bash(text, command) : bash('', command, text);
  assert.ok(made, `${command}: not shortened`);
  const sent = new Set(made.response[stream].split('\n'));
  for (const line of blocks.flat()) assert.ok(sent.has(line), `${command} lost: ${JSON.stringify(line)}`);
  const usual = new Set(many(1_200, ordinary));
  const passed = made.response[stream].split('\n').filter((line) => usual.has(line)).length;
  assert.ok(passed < 400, `${command}: ${passed} of 1200 ordinary lines were kept`);
}

test('Kotlin warnings and errors from a gradle build that exits 0 are all there', () => {
  keepsWhatMatters('./gradlew assembleDebug', (i) => `> Task :feature${i}:compileDebugKotlin`, [
    many(12, (i) => `w: file:///home/me/app/src/main/kotlin/Screen.kt:${20 + i}:9 Variable 'total' is never used`),
    ...many(12, (i) => [`e: file:///home/me/app/src/main/kotlin/Cart.kt:${40 + i}:17 Unresolved reference 'price'.`]),
    many(9, (i) => `e: Could not load module number ${i + 1}`),
  ]);
});

test('go vet findings are all there', () => {
  keepsWhatMatters('go vet ./...', (i) => `go: downloading github.com/acme/module${i} v1.${i}.0`, [
    ['# github.com/acme/shop/internal/store', ...many(10, (i) => `vet: internal/store/store.go:${44 + i}:2: declared and not used: total${i}`)],
    ...many(9, (i) => [`internal/api/server.go:${i + 3}:6: possible misuse of reflect.SliceHeader`]),
  ]);
});

test('a jest toEqual diff keeps every line, with where it happened', () => {
  const failure = (i) => [`  ● Cart › totals basket ${i}`, '', '    expect(received).toEqual(expected) // deep equality', '',
    '    - Expected  - 1', '    + Received  + 1', '', '      Object {', '        "currency": "EUR",', `    -   "total": ${40 + i},`,
    `    +   "total": ${39 + i},`, '      }', '', `      at Object.toEqual (src/cart.test.js:${12 + i}:19)`, ''];
  keepsWhatMatters('npx jest', (i) => `PASS src/orders/module${i}.test.js`, many(9, failure));
});

test('go test -v keeps what t.Log said, down to its indented continuation lines', () => {
  keepsWhatMatters('go test -v ./...', (i) => (i % 2 ? `=== RUN   TestOrderTotal${i}` : `--- PASS: TestOrderTotal${i} (0.00s)`), [
    ...many(10, (i) => [`=== RUN   TestRetry${i}`, `    retry_test.go:${31 + i}: gateway answered slowly, trying again`, '        using the backup gateway', `--- PASS: TestRetry${i} (1.20s)`]),
    ['--- FAIL: TestRefund (0.00s)', '    refund_test.go:9: want 5', '        but the ledger holds 4', 'FAIL'],
  ]);
});

test('pytest -s keeps the failure report and the odd printed line among thousands of alike ones', () => {
  keepsWhatMatters('pytest -s', (i) => `processing order ${i} for customer ${i * 3}`, [
    ['the price cache was cold so every total was rebuilt'],
    ['_______________________________ test_total _______________________________', '', '    def test_total():', '>       assert total() == 4', 'E       assert 3 == 4', '', 'tests/test_cart.py:5: AssertionError'],
    ['----------------------------- Captured stdout call -----------------------------', ...many(12, (i) => `processing order ${i} for customer 0`), '=========================== short test summary info ============================'],
  ]);
});

test('a Python traceback keeps all ten frames and the name of the error', () => {
  const frames = many(10, (i) => [`  File "/app/shop/layer${i}.py", line ${10 + i}, in step${i}`, `    return step${i + 1}(cart)`]).flat();
  keepsWhatMatters('python -m pytest', (i) => `tests/test_shop.py::test_case${i} PASSED`, [
    ['Traceback (most recent call last):', ...frames, 'shop.OutOfStock: 3'],
  ]);
});

test('every kind of complaint in a build is kept, however often it repeats', () => {
  const complaints = ['undefined: total', 'price declared and not used', 'too many arguments in call', 'open config: no such file or directory', 'DATA RACE',
    'multiple definition of `main`', 'invalid escape in string', 'Unhandled rejection', 'unresolved import', 'peer dependency not met', 'warning: chunk is large',
    '❌ type check', '⨯ Unexpected token', 'src/cart.ts(12,5): TS2322', 'src/cart.ts:12 is wrong', 'npm WARN using --force'];
  keepsWhatMatters('npm run build', (i) => `dist/assets/chunk-${i}.js   ${i}.34 kB │ gzip: ${i}.56 kB`,
    complaints.map((complaint) => many(9, (i) => `step ${i + 1}: ${complaint}`)));
});

test('docker build keeps failures that come with a step number and a time in front', () => {
  keepsWhatMatters('docker build .', (i) => `#5 sha256:${(i + 4096).toString(16)}ab12 10.49MB / 31.46MB ${i}.3s`, [
    ...many(10, (i) => [`#8 9.${i} E   assert ${i} == 4`]),
    ['#8 9.1 Traceback (most recent call last):', ...many(9, (i) => `#8 9.2   File "/app/step.py", line ${i + 1}, in load`), '#8 9.3 RuntimeError: no database'],
    ['#9 ERROR: process "/bin/sh -c pytest" did not complete successfully: exit code: 1'],
  ], { stream: 'stderr' });
});

test('a changed state, a zero count or a server error is not folded into the ordinary lines', () => {
  const odd = ['GET /api/items 500 9ms', 'job 7 state: STUCK', 'imported 0 records from the feed', 'worker 4 is degraded', 'sync result: TIMED_OUT'];
  for (const [ordinary, line] of [[(i) => `GET /api/items 200 ${i + 1}ms`, odd[0]], [(i) => `job ${i + 1} state: DONE`, odd[1]], [(i) => `imported ${i + 1} records from the feed`, odd[2]],
    [(i) => `worker ${i + 1} is healthy`, odd[3]], [(i) => `sync result: ALL_GOOD`, odd[4]]]) {
    keepsWhatMatters('npm test', ordinary, [[line]]);
  }
});

test('a redraw is collapsed only when all it drew before was progress', () => {
  const lines = many(900, passing);
  lines[450] = 'WARNING: skipped 3/40 migrations\rDone';
  lines[500] = 'rows lost 12\r100%';
  lines[550] = 'Receiving objects:  45% (450/1000), 1.2 MiB | 500 KiB/s\rReceiving objects: 100% (1000/1000), 5.0 MiB | 1.1 MiB/s, done.';
  lines[600] = '⠋ ████░░░░ 4.5/10.5 MB 5.2 MB/s eta 0:00:02\r⠙ ████████ 10.5/10.5 MB';
  const sent = bash(lines.join('\n')).response.stdout.split('\n');
  assert.ok(sent.includes(lines[450]) && sent.includes(lines[500]));
  assert.ok(sent.includes('Receiving objects: 100% (1000/1000), 5.0 MiB | 1.1 MiB/s, done.'));
  assert.ok(sent.includes('⠙ ████████ 10.5/10.5 MB'));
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
  'python -m pip list', 'eslint --print-config x.js', 'jest --listTests', 'make -n', 'echo $(cat app.py) && npm test', 'npm test <<EOF\nx\nEOF', 'xargs npm test', 'echo "never closed', 'head -50 build.log', 'echo done', '',
  // an option's value read as the subcommand
  'npm --prefix build run dump-db', 'yarn --cwd build export-data', 'pnpm --filter test run seed-dump', 'npm run -w test seed', 'docker --context build ps',
  // these print the environment
  'set && npm test', 'export && npm test', 'export -p; npm test', 'env; npm test', 'sudo env && npm test', 'set -o && npm test',
  // output made to be read, or for another program
  'python3 -mjson.tool test.json', 'eslint --format=json .', 'eslint -f json .', 'eslint -fjson .', 'mocha --reporter junit', 'vitest run --reporter=tap', 'pytest --junitxml=out.xml', 'semgrep-test.sh --sarif', 'go test -json ./...',
  'make print-config', 'make db-export', 'gradle properties', './gradlew app:dependencies', 'mvn help:effective-pom', 'cmake -E cat CMakeLists.txt', 'cmake -L .', 'xcodebuild -showBuildSettings',
  'node show-test-data.js', 'node build-report.js', 'node export.js --test', 'node -r ./test-setup.js app.js', 'npm run test:list-users', 'vitest list',
  'pytest --co -q', 'pytest --fixtures', 'go test -list .', 'tox -l', 'tox config', 'ninja -t commands', 'make logs', 'bash ci.sh --dump', 'pip install --report - x', 'docker buildx imagetools inspect --raw img'];
const SHORTENED = ['npm test', 'npm run build', 'npm ci', 'pnpm run lint:fix', 'yarn', 'yarn build', 'bun test', 'npx -y vitest run', 'node --test test/a.test.js 2>/dev/null', 'pytest -q',
  'python -m pytest', 'python3 -m pip install -r requirements.txt', 'cargo +nightly build --release', 'go test ./...', 'make -j8', './gradlew assemble', 'mvn clean install', 'dotnet test',
  'docker build .', 'docker compose -f ci.yml up -d', 'docker exec -e CI=1 web npm test', 'terraform init', 'apt-get install -y jq', 'brew upgrade', 'uv run pytest', 'bundle exec rspec',
  'bash -lc "cd app && npm test"', 'bash build.sh', './run-tests.sh', 'python3 scripts/run_tests.py', 'sudo timeout 300 env CI=1 npm test', 'cd app && npm test 2>&1 | tail -400',
  'export CI=1; set -e; mkdir -p out && npm test > /dev/stdout || true', 'npm test # then commit',
  'set -euo pipefail; npm test', './run-tests.sh --shard 2', 'npm --silent run build', 'npm --prefix=web run build', 'pnpm -r run test', 'python3 -u -m pytest -m slow', 'node --test --test-reporter spec', 'apt-get -qq update'];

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

test('an HTML copy goes only when its tags add nothing to the words', () => {
  const words = 'Ship the invoice on Friday and tell the customer. '.repeat(30);
  // The long field gets cut, so there is always a shortened result to look into.
  const only = (html, plain = words) => jsonOf(mcp({ rows: rows(30, (i) => ({ id: i, body: plain, body_html: html, long: 'z'.repeat(3_000) })) })).rows[0].body_html;
  assert.equal(only(`<div><p>Ship the invoice on <strong>Friday</strong><br/> and tell the customer. </p></div>${`<p>${words.slice(50)}</p>`}`), undefined);
  for (const [html, plain] of [
    [`<s>Ship Friday</s> Ship Monday ${words}`, `Ship Friday Ship Monday ${words}`], [`<input type="checkbox" checked> ${words}`, words],
    [`<action-text-attachment sgid="abc"></action-text-attachment> ${words}`, words], [`<p class="done">${words}</p>`, words], [`<!-- do not send --> ${words}`, words],
  ]) assert.ok(only(html, plain), html.slice(0, 40));
});

test('empty lists and objects are answers and stay, and null goes only deep inside a list record', () => {
  const made = jsonOf(mcp({ data: { repository: { issues: { nodes: [] } } }, settings: { security: { net: { allowedIps: [] } } }, one: { deep: { er: { closed_at: null } } },
    rows: rows(30, (i) => ({ id: i, meta: { inner: { labels: [], extra: {}, closed_at: null, note: '' } }, body: 'word '.repeat(500) })) }));
  assert.deepEqual(made.data.repository.issues.nodes, []);
  assert.deepEqual(made.settings.security.net.allowedIps, []);
  assert.deepEqual(made.one.deep.er, { closed_at: null });
  assert.deepEqual(made.rows[0].meta.inner, { labels: [], extra: {} });
});

test('JSON that would be written back differently is left alone', () => {
  const around = (part) => `{"part":${part},"rows":${JSON.stringify(padding)}}`;
  for (const part of ['1e-400', '1.50', '1E5', '-0', '{"b":1,"2":2}', '{"10":1,"9":2}']) assert.equal(mcp(around(part)), null, part);
  assert.ok(mcp(around('{"2":1,"10":2,"b":3,"ratio":1.5}')));
});

test('shortenLogged answers with the characters left, or null', () => {
  const text = many(900, passing).join('\n');
  assert.ok(shortenLogged({ tool: 'Bash', input: { command: 'npm test' }, text }) < 12_000);
  assert.equal(shortenLogged({ tool: 'Bash', input: { command: 'cat a' }, text }), null);
  assert.ok(shortenLogged({ tool: 'WebFetch', text: filler + filler + filler }) > 0);
  assert.ok(shortenLogged({ tool: 'mcp__a__list', text: JSON.stringify(padding) }) > 0);
  assert.equal(shortenLogged({ tool: 'Bash', text: 4 }), null);
});

test('ANSI colored failures, tab-indented details, HTTP 4xx/5xx, fractions and anomaly stems survive', () => {
  // Colored failures (semicolon SGR, colon SGR, C1 CSI), colored diffs, HTTP errors incl. trailing period, and tab indents.
  keepsWhatMatters('pytest', (i) => `\x1b[32mPASS\x1b[0m tests/case_${i}.py ok`, [
    many(10, (i) => `\x1b[31mE       assert ${i} == ${i + 1}\x1b[0m`),
    many(10, (i) => `\x1b[38:5:196mE       colon assert ${i} == ${i + 1}\x1b[0m`),
    many(10, (i) => `\x9b31mE       c1 assert ${i} == ${i + 1}\x9b0m`),
    many(10, (i) => `    \x1b[31m-   "total": ${i}\x1b[0m`),
    many(10, (i) => `\x1b[33mMakefile:${10 + i}: warning\x1b[0m`),
    many(10, (i) => `    error: failure ${i}\n\tdetail line ${i}`.split('\n')).flat(),
    many(10, (i) => `GET /api/orders/${i} 503 12ms`),
    many(10, (i) => `POST /api/pay/${i} 404.`),
  ]);
  // Fractions and rare anomaly stems stay distinct from competing repeated healthy lines.
  keepsWhatMatters('npm test', (i) => `batch ${i} completed 10/10 tasks`, [['batch 999 completed 0/10 tasks']]);
  keepsWhatMatters('npm test', (i) => `record ${i} is_healthy`, [['record 999 is_stale']]);
  // A 50-line log (>12 KB, under the roomiest 30+40 window) still shortens on tighter ROOM passes.
  const medium = many(50, (i) => `ok ${i} - ${'passing test output padding '.repeat(12)}`).join('\n');
  assert.ok(bash(medium, 'npm test'), '50-line log over 12 KB should still shorten');
  // Non-zero exitCode (number or numeric string) or truthy isError leaves the log untouched.
  const longLog = many(900, passing).join('\n');
  assert.equal(shorten({ tool: 'Bash', input: { command: 'npm test' }, response: { stdout: longLog, stderr: '', exitCode: 1 } }), null);
  assert.equal(shorten({ tool: 'Bash', input: { command: 'npm test' }, response: { stdout: longLog, stderr: '', exitCode: '1' } }), null);
  assert.equal(shorten({ tool: 'Bash', input: { command: 'npm test' }, response: { stdout: longLog, stderr: '', exitCode: 'err' } }), null);
  assert.equal(shorten({ tool: 'Bash', input: { command: 'npm test' }, response: { stdout: longLog, stderr: '', isError: true } }), null);
  assert.equal(shorten({ tool: 'Bash', input: { command: 'npm test' }, response: { stdout: longLog, stderr: '', isError: 'yes' } }), null);
  // Redraw-only shortening does not say "0 lines ... left out".
  const redrawOnly = `step 1 done\n${'downloading 10%\rdownloading 50%\r'.repeat(500)}downloading 100%\n`;
  const redrawn = bash(redrawOnly, 'npm install');
  assert.ok(redrawn && !/0 lines?/.test(redrawn.response.stdout), redrawn?.response.stdout.slice(0, 200));
});

test('command parser blocks quote escapes, file-reading pipes, process substitution and sneak flags', () => {
  const longLog = many(900, passing).join('\n');
  const blocked = [
    'echo "hello\\" && npm test',
    'npm test | tail -n 5000 /etc/passwd',
    'npm test | head -n 5000 /etc/hosts',
    'npm test | head -n 5 < /etc/passwd',
    'npm test | tail -n 5 0< /etc/passwd',
    'npm test | bundle exec head -n 5 < /etc/passwd',
    'npm test | uv run head -n 5 < /etc/passwd',
    'npm test | poetry run tail -n 5 < /etc/passwd',
    'npm test | docker exec ctr head -n 5 < /etc/passwd',
    'bash dump.sh -c "npm test"',
    'npm test >(/bin/cat)',
    'node --eval="console.log(1)" --test',
    'node --import=./dump.js --test',
    'docker compose --project-directory build logs',
    'npx jest cat big.txt',
    'make --just-print',
    'make --eval="x: ; @cat /etc/passwd" all',
    'make --ev="x: ; @cat /etc/passwd" all',
    'cmake -P script.cmake',
    'go test -exec "cat /etc/passwd" ./...',
    './gradlew -I init.gradle build',
    'pytest --setup-show',
  ];
  for (const command of blocked) assert.equal(bash(longLog, command), null, command);
  assert.ok(bash(longLog, 'npm test | head -n 5 < /dev/null'), '/dev/null stdin redirect stays allowed');
});

test('CommonMark inline backticks and tildes do not hijack WebFetch code fences', () => {
  const nav = Array.from({ length: 40 }, (_, i) => `- [Link ${i}](https://example.com/${i})`).join('\n');
  const body = Array.from({ length: 260 }, (_, i) => `Paragraph ${i} with enough ordinary prose to pass the page limit cleanly.`).join('\n');
  const page = `# Top\n\n\`\`\`inline code\`\`\`\n~~~inline tilde~~~\n\n${body}\n\n## After inline\n\n${nav}\n`;
  const made = web(page);
  assert.ok(made, 'inline backticks/tildes must not lock the rest of the page into an unclosed fence');
  assert.ok(made.response.result.includes('## After inline'), 'heading after inline backticks stays visible in outline');
});

test('MCP hardening: unicode __proto__, malformed HTML entities, versioned read tools and bare mcp__', () => {
  // Escaped __proto__ key is caught after decoding.
  assert.equal(mcp(`{"\\u005f_proto__":{},"rows":${JSON.stringify(padding)}}`), null);
  // Versioned read tool name still stays whole.
  assert.equal(mcp(padding, 'mcp__fs__read_file__v2'), null);
  // Bare "mcp__" with no server name is ignored.
  assert.equal(mcp(padding, 'mcp__'), null);
  // Malformed HTML entities never throw or silently drop differing HTML.
  const oddHtml = rows(30, (i) => ({ id: i, body: 'text '.repeat(60), body_html: `<p>&#abcd; &#x110000; ${'text '.repeat(60)}</p>`, long: 'z'.repeat(3_000) }));
  const made = jsonOf(mcp({ rows: oddHtml }));
  assert.ok(made.rows[0].body_html.includes('&#abcd;'));
  // A long field inside a record replaced by same_as_above does not falsely report long-text cuts.
  const shared = { id: 1, name: 'x', body: 'x'.repeat(2_000) };
  const deduped = mcp({ item: shared, rows: rows(30, () => ({ item: shared })) });
  assert.ok(deduped && deduped.response[0].text.includes('identical repeats') && !deduped.response[0].text.includes('the middle of long texts'));
});

// ---------------------------------------------------------------- speed

test('200 KB and hostile spacing take under 200 ms each', () => {
  const N = 200_000;
  const pad = 'filler sentence here\n'.repeat(700);
  const lines = {
    spaces: `accept all${' '.repeat(N)}x`, u2028: `we use cookies${' '.repeat(N)}\u2028x`, image: '!['.repeat(N / 2), tag: `<a ${'/'.repeat(N)}`, link: `- [a](x)${' '.repeat(N)}y`,
    returns: `${'\r'.repeat(N / 2)}x`, names: 'a.'.repeat(N / 2), places: 'a.b:'.repeat(N / 4), plus: ' +'.repeat(N / 2), docker: `#1${' '.repeat(N)}x`, quotes: `"'`.repeat(N / 2),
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
    assert.ok(ms < 200, `${name}: ${ms.toFixed(0)} ms`);
  }
});
