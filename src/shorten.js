// Cut what an AI reads, without losing anything. A single tool result over 12,000 characters
// can be most of a context window, and most of it is repeated noise: a progress bar redrawn
// hundreds of times, four thousand passing test names, a page's menu. This module answers with
// a smaller version that points at the complete original, which the caller saves first.
//
// Being wrong here is worse than doing nothing: an agent that acts on a result with lines
// missing makes a worse decision than one that pays for a large result. So every path starts
// from "leave it alone" and only a shape we can read exactly is changed. Nothing here touches
// a file, a clock or the network, and every loop is linear in the size of the input.

export const FULL_COPY = '{{compressly-full-copy}}';

const SMALLEST = 12_000; // below this a result is cheap enough to send whole
const MUST_SAVE = 0.25; // we only replace a result when at least this share goes away
const PAGE_LIMIT = 16_000; // a page above this is cut and given an outline
const PAGE_KEEP = 12_000; // how much of a page survives the cut
const PAGE_OUTLINE_FEWEST = 3_000; // a cut that leaves out less than this is not worth making
const LONG_LINE = 1_000; // a single line wider than this is cut in the middle
const LONG_STRING = 1_500; // a string field this long, inside a list, is cut
const LONG_STRING_KEEP = 1_000;
const MOST_HEADINGS = 60;

// ---------------------------------------------------------------- the way in

/**
 * The one function the hook calls. `tool` is Claude Code's own tool name, `input` is what the
 * tool was asked to do and `response` is the result in its own shape.
 * -> null (leave it alone) or { response, before, after, kind }.
 */
export function shorten({ tool, input, response } = {}) {
  try {
    if (typeof tool !== 'string') return null;
    const kind = kindOf(tool);
    if (!kind) return null;

    const text = fullText({ tool, response });
    if (text.length < SMALLEST) return null;
    // A result that already points at a full copy is one we made: shortening it again would
    // throw away the pointer to the real thing.
    if (text.includes(FULL_COPY)) return null;

    const made = kind === 'log' ? shortenLog({ input, response, text })
      : kind === 'page' ? shortenPage({ response, text })
        : shortenData({ tool, response, text });
    if (!made) return null;

    if (made.after >= made.before) return null;
    if (made.after > made.before * (1 - MUST_SAVE)) return null;
    // Last look before we hand it back: somebody has to be able to find the original.
    if (!fullText({ tool, response: made.response }).includes(FULL_COPY)) return null;

    return { response: made.response, before: made.before, after: made.after, kind };
  } catch {
    // Any surprise at all means we say nothing and the caller sends the result untouched.
    return null;
  }
}

/** The complete text of a result, which is what the caller saves and what our numbers count. */
export function fullText({ tool, response } = {}) {
  try {
    if (typeof tool !== 'string') return '';
    if (tool === 'Bash') return bashText(response);
    if (tool === 'WebFetch') return pageText(response);
    if (tool.startsWith('mcp__')) return dataText(response);
    return '';
  } catch {
    return '';
  }
}

/**
 * The same rules for a result as it appears in a log, where all we have is plain text.
 * -> the number of characters of the shortened text, or null.
 */
export function shortenLogged({ tool, input, text } = {}) {
  try {
    if (typeof text !== 'string') return null;
    const response = loggedShape(tool, text);
    if (response === null) return null;
    const made = shorten({ tool, input, response });
    if (!made) return null;
    return fullText({ tool, response: made.response }).length;
  } catch {
    return null;
  }
}

function kindOf(tool) {
  if (tool === 'Bash') return 'log';
  if (tool === 'WebFetch') return 'page';
  if (tool.startsWith('mcp__')) return 'data';
  return null;
}

function loggedShape(tool, text) {
  if (tool === 'Bash') return { stdout: text, stderr: '', interrupted: false, isImage: false, noOutputExpected: false };
  if (tool === 'WebFetch') return { result: text };
  if (typeof tool === 'string' && tool.startsWith('mcp__')) return text;
  return null;
}

// ---------------------------------------------------------------- small helpers

/** 48120 -> '48,120'. Written out because toLocaleString is slow to load. */
function comma(number) {
  const digits = String(Math.trunc(number));
  let out = '';
  for (let i = 0; i < digits.length; i++) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += ',';
    out += digits[i];
  }
  return out;
}

