import test from 'node:test';
import assert from 'node:assert/strict';
import { FULL_COPY, fullText, shorten, shortenLogged } from '../src/shorten.js';

// ---------------------------------------------------------------- helpers

/** A test-run log of `count` lines, one of which fails at `failingAt` (1-based). */
function logLines(count, failingAt = 0) {
  const lines = [];
  for (let i = 1; i <= count; i++) {
    lines.push(i === failingAt ? 'ERROR: cannot find module ./src/missing.js' : `ok ${i} - test number ${i}`);
  }
  return lines;
}

function bashResponse(lines, stderr = '') {
  return { stdout: `${lines.join('\n')}\n`, stderr, interrupted: false, isImage: false, noOutputExpected: false };
}

const NOT_READING = { command: 'npm test 2>&1 | tail -400' };

function countFences(text) {
  let count = 0;
  let at = text.indexOf('```');
  while (at !== -1) {
    count++;
    at = text.indexOf('```', at + 3);
  }
  return count;
}

function gaps(text) {
  const found = [];
  const pattern = /\[\.\.\. ([\d,]+) lines left out: ([\d,]+)-([\d,]+) \.\.\.\]/g;
  let match = pattern.exec(text);
  while (match) {
    found.push({ count: Number(match[1].replaceAll(',', '')), from: Number(match[2].replaceAll(',', '')), to: Number(match[3].replaceAll(',', '')) });
    match = pattern.exec(text);
  }
  return found;
}

// ---------------------------------------------------------------- Bash: a log

test('a failure in the middle of a long log survives with its context, numbered as in the full copy', () => {
  const response = bashResponse(logLines(5000, 3000), 'npm error code 1\n');
  const out = shorten({ tool: 'Bash', input: NOT_READING, response });

  assert.equal(out.kind, 'log');
  const kept = out.response.stdout.split('\n');
  const at = kept.findIndex((line) => line.startsWith('ERROR: cannot find module'));
  assert.notEqual(at, -1, 'the failure itself is kept');
  assert.equal(kept[at - 2], 'ok 2998 - test number 2998');
  assert.equal(kept[at - 1], 'ok 2999 - test number 2999');
  assert.equal(kept[at + 1], 'ok 3001 - test number 3001');
  assert.equal(kept[at + 2], 'ok 3002 - test number 3002');

  // The number in the note has to be the line of the full copy, not of what we sent.
  const all = fullText({ tool: 'Bash', response });
  const full = all.split('\n');
  assert.equal(full[2999], 'ERROR: cannot find module ./src/missing.js');
  assert.equal(full[41], 'ok 42 - test number 42', 'line 42 of the full copy');

  const marks = gaps(out.response.stdout);
  assert.deepEqual(marks[0], { count: 2957, from: 41, to: 2997 });
  // stdout ends with a newline, so the empty line after the last one counts as line 5,001.
  assert.deepEqual(marks[1], { count: 1939, from: 3003, to: 4941 });
  // What the marker claims is missing must really be missing, and what it claims is kept must
  // really be there.
  assert.equal(full[marks[0].from - 1], 'ok 41 - test number 41');
  assert.ok(!kept.includes('ok 41 - test number 41'));
  assert.ok(kept.includes(`ok ${marks[0].to + 1} - test number ${marks[0].to + 1}`));
});

test('the first and last lines of a log survive, and small stderr stays as it was', () => {
  const lines = logLines(4000);
  lines[0] = 'first line of the run';
  lines[lines.length - 1] = 'last line of the run';
  const response = bashResponse(lines, 'npm error code 1\n');
  const out = shorten({ tool: 'Bash', input: { command: 'npm run build' }, response });

  const kept = out.response.stdout.split('\n');
  assert.equal(kept[1], 'first line of the run');
  assert.ok(kept.includes('last line of the run'));
  assert.equal(out.response.stderr, 'npm error code 1\n');
  assert.equal(out.after, fullText({ tool: 'Bash', response: out.response }).length);
  assert.equal(out.before, fullText({ tool: 'Bash', response }).length);
});

