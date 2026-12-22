// Makes a very large tool result smaller before an AI reads it. The caller saves the complete
// original first; what we return says where it is.
//
// The rule that matters: the reader must always be able to tell what is missing. In logs and pages
// every line is either there word for word and in order, or inside a mark that gives its line
// numbers. Whenever we can't promise that, the answer is null and the result is left as it was.
// Nothing here touches a file, a clock or the network, and every pattern runs in linear time.

export const FULL_COPY = '{{compressly-full-copy}}';

const SMALLEST = 12_000; // below this a result is cheap enough to send whole
const MUST_SAVE = 0.25; // we only replace a result when at least this share goes away

/**
 * The function the hook calls. `tool` is Claude Code's own tool name, `input` is what the tool was
 * asked to do and `response` is the result in its own shape.
 * -> null (leave it alone) or { response, before, after, kind }.
 */
export function shorten({ tool, input, response } = {}) {
  try {
    const kind = tool === 'Bash' ? 'log' : tool === 'WebFetch' ? 'page' : String(tool).startsWith('mcp__') ? 'data' : null;
    if (!kind) return null;
    const text = fullText({ tool, response });
    // A text that already holds our placeholder or our marks could not be marked without confusion.
    if (text.length < SMALLEST || text.includes(FULL_COPY) || /\[\.\.\. [\d,]+ lines? [a-z ]{0,20}left out/.test(text)) return null;

    const before = text.length;
    const made = kind === 'log' ? shortenLog(input, response, text)
      : kind === 'page' ? shortenPage(response, text)
        : shortenData(tool, response, before);
    if (!made || made.after > before * (1 - MUST_SAVE)) return null;
    return { response: made.response, before, after: made.after, kind };
  } catch {
    return null; // any surprise at all means the result goes through untouched
  }
}

/** The complete text of a result: what the caller saves, and what our numbers count. */
export function fullText({ tool, response } = {}) {
  try {
    if (tool === 'Bash') {
      const { stdout, stderr } = response;
      if (typeof stdout !== 'string' || typeof stderr !== 'string') return '';
      if (!stderr) return stdout;
      return `${stdout}${stdout && !stdout.endsWith('\n') ? '\n' : ''}[stderr]\n${stderr}`;
    }
    if (tool === 'WebFetch') {
      const page = typeof response === 'string' ? response : response?.result;
      return typeof page === 'string' ? page : '';
    }
    if (!tool.startsWith('mcp__')) return '';
    if (typeof response === 'string') return response;
    return response.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n');
  } catch {
    return '';
  }
}

/** The same rules for a result as it appears in a log, as plain text. -> characters afterwards, or null. */
export function shortenLogged({ tool, input, text } = {}) {
  if (typeof text !== 'string') return null;
  const response = tool === 'Bash' ? { stdout: text, stderr: '' } : tool === 'WebFetch' ? { result: text } : text;
  return shorten({ tool, input, response })?.after ?? null;
}

// ---------------------------------------------------------------- shared

/** 48120 -> '48,120'. Written out because toLocaleString is slow to load. */
const comma = (number) => String(number).replace(/\B(?=(\d{3})+$)/g, ',');

const mark = (from, to, what = '') => `[... ${comma(to - from + 1)} ${from === to ? 'line' : 'lines'} ${what}left out: ${from}-${to} ...]`;

/** Puts the note on a result. The note states the size of what it sits in, so we measure until the two agree. */
function noted(tool, before, leftOut, build) {
  let after = 0;
  let response;
  for (let round = 0; round < 8; round++) {
    response = build(`[Compressly shortened this result from ${comma(before)} to ${comma(after)} characters. ${leftOut} `
      + `The full copy is at ${FULL_COPY}. Open it before relying on, or writing back, anything marked as left out.]`);
    const size = fullText({ tool, response }).length;
    if (size === after) break;
    after = size;
  }
  return { response, after };
}

/** A text as numbered lines. The empty piece after a final new line is not a line of the file. */
function linesOf(text) {
  const lines = text.split('\n');
  const ended = lines.length > 1 && lines.at(-1) === '';
  if (ended) lines.pop();
  return { lines: lines.map((line) => line.replace(/\r+$/, '')), end: ended ? '\n' : '' };
}

// ---------------------------------------------------------------- Bash: build, test and install logs

// Deliberately broad. A false alarm costs a few characters; a missed failure misleads the reader.
const FAILURE = new RegExp([
  'error|err!|^ {0,8}ERR\\b|exception|fail|fatal|panic|traceback|abort|killed|segmentation fault|core dumped|undefined reference',
  'denied|refused|time[ds]?[ -]?out|cannot|can\'t|could ?n[o\']t|unable|not found|missing|conflict|rejected|not ok',
  'destroyed|replaced|deleted|[✖✗✘✕×●]',
  'exit(?:ed)?(?: with)?(?: code| status)?[ :=]{0,3}-?[1-9]',
  '(?:expected|actual|got|want) ?:',
  '\\d{1,9} {1,3}warnings?|warnings? ?[:=] ?[1-9]',
  '^E {3}', // pytest's explanation lines
].join('|'), 'i');
// How the run as a whole went: a label and its number alone (not "test 4 ok"), or "12 passed".
const TOTALS = /^[ \t]{0,8}(?:[#ℹ] ?)?(?:tests?|test (?:suites|files)|suites|snapshots|pass(?:ed)?|skipped|todo|cancelled|total|duration(?:_ms)?|time)\b[ :]{0,8}\d[\d.,]{0,12} ?(?:ms|s)?[ \t]{0,8}$|\d{1,9} (?:passed|passing|skipped|pending|failing|tests?\b)|^[ \t]{0,8}Tests:/i;
// What a redrawn progress line is made of: a percentage, a counter, a size, a bar or a spinner.
const PROGRESS = /\d ?%|\d ?\/ ?\d|\d ?[KMG]i?B\b|[=#>.█▓▒░-]{3}|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;

/** A line redrawn with carriage returns shows only its last state, unless something earlier in it matters. */
function lastRedraw(line) {
  if (!line.includes('\r')) return line;
  const pieces = line.split('\r');
  const last = pieces.pop();
  return pieces.every((piece) => !piece.trim() || (PROGRESS.test(piece) && !FAILURE.test(piece))) ? last : line;
}

// The opening and the end of a log that are kept, from roomy to tight.
const ROOM = [[30, 40], [15, 25], [5, 10]];

/** Opening, end, totals, and every failure with two lines around it. Everything else becomes numbered marks. */
function cutLog({ lines, end }, first, [head, tail]) {
  const keep = lines.map((line, i) => i < head || i >= lines.length - tail || TOTALS.test(line));
  lines.forEach((line, i) => {
    if (!FAILURE.test(line)) return;
    for (let near = Math.max(0, i - 2); near <= Math.min(lines.length - 1, i + 2); near++) keep[near] = true;
  });
  const out = [];
  let dropped = 0;
  for (let i = 0; i < lines.length; i++) {
    if (keep[i]) { out.push(lines[i]); continue; }
    let to = i;
    while (to + 1 < lines.length && !keep[to + 1]) to++;
    // A single short line is cheaper to keep than to describe.
    if (to === i && lines[i].length < 40) out.push(lines[i]);
    else { out.push(mark(first + i, first + to)); dropped += to - i + 1; }
    i = to;
  }
  return { text: out.join('\n') + end, dropped };
}

function shortenLog(input, response, text) {
  const { stdout, stderr } = response;
  // Claude Code kept it elsewhere, it never finished, or it is a picture: not ours to touch.
  if (response.isImage || response.interrupted || response.persistedOutputPath || response.backgroundTaskId) return null;
  if (commandKind(input?.command) !== 'log') return null;

  const prepare = (stream) => {
    const { lines, end } = linesOf(stream);
    return { lines: lines.map(lastRedraw), end, redrawn: lines.some((line) => lastRedraw(line) !== line) };
  };
  const out = prepare(stdout);
  // A short error stream stays exactly as it is.
  const err = stderr.length > 2_000 ? prepare(stderr) : null;
  const errStart = text.slice(0, text.length - stderr.length).split('\n').length;

  for (const room of ROOM) {
    const main = cutLog(out, 1, room);
    const errors = err && cutLog(err, errStart, room);
    const dropped = main.dropped + (errors?.dropped ?? 0);
    const redraws = out.redrawn || err?.redrawn ? ' Redrawn progress lines show their last state.' : '';
    const made = noted('Bash', text.length, `${comma(dropped)} lines were left out; each mark gives their numbers in the full copy.${redraws}`,
      (note) => ({ ...response, stdout: `${note}\n${main.text}`, stderr: errors ? errors.text : stderr }));
    if (made.after <= SMALLEST) return made;
  }
  return null; // the failures alone are too long to send: better all of it than some of it
}

// ---------------------------------------------------------------- Bash: is this surely a log?

// Parts of a command that print nothing anyone would need back.
const HARMLESS = new Set(['cd', 'echo', 'export', 'set', 'true', 'sleep', 'mkdir']);
const WRAPPERS = new Set(['sudo', 'time', 'env', 'nohup', 'timeout']);
// Programs that build, test or install. '*' means whatever they are asked; a list names the subcommands.
const BUILDERS = {
  pytest: '*', tox: '*', make: '*', cmake: '*', ninja: '*', gradle: '*', gradlew: '*', mvn: '*', xcodebuild: '*',
  tsc: '*', eslint: '*', jest: '*', vitest: '*', mocha: '*', rspec: '*',
  cargo: ['build', 'test', 'check', 'clippy', 'install'], go: ['build', 'test', 'vet', 'install'],
  dotnet: ['build', 'test', 'restore'], swift: ['build', 'test'], pip: ['install'], pip3: ['install'], uv: ['sync'],
  poetry: ['install'], bundle: ['install'], composer: ['install'], rake: ['test'], terraform: ['init'],
  apt: ['install', 'update', 'upgrade'], 'apt-get': ['install', 'update', 'upgrade'], brew: ['install', 'update', 'upgrade'],
  docker: ['build', 'pull', 'buildx'], 'docker-compose': ['build', 'pull', 'up'],
};
const NPX = new Set(['jest', 'vitest', 'tsc', 'eslint', 'playwright', 'mocha', 'cypress', 'next', 'vite']);
// A script or script name that says what it is: "run-tests.sh", "build:prod". Not "latest".
const NAMED = /(?:^|[-_.:])(?:tests?|build|lint|check|typecheck|compile|install|ci)(?:$|[-_.:])/i;
// Options that turn a builder into something that prints content to be read.
const PRINTS = /^--(?:print|show|list|dry-run|help|collect|json|version)/i;

/** 'log', 'harmless', or null when we can't be sure. Every part of the command has to pass. */
function commandKind(command, depth = 0) {
  const parts = typeof command === 'string' && command.length < 20_000 && depth < 3 ? commandParts(command) : null;
  if (!parts?.length) return null;
  const kinds = parts.map((part) => partKind(part, depth));
  if (kinds.includes(null)) return null;
  return kinds.includes('log') ? 'log' : 'harmless';
}

/** A command split where the shell would split it, quotes respected. Null when it runs things we can't see. */
function commandParts(command) {
  if (/`|\$\(|<<|<\(/.test(command)) return null;
  const parts = [];
  let words = [];
  let word = null;
  let quote = '';
  let piped = false;
  let toFile = false; // the word after > or < is a file name, not something that runs
  const endWord = () => {
    if (word === null) return;
    if (toFile) toFile = false;
    else words.push(word);
    word = null;
  };
  const endPart = (pipe) => {
    endWord();
    if (words.length) parts.push({ words, piped });
    words = [];
    piped = pipe;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = '';
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      word ??= '';
    } else if (ch === '\\') {
      const next = command[++i] ?? '';
      if (next !== '\n') word = (word ?? '') + next;
    } else if (ch === '#' && word === null) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++;
    } else if (ch === '>' || ch === '<' || (ch === '&' && command[i + 1] === '>')) {
      if (/^\d$/.test(word)) word = null; // the 2 in 2>&1
      endWord();
      while ('>&'.includes(command[i + 1] ?? 'x')) i++;
      toFile = true;
    } else if (';&|()\n'.includes(ch)) {
      const doubled = (ch === '&' || ch === '|') && command[i + 1] === ch;
      endPart(ch === '|' && !doubled);
      if (doubled) i++;
    } else if (ch === ' ' || ch === '\t') {
      endWord();
    } else {
      word = (word ?? '') + ch;
    }
  }
  if (quote) return null;
  endPart(false);
  return parts;
}

function partKind({ words, piped }, depth) {
  let at = 0;
  while (at < words.length) {
    if (/^[A-Za-z_]\w*=/.test(words[at])) at++;
    else if (WRAPPERS.has(words[at])) {
      at++;
      while (/^(-|\d)/.test(words[at] ?? '')) at++; // the wrapper's own options
    } else break;
  }
  const [program, ...args] = words.slice(at);
  if (program === undefined) return 'harmless';
  if (HARMLESS.has(program)) return 'harmless';
  const name = program.slice(program.lastIndexOf('/') + 1);
  if (name === 'head' || name === 'tail') return piped ? 'harmless' : null;

  const plain = args.filter((arg) => !/^[-+]/.test(arg));
  const [sub = '', second = ''] = plain;
  const log = (yes) => (yes ? 'log' : null);
  const script = (file) => log(NAMED.test(file.slice(file.lastIndexOf('/') + 1)));
  const inner = (rest) => (rest.length ? partKind({ words: rest, piped }, depth + 1) : null);
  const after = (word) => args.slice(args.indexOf(word) + 1);

  if (depth > 2) return null;
  if (['bash', 'sh', 'zsh', 'dash'].includes(name)) {
    const c = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
    return c >= 0 ? commandKind(args[c + 1], depth + 1) : script(sub);
  }
  if (name === 'python' || name === 'python3') {
    if (args.some((arg) => /^-[a-zA-Z]*c/.test(arg))) return null;
    const m = args.indexOf('-m');
    if (m < 0) return script(sub);
    const rest = args.slice(m + 2);
    if (args[m + 1] === 'pip') return log(rest.find((arg) => !arg.startsWith('-')) === 'install');
    return log(['pytest', 'unittest', 'build'].includes(args[m + 1]) && !rest.some((arg) => PRINTS.test(arg)));
  }
  if (name === 'node') {
    if (args.some((arg) => /^(-[a-z]*[ep]|--eval|--print)/.test(arg))) return null;
    return args.includes('--test') ? 'log' : script(sub);
  }
  if (name === 'npx' || name === 'bunx') return log(NPX.has(sub) && !args.some((arg) => PRINTS.test(arg)));
  if ((name === 'uv' || name === 'poetry') && sub === 'run') return inner(after('run'));
  if (name === 'bundle' && sub === 'exec') return inner(after('exec'));
  if (args.some((arg) => PRINTS.test(arg))) return null;
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
    if (sub === 'run' || sub === 'run-script') return log(NAMED.test(second));
    if (sub === 'exec' || sub === 'dlx' || sub === 'x') return log(NPX.has(second));
    return log(sub === 'i' || sub === 't' || NAMED.test(sub) || (name === 'yarn' && !sub));
  }
  if (name === 'uv' && sub === 'pip') return log(second === 'install');
  if (name === 'docker' && sub === 'exec') {
    let rest = after('exec');
    while (rest[0]?.startsWith('-')) rest = rest.slice(/^(-e|-w|-u|--env|--workdir|--user)$/.test(rest[0]) ? 2 : 1);
    return inner(rest.slice(1)); // the first word left names the container
  }
  if (name === 'docker' && sub === 'compose') {
    let rest = after('compose');
    while (rest[0]?.startsWith('-')) rest = rest.slice(/^(-f|-p|--file|--project-name|--profile|--env-file)$/.test(rest[0]) ? 2 : 1);
    return log(['build', 'pull', 'up'].includes(rest[0]));
  }
  if (name === 'make' && args.some((arg) => /^-[a-z]*[np]/.test(arg))) return null;
  if (Object.hasOwn(BUILDERS, name)) return log(BUILDERS[name] === '*' || BUILDERS[name].includes(sub));
  // A script of the person's own, run by its path, only when its name says what it does.
  return program.includes('/') || /\.(sh|py|js|mjs|ts|rb)$/.test(program) ? script(name) : null;
}

// ---------------------------------------------------------------- WebFetch: a page of markdown

const PAGE_LIMIT = 16_000; // a page above this is cut and given an outline
const PAGE_KEEP = 12_000; // how much of a page survives the cut
const MENU = 8; // this many link-only lines in a row are a menu
const LINK_ONLY = /^[ \t]*(?:[-*+] +)?\[[^\][]*\]\([^()]*\)[ \t]*$/;
const isLink = (line) => line.length < 2_000 && LINK_ONLY.test(line);

/** For each line: is it part of a code block, and is the block still open after it? */
function fences(lines) {
  let open = '';
  return lines.map((line) => {
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    const inside = open !== '' || fence !== undefined;
    if (fence && !open) open = fence;
    else if (fence && fence[0] === open[0] && fence.length >= open.length) open = '';
    return { inside, stillOpen: open !== '' };
  });
}

/** Menus become a mark, then a long page is cut. Code blocks are never touched or cut in half. */
function shortenPage(response, text) {
  const { lines } = linesOf(text);
  const code = fences(lines);
  const menuLine = (i) => !code[i].inside && isLink(lines[i]);
  const linked = lines.reduce((sum, line, i) => sum + (menuLine(i) ? line.length : 0), 0);

  const pieces = []; // { text, from, to } with line numbers counting from 1
  for (let i = 0; i < lines.length; i++) {
    let to = i;
    while (menuLine(to) && to + 1 < lines.length && menuLine(to + 1)) to++;
    // On an index page the links are the content, so when they are most of it they all stay.
    if (menuLine(i) && to - i + 1 >= MENU && linked * 2 <= text.length) {
      pieces.push({ text: mark(i + 1, to + 1, 'of links '), from: i + 1, to: to + 1 });
      i = to;
    } else {
      for (let line = i; line <= to; line++) pieces.push({ text: lines[line], from: line + 1, to: line + 1 });
      i = to; // the whole run is dealt with, so a long index page is not scanned again from every line
    }
  }

  let kept = pieces;
  let rest = [];
  if (pieces.reduce((sum, piece) => sum + piece.text.length + 1, 0) > PAGE_LIMIT) {
    let size = 0;
    let count = 0;
    let keptSize = 0;
    for (let i = 0; i < pieces.length && size <= PAGE_KEEP; i++) {
      size += pieces[i].text.length + 1;
      if (size <= PAGE_KEEP && !code[pieces[i].to - 1].stillOpen) { count = i + 1; keptSize = size; }
    }
    if (keptSize < PAGE_KEEP / 2) return null; // one huge block or line: there is no good place to cut
    kept = pieces.slice(0, count);
    rest = outline(lines, code, pieces[count].from);
  } else if (!pieces.some((piece) => piece.to > piece.from)) return null;

  const body = [...kept.map((piece) => piece.text), ...rest].join('\n');
  return noted('WebFetch', text.length, 'Menus of links or the end of the page were left out; each mark gives the line numbers in the full copy.',
    (note) => (typeof response === 'string' ? `${note}\n${body}` : { ...response, result: `${note}\n${body}` }));
}

/** What was cut off, as one mark and the headings inside it with their line numbers. */
function outline(lines, code, from) {
  const headings = [];
  for (let i = from - 1; i < lines.length; i++) {
    if (!code[i].inside && /^#{1,6} /.test(lines[i])) headings.push(`  ${i + 1}  ${lines[i].slice(0, 100)}`);
  }
  return [mark(from, lines.length), ...(headings.length ? ['Headings in the part left out, by line number:'] : []),
    ...headings.slice(0, 60), ...(headings.length > 60 ? [`  and ${headings.length - 60} more headings`] : [])];
}

// ---------------------------------------------------------------- MCP: records as JSON

// A caller that may write this content back needs it exactly as it came.
const KEEP_WHOLE = /read|artifact|doc|file|download|export|html|source|code/i;
const LONG_TEXT = 1_500;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isEmpty = (value) => value === null || value === ''
  || (typeof value === 'object' && Object.keys(value).length === 0);
const LEFT_OUT = {
  empties: 'empty fields (null, "", [] or {}) deep inside records',
  twins: 'HTML copies of plain text fields',
  repeats: 'identical repeats of a record (marked same_as_above)',
  cuts: 'the middle of long texts in lists',
};

function shortenData(tool, response, before) {
  if (KEEP_WHOLE.test(tool.slice(tool.lastIndexOf('__') + 2))) return null;
  const blocks = typeof response === 'string' ? [{ type: 'text', text: response }] : response;
  if (!Array.isArray(blocks) || !blocks.every(isRecord)) return null;

  const ids = new Map();
  const state = { seen: new Set(), left: new Set(), id: (shape) => ids.get(shape) ?? ids.set(shape, ids.size).size - 1 };
  const slimmed = [];
  for (const block of blocks) {
    if (block.type !== 'text') { slimmed.push(null); continue; }
    // Text that isn't JSON, or JSON we would write back differently, means hands off.
    const json = JSON.parse(block.text);
    if (!faithful(block.text)) return null;
    slimmed.push(JSON.stringify(slim(json, state, { depth: 0, key: '', inList: false }).value));
  }
  if (!slimmed.some((next, i) => next !== null && next !== blocks[i].text)) return null;

  const left = Object.keys(LEFT_OUT).filter((key) => state.left.has(key)).map((key) => LEFT_OUT[key]);
  return noted(tool, before, left.length ? `Left out: ${left.join('; ')}.` : 'Only layout spacing was removed.', (note) => {
    const next = blocks.map((block, i) => (slimmed[i] === null || slimmed[i] === block.text ? block : { ...block, text: `${note}\n${slimmed[i]}` }));
    return typeof response === 'string' ? next[0].text : next;
  });
}

/**
 * False when reading and writing this JSON again would change it: a number with more digits than
 * a float holds (ids), a key written twice, or `__proto__`.
 */
function faithful(text) {
  if (text.includes('__proto__')) return false;
  const open = [];
  for (const [token, colon] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"([ \t\r\n]*:)?|[{}]|-?\d[\d.eE+-]*/g)) {
    if (token === '{') open.push(new Set());
    else if (token === '}') open.pop();
    else if (colon !== undefined) {
      const key = JSON.parse(token.slice(0, -colon.length));
      if (open.at(-1).has(key)) return false;
      open.at(-1).add(key);
    } else if (token[0] !== '"') {
      const value = Number(token);
      if (token.replace(/\D/g, '').length >= 16 || !Number.isFinite(value) || (value === 0 && token[0] === '-')) return false;
    }
  }
  return true;
}

/**
 * A smaller copy of one value. `id` stands for the ORIGINAL value: two values get the same number
 * only when they are deeply identical, without building ever longer strings to compare.
 */
function slim(value, state, { depth, key, inList }) {
  if (Array.isArray(value)) {
    const list = inList || (value.length >= 3 && value.every(isRecord));
    const items = value.map((item) => slim(item, state, { depth: depth + 1, key, inList: list }));
    return { value: items.map((item) => item.value), id: state.id(`[${items.map((item) => item.id)}`) };
  }
  if (!isRecord(value)) {
    const id = state.id(JSON.stringify(value));
    if (!inList || typeof value !== 'string' || value.length <= LONG_TEXT) return { value, id };
    state.left.add('cuts');
    return { value: middleOut(value), id };
  }
  const fields = Object.entries(value).map(([name, held]) => [name, held, slim(held, state, { depth: depth + 1, key: name, inList })]);
  const id = state.id(`{${fields.map(([name, , made]) => `${JSON.stringify(name)}:${made.id}`)}`);

  if (typeof value.id === 'string' || typeof value.id === 'number') {
    const same = `${id} ${key}`;
    // A single record was asked for by name, so only repeats inside lists are pointed back.
    // A record of one or two fields is shorter than the note that would point back to it.
    if (inList && fields.length > 2 && state.seen.has(same)) {
      state.left.add('repeats');
      const name = typeof value.name === 'string' ? { name: value.name } : typeof value.title === 'string' ? { title: value.title } : {};
      return { value: { id: value.id, ...name, same_as_above: true }, id };
    }
    state.seen.add(same);
  }
  const out = {};
  for (const [name, held, made] of fields) {
    // Near the top, "nothing here" is often the answer itself: results: [], next_cursor: null.
    if (depth > 2 && isEmpty(held)) state.left.add('empties');
    else if (inList && isHtmlTwin(value, name)) state.left.add('twins');
    else out[name] = made.value;
  }
  return { value: out, id };
}

/** The start and end of a long text. The end is often where the point is. */
function middleOut(text) {
  // Never between the two halves of one character.
  const whole = (at) => (/[\uDC00-\uDFFF]/.test(text[at]) ? at - 1 : at);
  const from = whole(700);
  const to = whole(text.length - 300);
  return `${text.slice(0, from)} [... ${comma(to - from)} characters left out of this text, see the full copy ...] ${text.slice(to)}`;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const even = (text) => text.replace(/\s+/g, ' ').trim();

/** True when an HTML field says exactly what a plain field beside it already says. */
function isHtmlTwin(record, name) {
  const base = name === 'html' ? null : name.endsWith('_html') ? name.slice(0, -'_html'.length) : undefined;
  const html = record[name];
  // Links and pictures carry addresses that the plain text does not have.
  if (base === undefined || typeof html !== 'string' || /<(a|img|iframe|video)\b/i.test(html)) return false;
  const text = even(html
    .replace(/<\/?(?:p|div|br|li|ul|ol|h\d|tr|td|table|blockquote|pre)\b[^<>]*>/gi, ' ')
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/&(#x?[0-9a-f]{1,6}|[a-z]{2,6});/gi, (whole, code) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole;
      return String.fromCodePoint(Number(code[1].toLowerCase() === 'x' ? `0${code.slice(1)}` : code.slice(1)));
    }));
  const plain = base === null ? [record.plain_text, record.text, record.markdown]
    : [record[base], record[`${base}_text`], record[`${base}_plain_text`]];
  return text !== '' && plain.some((other) => typeof other === 'string' && even(other) === text);
}