function countNewlines(text) {
  let count = 0;
  let at = text.indexOf('\n');
  while (at !== -1) {
    count++;
    at = text.indexOf('\n', at + 1);
  }
  return count;
}

function present(value) {
  return value !== undefined && value !== null && value !== '';
}

/** The one plain first line every shortened text begins with. */
function noteFor({ before, after, extra = '' }) {
  const tail = extra ? ` ${extra}` : '';
  return `[Compressly shortened this result from ${comma(before)} to ${comma(after)} characters.`
    + ` Nothing was lost: the full copy is at ${FULL_COPY}. Read the part you need from there.${tail}]`;
}

/**
 * The note states the size of the text it sits in, so the two depend on each other. We guess,
 * measure, and repeat until the two agree, which takes a round or two. `separate` means the
 * parts are separate keys of the result rather than one text joined by newlines.
 */
function withNote({ before, extra = '', extraChars = 0, separate = false, build }) {
  const measure = (parts) => (separate
    ? parts.reduce((sum, part) => sum + part.length, 0)
    : parts.join('\n').length) + extraChars;
  let size = 0;
  let parts = [];
  for (let round = 0; round < 8; round++) {
    parts = build(noteFor({ before, after: size, extra }));
    const total = measure(parts);
    if (total === size) break;
    size = total;
  }
  return { parts, size: measure(parts) };
}

// ---------------------------------------------------------------- Bash: build, test and download logs

const WRAPPERS = new Set(['sudo', 'time', 'env', 'command', 'nohup']);
// Parts of a command that print nothing worth keeping, so they neither make a log nor read.
const HARMLESS = new Set(['cd', 'echo', 'printf', 'export', 'set', 'unset', 'source', 'true', 'false', 'sleep', 'mkdir', 'rm', 'cp', 'mv', 'touch', 'wait', 'exit', 'test', 'tee']);
const HARMLESS_GIT = new Set(['status', 'add', 'commit', 'push', 'pull', 'fetch', 'clone', 'checkout', 'switch']);
// Shell words that are grammar, not programs.
const SHELL_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'for', 'in', 'case', 'esac', 'function', 'return', '!']);