test('a huge stderr is shortened too, and the marker line keeps the numbering straight', () => {
  const lines = logLines(3000);
  const stderr = Array.from({ length: 3000 }, (_, i) => `warning ${i + 1}: something to tidy`);
  const response = { stdout: `${lines.join('\n')}\n`, stderr: `${stderr.join('\n')}\n` };
  const out = shorten({ tool: 'Bash', input: { command: 'npm run build' }, response });

  assert.ok(out.response.stderr.includes('[stderr]'), 'the marker says where stderr starts');
  const full = fullText({ tool: 'Bash', response }).split('\n');
  // Find a warning line we kept and check its number against the full copy.
  const kept = out.response.stderr.split('\n').find((line) => line.startsWith('warning ') && !line.startsWith('[...'));
  const number = Number(kept.split(' ')[1].replace(':', ''));
  assert.equal(full.find((line, i) => line === kept && i > 3000), kept);
  assert.equal(kept, `warning ${number}: something to tidy`);
});

test('commands that read files on purpose are left alone', () => {
  const response = bashResponse(logLines(3000, 1500));
  const commands = [
    'cat src/shorten.js',
    'cat src/shorten.js | head -20',
    "sed -n '1,20p' README.md",
    'git diff HEAD~1',
    'git show HEAD:src/shorten.js',
    'rg "FULL_COPY" src',
    "python3 - <<'PY'\nprint(open('a.txt').read())\nPY",
    'head -50 build.log',
    'sudo -E cat /var/log/syslog',
    'FOO=1 env cat notes.md',
    'grep -r tidy src | awk \'{print $2}\'',
    'echo "the quote never closes',
    'find . -name "*.js" | xargs wc -l',
    'ls -la src',
  ];
  for (const command of commands) {
    assert.equal(shorten({ tool: 'Bash', input: { command }, response }), null, command);
  }
  // A command we cannot see at all is the same as a command we cannot judge.
  assert.equal(shorten({ tool: 'Bash', input: {}, response }), null);
  assert.equal(shorten({ tool: 'Bash', input: { command: '   ' }, response }), null);
  assert.equal(shorten({ tool: 'Bash', input: null, response }), null);
});

test('a log trimmed at the end of a pipe, a build, and a download are shortened', () => {
  const response = bashResponse(logLines(3000, 1500));
  for (const command of [
    'npm test 2>&1 | tail -400',
    'npm run build',
    'curl -sS https://example.com/data.bin | head -60',
    'node --test test/slow.test.js 2>/dev/null',
    'sudo time env docker build .',
  ]) {
    assert.notEqual(shorten({ tool: 'Bash', input: { command }, response }), null, command);
  }
});

test('a small result, and one that can barely shrink, are left alone', () => {
  const tiny = bashResponse(['ok 1 - fine']);
  assert.equal(shorten({ tool: 'Bash', input: NOT_READING, response: tiny }), null);

  // 11,999 characters is under the line we draw.
  const justUnder = bashResponse(Array.from({ length: 1 }, () => 'x'.repeat(11_998)));
  assert.equal(shorten({ tool: 'Bash', input: NOT_READING, response: justUnder }), null);

  // 20 short lines of 600 characters: every line is kept anyway, so nothing goes away.
  const stubborn = bashResponse(Array.from({ length: 20 }, (_, i) => `step ${i} ${'y'.repeat(580)}`));
  assert.equal(shorten({ tool: 'Bash', input: NOT_READING, response: stubborn }), null);

  // A result that already points at a full copy is one we made: never shorten it again.
  const already = bashResponse(Array.from({ length: 3000 }, (_, i) => `${i} ${FULL_COPY}`));
  assert.equal(shorten({ tool: 'Bash', input: NOT_READING, response: already }), null);
});

test('a result Claude Code kept elsewhere, a picture, or an interrupted run is left alone', () => {
  const response = bashResponse(logLines(3000));
  const extra = [
    { persistedOutputPath: '/tmp/out.txt' },
    { backgroundTaskId: 'bg-1' },
    { interrupted: true },
    { isImage: true },
  ];
  for (const shape of extra) {
    assert.equal(shorten({ tool: 'Bash', input: NOT_READING, response: { ...response, ...shape } }), null, JSON.stringify(shape));
  }
});