// These read the machine's files when they appear, so their output is content on purpose and
// cutting it would make the agent ask again. `head` and friends are added by hand, because at
// the end of a pipe they trim somebody else's output instead of reading a file.
const HARD_READERS = new Set(['cat', 'sed', 'awk', 'nl', 'jq', 'xxd', 'od', 'strings', 'diff', 'rg', 'grep', 'ag', 'find', 'ls', 'tree']);
const SOFT_READERS = new Set(['head', 'tail', 'bat', 'less', 'more']);
const INTERPRETERS = new Set(['python', 'python2', 'python3', 'ruby', 'perl', 'node', 'nodejs', 'deno', 'bun', 'php', 'bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);
// A one-liner reads whatever it likes; a script file is a program whose output is a log.
const ONE_LINER = new Set(['-c', '-e', '-p', '--eval', '--print', '-']);
const MODULES_THAT_BUILD = /^(pytest|unittest|build|pip)/;
const GIT_READERS = new Set(['show', 'diff', 'grep', 'blame', 'cat-file', 'archive', 'whatchanged']);

// Programs whose whole job is to print a log, a build or a download.
const LOG_MAKERS = new Set([
  'npm', 'pnpm', 'yarn', 'npx', 'bunx', 'make', 'cmake', 'ninja', 'cargo', 'go', 'rustc',
  'gcc', 'g++', 'clang', 'clang++', 'pytest', 'tox', 'pip', 'pip3', 'uv', 'poetry', 'tsc',
  'eslint', 'jest', 'vitest', 'mocha', 'playwright', 'cypress', 'gradle', 'gradlew', 'mvn',
  'dotnet', 'swift', 'xcodebuild', 'journalctl', 'terraform', 'wrangler', 'vercel', 'apt',
  'apt-get', 'brew', 'dnf', 'composer', 'bundle', 'rake', 'rspec', 'mix', 'curl', 'wget',
]);
// ... except when the subcommand is one that prints content instead.
const PRINTS_CONTENT = new Map([
  ['npm', new Set(['view', 'info', 'ls', 'list', 'pack', 'why', 'outdated'])],
  ['pnpm', new Set(['view', 'info', 'ls', 'list', 'pack', 'why', 'outdated'])],
  ['yarn', new Set(['view', 'info', 'ls', 'list', 'pack', 'why', 'outdated'])],
  ['cargo', new Set(['metadata', 'tree'])],
  ['go', new Set(['doc', 'list', 'env'])],
  ['pip', new Set(['show', 'list', 'freeze'])],
  ['pip3', new Set(['show', 'list', 'freeze'])],
]);
const CONTAINERS = new Set(['docker', 'docker-compose', 'podman']);
const CONTAINER_LOGS = new Set(['build', 'logs', 'compose', 'pull', 'up']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const PUNCTUATION_ONLY = /^[^A-Za-z0-9]+$/;
const ONLY_DIGITS = /^[0-9]+$/;
// One line that reads like something worth keeping. Strong lines are failures; soft lines are
// the summaries that say how the run as a whole went.
const STRONG = /\b(error|errors|fatal|exception|panic|traceback|failed|failing|failure|not ok|aborted|denied|timeout|timed out|refused|cannot|could not)\b|^\s*(FAIL|ERR|ERROR|npm error)|✗|✘|×/i;
const SOFT = /\b(warnings?|warn|summary|passed|passing|total|duration)\b/i;

// How hard we squeeze when the first plan is still too big. Even the tightest plan keeps a
// couple of lines around each failure, because a failure is the one thing never worth losing.
const LEVELS = [
  { first: 40, last: 60, around: 2, most: 120, line: LONG_LINE },
  { first: 30, last: 45, around: 2, most: 60, line: LONG_LINE },
  { first: 20, last: 30, around: 1, most: 20, line: 600 },
  { first: 12, last: 20, around: 1, most: 10, line: 400 },
  { first: 6, last: 12, around: 1, most: 10, line: 300 },
  { first: 3, last: 6, around: 0, most: 10, line: 200 },
];

function bashText(response) {
  if (!response || typeof response !== 'object') return '';
  if (typeof response.stdout !== 'string') return '';
  if (typeof response.stderr !== 'string') return '';
  if (response.stderr === '') return response.stdout;
  const sep = response.stdout === '' || response.stdout.endsWith('\n') ? '' : '\n';
  return `${response.stdout}${sep}[stderr]\n${response.stderr}`;
}

/** A Bash result we understand: two strings and no sign that Claude Code kept it elsewhere. */
function bashShape(response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return false;
  if (typeof response.stdout !== 'string' || typeof response.stderr !== 'string') return false;
  if (response.isImage || response.interrupted) return false;
  // Claude Code already saved this result as a file, so there is a better pointer than ours.
  if (present(response.persistedOutputPath) || present(response.backgroundTaskId)) return false;
  return true;
}

function shortenLog({ input, response, text }) {
  if (!bashShape(response)) return null;
  if (!commandMakesLog(input?.command)) return null;

  const outLines = response.stdout.split('\n').map((line, i) => ({ n: i + 1, text: line }));
  const stderr = response.stderr;
  const hugeError = stderr.length >= SMALLEST;
  // The `[stderr]` marker is a line of the full copy too, so it carries a line number and the
  // gaps either side of it keep counting in one series.
  const errStart = hugeError ? 1 + countNewlines(text.slice(0, text.length - stderr.length)) : 0;
  const errLines = hugeError ? stderr.split('\n').map((line, i) => ({ n: errStart + i, text: line })) : [];
  const errEntries = hugeError ? [{ n: errStart - 1, text: '[stderr]' }, ...errLines] : [];
  const unchanged = hugeError ? 0 : stderr === '' ? 0 : '[stderr]\n'.length + stderr.length;

  const before = text.length;
  let best = null;
  for (const level of LEVELS) {
    const outBody = renderKept(outLines, choose(outLines, level), level.line);
    const errBody = hugeError ? renderKept(errEntries, keepMarker(choose(errLines, level)), level.line) : '';
    const next = withNote({
      before,
      extra: 'The line numbers below count lines in the full copy.',
      extraChars: unchanged,
      separate: true,
      build: (note) => (hugeError ? [`${note}\n${outBody}`, errBody] : [`${note}\n${outBody}`]),
    });
    if (next.size >= before) continue;
    if (!best || next.size < best.after) {
      best = {
        response: hugeError
          ? { ...response, stdout: next.parts[0], stderr: next.parts[1] }
          : { ...response, stdout: next.parts[0] },
        before,
        after: next.size,
      };
    }
    if (next.size <= SMALLEST) break;
  }
  if (!best || best.after > SMALLEST) return null;
  return best;
}

/** The `[stderr]` marker always stays, so its line numbers keep meaning something. */
function keepMarker(chosen) {
  const keep = new Set([0]);
  for (const index of chosen) keep.add(index + 1);
  return keep;
}

/** Which lines of one stream to send: the opening, the closing, and anything that looks wrong. */
function choose(lines, level) {
  const count = lines.length;
  const keep = new Set();
  for (let i = 0; i < Math.min(level.first, count); i++) keep.add(i);
  for (let i = Math.max(0, count - level.last); i < count; i++) keep.add(i);
  if (level.most === 0) return keep;

  // The budget is counted in spots, so a log where every line looks important cannot swallow
  // it whole: we spend it on failures first and on summaries with whatever is left.
  const widest = level.around * 2 + 1;
  let room = Math.max(1, Math.floor(level.most / widest));
  const failures = pick(firstMatch(lines, STRONG), room);
  for (const spot of failures) addWindow(keep, spot, level.around, count);
  room -= failures.length;
  if (room > 0) {
    const summaries = firstMatch(lines, SOFT).filter((spot) => !STRONG.test(lines[spot].text));
    for (const spot of pick(summaries, room)) addWindow(keep, spot, level.around, count);
  }
  return keep;
}

function firstMatch(lines, pattern) {
  const spots = [];
  for (let i = 0; i < lines.length; i++) if (pattern.test(lines[i].text)) spots.push(i);
  return spots;
}

/**
 * At most `room` of these lines. When there are more failures than we can afford, the earliest
 * and the last ones are kept: the first failure usually explains the rest, and the last one is
 * what the person was waiting for.
 */
function pick(spots, room) {
  if (spots.length <= room) return spots;
  const front = Math.ceil(room / 2);
  const back = room - front;
  return [...spots.slice(0, front), ...spots.slice(spots.length - back)];
}

function addWindow(keep, spot, around, count) {
  const from = Math.max(0, spot - around);
  const to = Math.min(count - 1, spot + around);
  for (let i = from; i <= to; i++) keep.add(i);
}

/** Lines kept, with a marker wherever lines were dropped so the numbers stay honest. */
function renderKept(entries, keep, widest) {
  const pieces = [];
  let index = 0;
  while (index < entries.length) {
    if (keep.has(index)) {
      pieces.push(oneLine(entries[index].text, widest));
      index++;
      continue;
    }
    const from = index;
    while (index < entries.length && !keep.has(index)) index++;
    const dropped = index - from;
    // One missing line is cheaper to keep than to describe: the mark would be longer.
    pieces.push(dropped === 1
      ? oneLine(entries[from].text, widest)
      : `[... ${comma(dropped)} lines left out: ${comma(entries[from].n)}-${comma(entries[index - 1].n)} ...]`);
  }
  return pieces.join('\n');
}

/**
 * One line, cut down to `widest`. A progress bar redraws itself with carriage returns, so only
 * the last state is worth reading; a line wider than any person reads is cut in the middle,
 * where the interesting ends are kept and the middle goes.
 */
function oneLine(line, widest) {
  const rewrite = line.lastIndexOf('\r');
  const flat = rewrite === -1 ? line : line.slice(rewrite + 1);
  if (flat.length <= widest) return flat;
  const edge = Math.max(1, Math.floor(widest / 2));
  const gone = flat.length - edge * 2;
  return `${flat.slice(0, edge)}[... ${comma(gone)} characters left out of this line ...]${flat.slice(flat.length - edge)}`;
}

/**
 * Is this command one whose output is a log we may cut? Every part of it has to be either a
 * log maker or something that prints nothing, and at least one part has to make a log. A part
 * we do not recognise gives the whole command up, and so does any reading anywhere in it,
 * including after a pipe: `npm test | grep FAIL` was filtered on purpose.
 */
function commandMakesLog(command) {
  if (typeof command !== 'string') return false;
  const text = command.trim();
  if (text === '') return false;
  // A quote we cannot pair means we might split the command in the wrong place, and a wrong
  // split could hide a reader.
  if (countOf(text, "'") % 2 === 1 || countOf(text, '"') % 2 === 1) return false;
  if (/(^|[\s;|&])xargs\b/.test(text)) return false; // it runs programs we cannot see
  const heredoc = text.includes('<<');

  let log = false;
  for (const part of splitCommands(text)) {
    const kind = partKind(part, heredoc);
    if (kind === 'read' || kind === 'no') return false;
    if (kind === 'log') log = true;
  }
  return log;
}

/** What one part of a command does: 'log', 'harmless', 'read' or 'no' (unknown). */
function partKind(part, heredoc) {
  const words = part.text.split(/[ \t]+/).filter(Boolean);
  const program = programOf(words);
  if (!program) return 'harmless';
  const name = program.word.slice(program.word.lastIndexOf('/') + 1);
  const rest = program.rest;
  const sub = rest.find((word) => !word.startsWith('-')) || '';

  if (INTERPRETERS.has(name)) {
    if (heredoc || rest.some((word) => ONE_LINER.has(word))) return 'read';
    // `python -m pytest` builds; `python -m some_module` we cannot judge.
    const at = rest.indexOf('-m');
    if (at !== -1) return MODULES_THAT_BUILD.test(rest[at + 1] || '') ? 'log' : 'no';
    return 'log'; // a script file, whatever it is called
  }
  if (name === 'git') {
    if (HARMLESS_GIT.has(sub)) return 'harmless';
    if (GIT_READERS.has(sub)) return 'read';
    if (sub === 'log' && rest.some((word) => word === '-p' || word === '-u' || word.startsWith('--patch'))) return 'read';
    return 'no';
  }
  if (HARD_READERS.has(name)) return 'read';
  if (name === 'head' || name === 'tail') return part.piped ? 'harmless' : 'read';
  if (SOFT_READERS.has(name)) return part.piped ? 'no' : 'read';
  if (CONTAINERS.has(name)) return CONTAINER_LOGS.has(sub) ? 'log' : 'no';
  if (name === 'kubectl') return sub === 'logs' ? 'log' : 'no';
  if (PRINTS_CONTENT.has(name)) {
    const content = PRINTS_CONTENT.get(name);
    if (content.has(sub)) return 'no';
    if (sub === 'audit' && rest.includes('--json')) return 'no';
    return 'log';
  }
  if (LOG_MAKERS.has(name)) return 'log';
  if (HARMLESS.has(name)) return 'harmless';
  // A file descriptor left over from splitting on `2>&1` is not a program.
  if (ONLY_DIGITS.test(name)) return 'harmless';
  // A path we do not know is most likely a script of the person's own.
  if (program.word.includes('/')) return 'log';
  return 'no';
}

function countOf(text, character) {
  let count = 0;
  let at = text.indexOf(character);
  while (at !== -1) {
    count++;
    at = text.indexOf(character, at + 1);
  }
  return count;
}

/** Split on the characters that start a new command, keeping track of what follows a pipe. */
function splitCommands(command) {
  const parts = [];
  let current = '';
  let piped = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '\r' || ch === '(' || ch === ')') {
      parts.push({ text: current, piped });
      piped = ch === '|';
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push({ text: current, piped });
  return parts;
}

/** The program a piece of command runs, after the wrappers and settings in front of it. */
function programOf(words) {
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (WRAPPERS.has(word)) continue;
    if (SHELL_WORDS.has(word)) continue;
    if (ASSIGNMENT.test(word)) continue;
    if (word.startsWith('-')) continue;
    if (PUNCTUATION_ONLY.test(word)) continue;
    return { word, rest: words.slice(i + 1) };
  }
  return null;
}

// ---------------------------------------------------------------- WebFetch: a page of markdown

function pageText(response) {
  if (typeof response === 'string') return response;
  if (response && typeof response === 'object' && !Array.isArray(response) && typeof response.result === 'string') return response.result;
  return '';
}

const PICTURE_ONLY = /^\s*(?:!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>|\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\))\s*$/i;
const TAG_ONLY = /^\s*<\/?[a-z][a-z0-9-]*(\s[^>]*)?\/?>\s*$/i;
const LINK_ONLY = /^\s*(?:[-*+]\s+)?(?:\[[^\]]*\]\([^)]*\)|<a\b[^>]*>.*<\/a>)\s*$/i;
// A line that is nothing but browser chrome. The wording has to start the line, because a page
// explaining cookies is full of the word "cookie" and those sentences are the page.
const CHROME = /^\s*(?:skip to (?:the )?(?:main )?content|accept all(?: cookies)?|manage (?:your )?(?:cookie )?(?:preferences|settings|consent)|(?:we|this (?:site|website)|our site) uses? cookies\b.*|subscribe to our newsletter)\s*[.!:]?\s*$/i;
const HEADING = /^#{1,6}\s+\S|<h[1-6][\s>]/i;
const TAGS = ['script', 'style', 'svg', 'noscript'];

function shortenPage({ response, text }) {
  const shape = pageShape(response);
  if (!shape) return null;

  const lines = text.split('\n').map((line, i) => ({ n: i + 1, text: line }));
  const lower = text.toLowerCase();
  const closed = new Set(TAGS.filter((tag) => lower.includes(`</${tag}`)));
  const kept = collapseBlanks(dropRepeats(dropLinkRuns(cleanLines(lines, closed))));
  const page = kept.map((line) => line.text).join('\n');

  let body = page;
  let rest = [];
  let leftOut = 0;
  if (page.length > PAGE_LIMIT) {
    const cut = cutPage(kept);
    if (page.length - cut.size >= PAGE_OUTLINE_FEWEST) {
      body = cut.body;
      rest = cut.rest;
      leftOut = text.length - cut.size;
    }
  }

  const outline = rest.length === 0 ? [] : outlineOf(rest, leftOut);
  const before = text.length;
  const made = withNote({ before, build: (note) => [`${note}\n${body}`, ...outline] });
  if (made.size > before * (1 - MUST_SAVE)) return null;

  const next = made.parts.filter((part) => part !== '').join('\n');
  return {
    response: typeof response === 'string' ? next : { ...response, result: next },
    before,
    after: next.length,
  };
}

function pageShape(response) {
  if (typeof response === 'string') return true;
  if (response && typeof response === 'object' && !Array.isArray(response) && typeof response.result === 'string') return true;
  return false;
}