test('a progress bar redrawn with carriage returns is read once, not a thousand times', () => {
  const bar = Array.from({ length: 4000 }, (_, i) => `downloading ${i}%\r`).join('');
  const response = { stdout: `${bar}downloading 100% done\n`, stderr: '' };
  const out = shorten({ tool: 'Bash', input: { command: 'curl -sS -o out.bin https://example.com/big.bin' }, response });
  assert.ok(out);
  assert.ok(out.response.stdout.includes('downloading 100% done'));
  assert.ok(!out.response.stdout.includes('downloading 12%\r'));
});

// ---------------------------------------------------------------- shape and safety

test('the response keeps every key and its type, and the input is never changed', () => {
  const lines = logLines(3000, 1500);
  const response = {
    stdout: `${lines.join('\n')}\n`,
    stderr: '',
    interrupted: false,
    isImage: false,
    noOutputExpected: false,
    returnCodeInterpretation: { code: 1 },
    counts: [1, 2, 3],
  };
  const input = { command: 'npm run build', timeout: 120_000 };
  const before = JSON.stringify({ response, input });
  const out = shorten({ tool: 'Bash', input, response });

  assert.deepEqual(Object.keys(out.response), Object.keys(response));
  assert.equal(typeof out.response.stdout, 'string');
  assert.equal(typeof out.response.stderr, 'string');
  assert.equal(out.response.interrupted, false);
  assert.deepEqual(out.response.counts, [1, 2, 3]);
  assert.equal(JSON.stringify({ response, input }), before, 'the caller keeps its own objects');
  // One plain first line, and it carries the placeholder the hook replaces with the real path.
  const first = out.response.stdout.split('\n')[0];
  assert.ok(first.startsWith('[Compressly shortened this result from '));
  assert.ok(first.endsWith('Read the part you need from there. The line numbers below count lines in the full copy.]'));
  assert.equal(first.split(FULL_COPY).length, 2);
  assert.equal(out.response.stdout.split('\n').filter((line) => line.includes(FULL_COPY)).length, 1);
  assert.equal(typeof out.before, 'number');
  assert.ok(out.after <= out.before * 0.75);
});

test('wrong shapes give null and never throw', () => {
  const cases = [
    undefined,
    {},
    { tool: 'Bash' },
    { tool: 'Bash', response: null },
    { tool: 'Bash', response: 42 },
    { tool: 'Bash', response: 'a long string but not a Bash result' },
    { tool: 'Bash', response: { stdout: 5, stderr: '' } },
    { tool: 'Bash', response: { stdout: 'x'.repeat(20_000) } },
    { tool: 'Bash', response: [] },
    { tool: 'WebFetch', response: { url: 'https://example.com' } },
    { tool: 'WebFetch', response: 42 },
    { tool: 'WebFetch', response: ['a', 'b'] },
    { tool: 'mcp__some__thing', response: {} },
    { tool: 'mcp__some__thing', response: [1, 2, 3] },
    { tool: 'mcp__some__thing', response: null },
    { tool: 'Read', response: 'x'.repeat(20_000) },
    { tool: 'Task', response: 'x'.repeat(20_000) },
    { tool: '', response: 'x'.repeat(20_000) },
    { tool: 42, response: 'x'.repeat(20_000) },
  ];
  for (const shape of cases) {
    assert.equal(shorten(shape), null, JSON.stringify(shape)?.slice(0, 60));
  }
  assert.equal(fullText(), '');
  assert.equal(fullText({ tool: 'Bash', response: null }), '');
  assert.equal(fullText({ tool: 'WebFetch', response: { url: 'x' } }), '');
  assert.equal(fullText({ tool: 'mcp__a__b', response: [{ type: 'image' }] }), '');
  assert.equal(fullText({ tool: 1, response: 'text' }), '');
});

// ---------------------------------------------------------------- WebFetch: a page

function pageLines() {
  const paragraph = 'An ordinary paragraph of documentation that explains one thing at some length, so the page carries real content.';
  const lines = ['# Install'];
  for (let i = 0; i < 40; i++) lines.push(`${paragraph} Part ${i}.`);
  lines.push('## Example', '```js', 'const a = 1;');
  for (let i = 0; i < 600; i++) lines.push(`const value${i} = ${i};`);
  lines.push('```', '', '## After the fence', 'The paragraph that follows the example.');
  return lines;
}