/**
 * Script, style and svg leftovers, and single tag lines, are not page content. Inside a code
 * fence every line is content, whatever it looks like: a sample that mentions `<style>` is the
 * page's point. A tag is only treated as opening a block when the page closes it somewhere, so
 * one stray mention cannot swallow the rest.
 */
function cleanLines(lines, closed) {
  const kept = [];
  let skipping = '';
  let fence = false;
  for (const line of lines) {
    const lower = line.text.toLowerCase();
    if (countOf(lower, '```') % 2 === 1) fence = !fence;
    if (skipping) {
      if (lower.includes(`</${skipping}`)) skipping = '';
      continue;
    }
    if (fence) {
      kept.push(line);
      continue;
    }
    const opened = TAGS.find((tag) => closed.has(tag) && lower.includes(`<${tag}`));
    if (opened) {
      if (!lower.includes(`</${opened}`)) skipping = opened;
      continue;
    }
    if (TAG_ONLY.test(line.text)) continue;
    if (PICTURE_ONLY.test(line.text)) continue;
    if (CHROME.test(line.text)) continue;
    kept.push(line);
  }
  return kept;
}

/**
 * Four or more lines in a row that are only links are a menu, not the page: they go, but they
 * leave a mark with their line numbers, because a menu is still a list of where things are.
 * On an index page the links are the content, so when they are most of the text none of them go.
 */
function dropLinkRuns(lines) {
  let total = 0;
  let linked = 0;
  for (const line of lines) {
    total += line.text.length;
    if (LINK_ONLY.test(line.text)) linked += line.text.length;
  }
  if (total > 0 && linked * 2 > total) return lines;

  const kept = [];
  let index = 0;
  while (index < lines.length) {
    if (!LINK_ONLY.test(lines[index].text)) {
      kept.push(lines[index]);
      index++;
      continue;
    }
    let end = index;
    while (end < lines.length && LINK_ONLY.test(lines[end].text)) end++;
    const run = lines.slice(index, end);
    if (run.length < 4) kept.push(...run);
    else kept.push({ n: run[0].n, text: linkMark(run) });
    index = end;
  }
  return kept;
}

function linkMark(run) {
  const count = run.length;
  return `[... ${comma(count)} lines of links left out: ${comma(run[0].n)}-${comma(run[count - 1].n)} ...]`;
}

/** A block that appears word for word a second time adds nothing the first copy did not. */
function dropRepeats(lines) {
  const seen = new Set();
  const kept = [];
  let block = [];
  const flush = () => {
    const key = block.map((line) => line.text.trim()).join('\n');
    if (key.length > 60 && seen.has(key)) {
      block = [];
      return;
    }
    if (key.length > 60) seen.add(key);
    for (const line of block) kept.push(line);
    block = [];
  };
  for (const line of lines) {
    if (line.text.trim() === '') flush();
    else block.push(line);
  }
  flush();
  return kept;
}