test('a page cut inside an open code fence is closed, and its outline numbers the full copy', () => {
  const lines = pageLines();
  const text = lines.join('\n');
  assert.ok(text.length > 16_000, 'the page is long enough to need a cut');
  const response = { url: 'https://example.com/docs', code: 200, bytes: text.length, result: text };
  const out = shorten({ tool: 'WebFetch', input: { url: 'https://example.com/docs' }, response });

  assert.equal(out.kind, 'page');
  assert.equal(out.response.url, 'https://example.com/docs');
  assert.equal(out.response.code, 200);

  const result = out.response.result;
  // The cut lands inside the fence, so the fence has to be closed or the rest reads as prose.
  assert.equal(countFences(result) % 2, 0, 'every fence is closed');
  assert.ok(result.includes('```'), 'the fence we cut through is closed');

  // The outline points at real lines of the full copy.
  const full = fullText({ tool: 'WebFetch', response }).split('\n');
  const row = result.split('\n').find((line) => line.trim().endsWith('## After the fence'));
  assert.ok(row, 'the heading after the cut is listed');
  const number = Number(row.trim().split(/\s+/)[0].replaceAll(',', ''));
  assert.equal(full[number - 1], '## After the fence');
  // The heading is not in what we sent, or the outline would be pointless.
  assert.ok(!result.slice(0, result.indexOf('characters left out')).includes('## After the fence'));
});

test('a page that is mostly menu, cookies and repeated blocks is cleaned up', () => {
  const menu = Array.from({ length: 10 }, (_, i) => `- [Menu item ${i}](/menu/${i})`).join('\n');
  const paragraph = 'The real content of the page, written in sentences a person would read out loud.';
  const text = [
    'Skip to main content',
    'This site uses cookies to improve your experience. Accept all',
    menu,
    '',
    paragraph,
    paragraph,
    paragraph,
    '',
    '![a picture](/pic.png)',
    '<script>window.dataLayer = []</script>',
    paragraph,
    '',
    paragraph,
    '<div>',
    paragraph,
  ].join('\n').concat('\n').repeat(60);

  const out = shorten({ tool: 'WebFetch', input: { url: 'https://example.com' }, response: { result: text } });
  assert.ok(out);
  const result = out.response.result;
  assert.ok(!result.includes('Skip to main content'));
  assert.ok(!result.includes('cookies'), 'the cookie line is chrome');
  assert.ok(!result.includes('[Menu item 7]'), 'a run of menu links is not content');
  assert.ok(!result.includes('<script>'));
  assert.ok(!result.includes('![a picture]'));
  assert.ok(result.includes('The real content of the page'));
});

test('a code sample that mentions a tag must not swallow the rest of the page', () => {
  const paragraph = 'A paragraph of documentation that explains one thing in a few sentences, so there is content.';
  const text = [
    '# Styling',
    'Use a style block in your page:',
    '```html',
    '<style type="text/css">',
    paragraph,
    '```',
    'After the sample, the documentation carries on:',
    ...Array.from({ length: 400 }, () => paragraph),
  ].join('\n');

  const out = shorten({ tool: 'WebFetch', input: {}, response: { result: text } });
  assert.ok(out);
  assert.ok(out.response.result.includes('<style type="text/css">'), 'the sample is still there');
  assert.ok(out.response.result.includes('After the sample, the documentation carries on:'));
});

test('a page that cannot shrink is left alone, and a plain string keeps being a plain string', () => {
  const short = { result: 'x'.repeat(11_000) };
  assert.equal(shorten({ tool: 'WebFetch', input: {}, response: short }), null);

  const lines = pageLines();
  const asString = shorten({ tool: 'WebFetch', input: {}, response: lines.join('\n') });
  assert.equal(typeof asString.response, 'string');
  assert.ok(asString.response.length > 0);

  // The page text we send is the same text the outline counts against.
  assert.equal(asString.before, lines.join('\n').length);
});

// ---------------------------------------------------------------- MCP: a list of records

function trackerResponse() {
  const people = Array.from({ length: 6 }, (_, i) => ({
    id: `person-${i}`,
    name: `Person ${i}`,
    email: `person${i}@example.com`,
    avatar_url: `https://example.com/avatar/${i}.png`,
    created_at: '2024-01-01T00:00:00Z',
  }));
  const cards = Array.from({ length: 20 }, (_, i) => ({
    id: 900 + i,
    number: i + 1,
    title: `Card number ${i}`,
    status: i % 2 === 0 ? 'open' : 'closed',
    description: `A description of card ${i}. `.repeat(40),
    description_html: `<p>${`A description of card ${i}. `.repeat(40)}</p>`,
    assignees: people,
    tags: [],
    closed_at: null,
    urgent: i % 2 === 1,
    points: i,
  }));
  return JSON.stringify({ data: cards, next_page: 'cursor-abc', total: 20 }, null, 2);
}

test('MCP output still parses after the note, and ids, cursors, numbers and booleans survive', () => {
  const text = trackerResponse();
  const out = shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: text });

  assert.equal(out.kind, 'data');
  const lines = out.response.split('\n');
  assert.ok(lines[0].startsWith('[Compressly shortened this result from '));
  assert.ok(lines[0].includes('Empty fields (null, "", [] or {}) were left out.'));

  const parsed = JSON.parse(lines.slice(1).join('\n'));
  assert.equal(parsed.next_page, 'cursor-abc');
  assert.equal(parsed.total, 20);
  assert.equal(parsed.data.length, 20);
  assert.equal(parsed.data[0].id, 900);
  assert.equal(typeof parsed.data[0].number, 'number');
  assert.equal(parsed.data[1].urgent, true);
  assert.equal(parsed.data[0].points, 0, 'a zero is not an empty field');
  assert.equal(parsed.data[0].created_at, undefined);
  assert.ok(!('tags' in parsed.data[0]), 'an empty list goes');
  assert.ok(!('closed_at' in parsed.data[0]), 'a null goes');
  assert.ok(!('description_html' in parsed.data[0]), 'the HTML twin of a plain field goes');
  assert.ok(parsed.data[0].description.startsWith('A description of card 0.'));

  // The same person, appearing again, points at the copy above instead of repeating itself.
  assert.equal(parsed.data[1].assignees[1].same_as_above, true);
  assert.equal(parsed.data[1].assignees[1].id, 'person-1');
  assert.equal(parsed.data[1].assignees[1].name, 'Person 1');
  assert.equal(parsed.data[0].assignees[1].email, 'person1@example.com', 'the first full copy stays');
  assert.equal(out.after, out.response.length);
});

test('a long text on a single item is kept whole', () => {
  const description = 'The one card somebody asked for, written out at length. '.repeat(60);
  const body = { items: [{ id: 1, description }] };
  // Plenty to save elsewhere, so the result as a whole still shrinks enough to be worth sending.
  const padded = JSON.stringify({
    ...body,
    rows: Array.from({ length: 40 }, (_, i) => ({ id: 100 + i, plain: `row ${i} `.repeat(30), plain_html: `<p>row ${i} ${'x'.repeat(200)}</p>` })),
  });
  assert.ok(padded.length > 12_000);
  const out = shorten({ tool: 'mcp__fizzy__get_card', input: { id: 1 }, response: padded });
  assert.ok(out);
  const parsed = JSON.parse(out.response.split('\n').slice(1).join('\n'));
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].description, description, 'a single item keeps its text whole');
  assert.ok(!('plain_html' in parsed.rows[0]));

  // Inside a list of three or more, that same text is cut instead.
  const many = JSON.stringify({ list: Array.from({ length: 30 }, (_, i) => ({ id: i, body: description })) });
  const cut = shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: many });
  assert.ok(cut);
  const firstItem = JSON.parse(cut.response.split('\n').slice(1).join('\n')).list[0];
  assert.ok(firstItem.body.length < 1_100);
  assert.ok(firstItem.body.includes('characters left out, see the full copy'));
});