/** Three blank lines in a row say nothing that one does not. */
function collapseBlanks(lines) {
  const kept = [];
  let blanks = 0;
  for (const line of lines) {
    if (line.text.trim() === '') {
      blanks++;
      if (blanks > 2) continue;
    } else {
      blanks = 0;
    }
    kept.push(line);
  }
  return kept;
}

/**
 * The opening of the page, cut at a line end and never in the middle of an open code fence,
 * which would make the rest read as prose.
 */
function cutPage(lines) {
  let size = 0;
  let count = 0;
  let fence = false;
  for (const line of lines) {
    const add = line.text.length + 1;
    if (count > 0 && size + add > PAGE_KEEP) break;
    size += add;
    count++;
    if (countOf(line.text, '```') % 2 === 1) fence = !fence;
  }
  const keptLines = lines.slice(0, count);
  let body = keptLines.map((line) => line.text).join('\n');
  if (fence) body += '\n```';
  return { body, size, rest: lines.slice(count) };
}

/** What is left of the page, as a list of headings the reader can jump to in the full copy. */
function outlineOf(rest, leftOut) {
  const headings = [];
  for (const line of rest) {
    if (!HEADING.test(line.text)) continue;
    headings.push(line);
    if (headings.length > MOST_HEADINGS) break;
  }
  const head = `[... ${comma(Math.max(0, leftOut))} characters left out. What follows, by line number in the full copy:]`;
  const rows = headings.slice(0, MOST_HEADINGS).map((line) => {
    const title = line.text.trim().replace(/\s+/g, ' ').slice(0, 100);
    return `  ${comma(line.n)}  ${title}`;
  });
  const more = headings.length > MOST_HEADINGS ? [`  [... and more headings, one per section]`] : [];
  return [head, ...rows, ...more];
}

// ---------------------------------------------------------------- MCP: a list of records as JSON

// A caller that may write this content back needs it exactly as it came.
const KEEP_WHOLE = /read|artifact|doc|file|download|export|html|source|code/i;

function dataText(response) {
  if (typeof response === 'string') return response;
  if (!Array.isArray(response)) return '';
  const texts = [];
  for (const block of response) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') texts.push(block.text);
  }
  return texts.join('\n');
}

function toolPartOf(tool) {
  const at = tool.lastIndexOf('__');
  return at === -1 ? tool.slice('mcp__'.length) : tool.slice(at + 2);
}