test('MCP text that is not JSON, and a tool that may write its content back, are left alone', () => {
  const notJson = 'Cards\n\n1. Fix the thing\n2. Ship the thing\n'.repeat(600);
  assert.equal(shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: notJson }), null);

  const text = trackerResponse();
  for (const tool of [
    'mcp__fizzy__read_card',
    'mcp__repo__get_file_contents',
    'mcp__notes__download_export',
    'mcp__site__fetch_source',
    'mcp__docs__list_documents',
    'mcp__build__get_code',
  ]) {
    assert.equal(shorten({ tool, input: {}, response: text }), null, tool);
  }
});

test('a block array keeps its other blocks, and only the text blocks change', () => {
  const text = trackerResponse();
  const response = [
    { type: 'text', text },
    { type: 'image', source: { data: 'AAAA' } },
  ];
  const out = shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response });

  assert.equal(out.response.length, 2);
  assert.deepEqual(out.response[1], { type: 'image', source: { data: 'AAAA' } });
  assert.equal(out.response[0].type, 'text');
  assert.ok(JSON.parse(out.response[0].text.split('\n').slice(1).join('\n')).data.length === 20);
  assert.equal(out.after, fullText({ tool: 'mcp__fizzy__list_cards', response: out.response }).length);

  const plainArray = [{ type: 'image' }, { type: 'image' }];
  assert.equal(shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: plainArray }), null);
});

// ---------------------------------------------------------------- as logged

test('shortenLogged answers with the characters left, or null when it leaves the result alone', () => {
  const text = `${logLines(4000, 2000).join('\n')}\n`;
  const left = shortenLogged({ tool: 'Bash', input: NOT_READING, text });
  assert.equal(typeof left, 'number');
  assert.ok(left < text.length * 0.75);

  assert.equal(shortenLogged({ tool: 'Bash', input: { command: 'cat README.md' }, text }), null);
  assert.equal(shortenLogged({ tool: 'Task', text }), null);
  assert.equal(shortenLogged({ tool: 'Bash', input: NOT_READING, text: 42 }), null);

  const page = pageLines().join('\n');
  const pageLeft = shortenLogged({ tool: 'WebFetch', text: page });
  assert.equal(typeof pageLeft, 'number');
  assert.ok(pageLeft < page.length * 0.75);

  const json = trackerResponse();
  const dataLeft = shortenLogged({ tool: 'mcp__fizzy__list_cards', text: json });
  assert.equal(typeof dataLeft, 'number');
  assert.ok(dataLeft < json.length * 0.75);
});

// ---------------------------------------------------------------- speed

test('a 1 MB single line, a hostile repeat and 200 KB of log finish quickly', () => {
  const started = Date.now();

  const oneLine = bashResponse(['a'.repeat(1_000_000)]);
  const out = shorten({ tool: 'Bash', input: NOT_READING, response: oneLine });
  assert.ok(out);
  assert.ok(out.response.stdout.split('\n')[1].length < 1_200, 'the long line is cut in the middle');

  const hostile = bashResponse([('x'.repeat(500) + ' ').repeat(400)]);
  assert.doesNotThrow(() => shorten({ tool: 'Bash', input: NOT_READING, response: hostile }));

  const hostileJson = `[${'['.repeat(200_000)}`;
  assert.equal(shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: hostileJson }), null);

  const repeats = bashResponse(Array.from({ length: 4000 }, () => 'ERROR ERROR ERROR ERROR ERROR'));
  assert.doesNotThrow(() => shorten({ tool: 'Bash', input: NOT_READING, response: repeats }));

  const page = `# Title\n${'A sentence of page text here. '.repeat(8000)}`;
  assert.doesNotThrow(() => shorten({ tool: 'WebFetch', input: {}, response: page }));

  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, `took ${elapsed} ms`);

  // The 200 KB log on its own has to stay well under the budget the hook runs in.
  const response = bashResponse(Array.from({ length: 4000 }, (_, i) => `ok ${i} - ${'a test name '.repeat(4)}`));
  assert.ok(fullText({ tool: 'Bash', response }).length > 190_000);
  const at = Date.now();
  const quick = shorten({ tool: 'Bash', input: NOT_READING, response });
  const took = Date.now() - at;
  assert.ok(quick, 'the 200 KB log is shortened');
  assert.ok(took < 200, `200 KB took ${took} ms`);
});