function shortenData({ tool, response, text }) {
  if (KEEP_WHOLE.test(toolPartOf(tool))) return null;

  const slots = [];
  if (typeof response === 'string') {
    slots.push({ text: response });
  } else if (Array.isArray(response)) {
    for (const block of response) {
      if (!block || typeof block !== 'object' || Array.isArray(block)) return null;
      if (block.type !== 'text') continue;
      if (typeof block.text !== 'string') return null;
      slots.push({ text: block.text });
    }
  } else {
    return null;
  }
  if (slots.length === 0) return null;

  // Each text block has to be JSON on its own, or we have nothing we know how to read.
  const parsed = [];
  for (const slot of slots) {
    // A key of this name is written to the object's prototype by plain assignment, so we would
    // lose it. Leave the whole result alone rather than drop a field.
    if (slot.text.includes('__proto__')) return null;
    if (!numbersSurvive(slot.text)) return null;
    try {
      parsed.push({ text: slot.text, json: JSON.parse(slot.text) });
    } catch {
      return null;
    }
  }

  const state = { seen: new Map(), empties: false, twins: false, repeats: false, cuts: false };
  const rebuilt = parsed.map((slot) => {
    const tidied = tidy(slot.json, state, false);
    return { text: slot.text, next: JSON.stringify(tidied) };
  });
  const changed = rebuilt.some((slot) => slot.next !== slot.text);
  if (!changed) return null;

  const before = text.length;
  const made = withNote({
    before,
    extra: didThese(state),
    build: (note) => rebuilt.flatMap((slot) => (
      slot.next === slot.text ? [slot.text] : [`${note}\n${slot.next}`]
    )),
  });
  if (made.size > before * (1 - MUST_SAVE)) return null;

  const texts = rebuilt.map((slot, index) => (slot.next === slot.text ? slot.text : made.parts[index]));
  let taken = 0;
  const next = typeof response === 'string' ? texts[0] : response.map((block) => {
    if (!block || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') return block;
    const replacement = texts[taken] ?? block.text;
    taken++;
    return { ...block, text: replacement };
  });
  return { response: next, before, after: made.size };
}

function empty(value) {
  if (value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

/**
 * Every number in the text has to come back with the same value it went in with. A 64-bit id
 * is read as a float and written back with its last digits changed, which would hand an agent
 * the wrong record to write to; a number too large for a float comes back as null. Ordinary
 * decimals are fine, so a server that writes 1.0 instead of 1 costs nothing.
 */
function numbersSurvive(text) {
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i += 2;
      else {
        if (ch === '"') inString = false;
        i++;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      i++;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '-') {
      const from = i;
      while (i < text.length && NUMBER_CHARACTER.test(text[i])) i++;
      if (!numberSurvives(text.slice(from, i))) return false;
      continue;
    }
    i++;
  }
  return true;
}

const NUMBER_CHARACTER = /[0-9.eE+-]/;

function numberSurvives(literal) {
  // Up to fifteen digits always fit a float exactly; sixteen or more may not, and if it does
  // not, the number we write back is a different number.
  if (digitsIn(literal) >= 16) return false;
  const value = Number(literal);
  // Too large for a float: writing it back turns the field into null.
  if (!Number.isFinite(value)) return false;
  // Negative zero is written back as zero.
  if (value === 0 && literal.startsWith('-')) return false;
  return true;
}

function digitsIn(literal) {
  let digits = 0;
  for (const ch of literal) if (ch >= '0' && ch <= '9') digits++;
  return digits;
}

/**
 * What was really done to this result, in the note's own words. Only what happened is named:
 * a note that mentions something we did not do is a note nobody can trust.
 */
function didThese(state) {
  const done = [];
  if (state.empties) done.push('Empty fields (null, "", [] or {}) were left out');
  if (state.twins) done.push('HTML copies of plain text were left out');
  if (state.repeats) done.push('Records that repeated one above them now say same_as_above');
  if (state.cuts) done.push('Long texts inside lists were cut');
  return done.length === 0 ? '' : `${done.join('. ')}.`;
}

function filled(value) {
  return typeof value === 'string' && value !== '';
}

/** An HTML copy of a field we already have as plain text is the same characters twice. */
function htmlTwin(record, key) {
  if (key === 'html') return filled(record.plain_text) || filled(record.text) || filled(record.markdown);
  if (!key.endsWith('_html')) return false;
  const base = key.slice(0, -'_html'.length);
  return filled(record[base]) || filled(record[`${base}_text`]) || filled(record[`${base}_plain_text`]);
}

/**
 * The same records, without the parts that repeat. Everything that carries meaning - numbers,
 * booleans, ids, dates, cursors - is left exactly where it was.
 */
function tidy(value, state, insideList) {
  if (Array.isArray(value)) {
    // A single item is a record somebody asked for by name, so its text stays whole.
    const list = value.length >= 3 && value.every((item) => item && typeof item === 'object' && !Array.isArray(item));
    return value.map((item) => tidy(item, state, list));
  }
  if (typeof value === 'string') {
    if (!insideList || value.length <= LONG_STRING) return value;
    state.cuts = true;
    const gone = value.length - LONG_STRING_KEEP;
    return `${value.slice(0, LONG_STRING_KEEP)} [... ${comma(gone)} characters left out, see the full copy]`;
  }
  if (!value || typeof value !== 'object') return value;

  const record = {};
  for (const [key, held] of Object.entries(value)) {
    if (empty(held)) {
      state.empties = true;
      continue;
    }
    // Only inside a list: a single record may be read, edited and written back, and then its
    // formatting has to still be there.
    if (insideList && htmlTwin(value, key)) {
      state.twins = true;
      continue;
    }
    record[key] = tidy(held, state, insideList);
  }

  // A record that already appeared in full, identically, only needs to point at itself.
  const id = record.id;
  if (typeof id === 'string' || typeof id === 'number') {
    const mark = JSON.stringify(record);
    const first = state.seen.get(id);
    if (first === undefined) state.seen.set(id, mark);
    else if (first === mark) {
      state.repeats = true;
      const stub = { id: record.id };
      if (typeof record.name === 'string') stub.name = record.name;
      else if (typeof record.title === 'string') stub.title = record.title;
      stub.same_as_above = true;
      return stub;
    }
  }
  return record;
}