// ---------------------------------------------------------------- what the lead asked for

test('a page about cookies keeps its sentences, and only real chrome goes', () => {
  const sentences = Array.from({ length: 60 }, (_, i) => (
    `Set-Cookie number ${i} sets a session cookie, and the browser sends it back on every later request to that host.`
  ));
  const text = [
    'Skip to main content',
    'We use cookies to improve your experience.',
    'Accept all cookies',
    'Manage your preferences',
    ...sentences,
    ...Array.from({ length: 300 }, (_, i) => `Filler paragraph ${i} that carries the page past the size where anything happens.`),
  ].join('\n');

  const out = shorten({ tool: 'WebFetch', input: {}, response: { result: text } });
  assert.ok(out);
  for (const sentence of sentences) {
    assert.ok(out.response.result.includes(sentence), `kept: ${sentence.slice(0, 40)}`);
  }
  assert.ok(!out.response.result.includes('Skip to main content'));
  assert.ok(!out.response.result.includes('Manage your preferences'));
});

test('a menu of links leaves one marked line, numbered in the full copy', () => {
  const menu = Array.from({ length: 37 }, (_, i) => `- [Link ${i}](/page/${i})`);
  const body = Array.from({ length: 400 }, (_, i) => (
    `A paragraph of the page that is real content, number ${i}, and it goes on for long enough to carry the page.`
  ));
  const text = ['# Guide', ...menu, ...body].join('\n');

  const out = shorten({ tool: 'WebFetch', input: {}, response: { result: text } });
  assert.ok(out);
  const result = out.response.result;
  const mark = result.split('\n').find((line) => line.includes('lines of links left out'));
  assert.equal(mark, '[... 37 lines of links left out: 2-38 ...]');
  assert.ok(!result.includes('- [Link 5](/page/5)'));

  const full = text.split('\n');
  assert.equal(full[1], '- [Link 0](/page/0)');
  assert.equal(full[37], '- [Link 36](/page/36)');
});

test('an index page where links are most of the text keeps them', () => {
  const links = Array.from({ length: 900 }, (_, i) => (
    `- [A very long and descriptive title for the entry numbered ${i}](/entry/${i})`
  ));
  const text = [...links, ...Array.from({ length: 20 }, (_, i) => `A short closing note, ${i}.`)].join('\n');

  const out = shorten({ tool: 'WebFetch', input: {}, response: { result: text } });
  assert.ok(out);
  assert.ok(out.response.result.includes('- [A very long and descriptive title for the entry numbered 3](/entry/3)'));
  assert.ok(!out.response.result.includes('lines of links left out'));
});

test('a 64-bit id, a number that would not come back the same, and __proto__ are left alone', () => {
  // The text has to be built by hand: a JS number cannot even hold this id.
  const wide = Array.from({ length: 40 }, (_, i) => `{"id":${9007199254740993n + BigInt(i)},"note":"${'x'.repeat(2000)}"}`);
  const big = `{"data":[${wide.join(',')}]}`;
  assert.ok(big.length > 12_000);
  assert.equal(shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: big }), null);

  const huge = Array.from({ length: 40 }, (_, i) => `{"id":${i},"ratio":1e400,"note":"${'x'.repeat(2000)}"}`);
  const tooBig = `{"data":[${huge.join(',')}]}`;
  assert.ok(tooBig.length > 12_000);
  assert.equal(Number(JSON.parse(tooBig).data[0].ratio), Infinity);
  assert.equal(shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: tooBig }), null);

  const rows = Array.from({ length: 40 }, (_, i) => `{"id":${i},"note":"${'x'.repeat(2000)}"}`).join(',');
  const withProto = `{"__proto__":{"polluted":true},"data":[${rows}]}`;
  assert.ok(withProto.length > 12_000);
  assert.equal(shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: withProto }), null);

  // An ordinary decimal is not a reason to leave a whole result alone.
  const decimals = JSON.stringify({
    data: Array.from({ length: 40 }, (_, i) => ({ id: i, ratio: 1.0, share: 25.5, note: 'x'.repeat(2000) })),
  });
  const safe = shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: decimals });
  assert.ok(safe);
  const back = JSON.parse(safe.response.split('\n').slice(1).join('\n')).data[0];
  assert.equal(back.ratio, 1);
  assert.equal(back.share, 25.5);
});

test('an html copy on a single record stays, because it may be written back', () => {
  const text = 'The card text that a person wrote, with its formatting kept in two shapes. ';
  const card = { id: 1, title: 'One card', description: text.repeat(20), description_html: `<p>${text.repeat(20)}</p>` };
  const comments = Array.from({ length: 40 }, (_, i) => ({
    id: i,
    body: `${text.repeat(3)}${i}`,
    body_html: `<p>${text.repeat(3)}</p>`,
    resolved_at: null,
    tags: [],
  }));
  const payload = JSON.stringify({ card, comments });
  assert.ok(payload.length > 12_000);

  const out = shorten({ tool: 'mcp__fizzy__get_card', input: { id: 1 }, response: payload });
  assert.ok(out);
  const parsed = JSON.parse(out.response.split('\n').slice(1).join('\n'));
  assert.equal(parsed.card.description_html, card.description_html, 'one card keeps its formatting');
  assert.ok(!('body_html' in parsed.comments[0]), 'inside a list the twin still goes');
});

test('the note says everything that was done to the result', () => {
  const people = Array.from({ length: 4 }, (_, i) => ({ id: `p${i}`, name: `Person ${i}`, email: `p${i}@example.com` }));
  const cards = Array.from({ length: 20 }, (_, i) => ({
    id: i,
    title: `Card ${i}`,
    description: 'A description of the card, written out. '.repeat(40),
    description_html: `<p>${'A description of the card, written out. '.repeat(40)}</p>`,
    assignees: people,
    closed_at: null,
  }));
  const out = shorten({ tool: 'mcp__fizzy__list_cards', input: {}, response: JSON.stringify({ data: cards }) });
  assert.ok(out);
  const note = out.response.split('\n')[0];
  for (const phrase of ['Empty fields', 'HTML copies of plain text', 'same_as_above', 'Long texts']) {
    assert.ok(note.includes(phrase), `the note names: ${phrase}`);
  }
});

test('a command is shortened only when every part of it is known to make a log', () => {
  const response = bashResponse(logLines(3000, 1500));
  const shortened = [
    'npm run build',
    'make',
    'cargo build --release',
    'go test ./...',
    'docker build .',
    'docker compose up -d',
    'kubectl logs api-1',
    'terraform plan',
    'pytest -q',
    'pip install -r requirements.txt',
    'curl -sS https://example.com/data.bin',
    'node --test',
    'node scripts/report.js',
    'bash build.sh',
    './run-tests.sh',
    'cd app && npm test',
    'git add -A && npm run lint',
    'export CI=1 && npm test',
    'npm test 2>&1 | tail -400',
  ];
  for (const command of shortened) {
    assert.notEqual(shorten({ tool: 'Bash', input: { command }, response }), null, command);
  }
  const left = [
    'ps aux',
    'mytool --report',
    'npm ls',
    'yarn view react',
    'pnpm info left-pad',
    'npm audit --json',
    'cargo metadata',
    'go doc net/http',
    'pip list',
    'docker ps',
    'kubectl get pods',
    'git log --oneline',
    'npm test | grep FAIL',
    'java -jar build.jar',
  ];
  for (const command of left) {
    assert.equal(shorten({ tool: 'Bash', input: { command }, response }), null, command);
  }
});

test('a single line that would be left out is kept, because the mark is longer', () => {
  const lines = logLines(100);
  lines[50] = `one very wide line ${'w'.repeat(20_000)}`;
  const text = `${lines.join('\n')}\n`;
  assert.ok(text.length > 12_000);

  const out = shorten({ tool: 'Bash', input: NOT_READING, response: { stdout: text, stderr: '' } });
  assert.ok(out);
  assert.ok(!out.response.stdout.includes('lines left out'), 'no mark for a single line');
  assert.ok(out.response.stdout.includes('ok 41 - test number 41'));
  assert.ok(out.response.stdout.includes('ok 40 - test number 40'));
  assert.ok(out.response.stdout.includes('ok 42 - test number 42'));
});
