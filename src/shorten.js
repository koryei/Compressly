// Makes a very large tool result smaller before an AI reads it. The caller saves the complete
// original first; what we return says where it is.
//
// The rule that matters: the reader must always be able to tell what is missing. In logs and pages
// every line is either there word for word and in order, or inside a mark that gives its line
// numbers. In a log only a line of an often repeated kind may go inside a mark. Whenever we can't
// promise that, the answer is null and the result is left as it was.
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
    const kind = tool === 'Bash' ? 'log' : tool === 'WebFetch' ? 'page' : /^mcp__.+$/.test(String(tool)) ? 'data' : null;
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
    if (!/^mcp__.+$/.test(String(tool))) return '';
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

/** Puts the note on a result. `after` counts the text with the placeholder; the real path replaces it later. */
function noted(tool, before, leftOut, build) {
  const response = build(`[Compressly shortened this result, which was ${comma(before)} characters. ${leftOut} `
    + `The full copy is at ${FULL_COPY}. Open it before relying on, or writing back, anything left out.]`);
  return { response, after: fullText({ tool, response }).length };
}

/** A text as numbered lines. The empty piece after a final new line is not a line of the file. */
function linesOf(text) {
  const lines = text.split('\n');
  const ended = lines.length > 1 && lines.at(-1) === '';
  if (ended) lines.pop();
  return { lines: lines.map(withoutReturns), end: ended ? '\n' : '' };
}

/** A line without the carriage returns at its end. A loop, because a pattern for this takes seconds on a long run of them. */
function withoutReturns(line) {
  let end = line.length;
  while (line[end - 1] === '\r') end--;
  return line.slice(0, end);
}

// ---------------------------------------------------------------- Bash: build, test and install logs

// ANSI escape codes (including colon-separated SGR and 8-bit C1 CSI) are stripped before judging a line so coloured failures, diffs and file paths are never missed.
const ANSI = /(?:\x1b\[|\x9b)[0-9;:?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const stripAnsi = (text) => (text.includes('\x1b') || text.includes('\x9b') ? text.replace(ANSI, '') : text);
// Expand leading tabs to 8-column terminal tab stops so a tab-indented detail line stays deeper than space indents.
function indentOf(line) {
  let width = 0;
  for (const ch of line) {
    if (ch === ' ') width++;
    else if (ch === '\t') width += 8 - (width % 8);
    else break;
  }
  return width;
}

// What a reader must see. Deliberately broad: a false alarm costs a few characters; a missed
// failure misleads the reader.
const FAILURE = new RegExp([
  'error|err!|^ {0,8}ERR\\b|exception|fail|fatal|panic|traceback|abort|killed|segmentation fault|segfault|core dumped|undefined reference',
  'denied|refused|time[ds]?[ _-]?out|cannot|can\'t|could ?n[o\']t|unable|not[ _]found|missing|conflict|rejected|not ok',
  'mismatch|crash(?:ed)?|\\boom\\b|corrupt(?:ed)?',
  'destroyed|replaced|deleted|[✖✗✘✕×●❌⨯]',
  'warn|invalid|unhandled|unresolved|not met|undefined:|declared and not used|too many arguments|no such file|data race|multiple definition',
  'exit(?:ed)?(?: with)?(?: code| status)?[ :=]{0,3}-?[1-9]',
  '(?:expected|actual|got|want) ?:',
  '^E {3}', // pytest's explanation lines
  '^[ \\t]{0,12}[ew]: ', // Kotlin's errors and warnings
].join('|'), 'i');
// A place in a file: "path.ext:12", "path.ext(12)", "path.ext(12,5)", "Makefile:12:", or Python's File "path", line 12.
const POSITION = /[\w-]\.[A-Za-z]\w{0,15}(?::\d|\(\d{1,9}(?:,\d{1,9})?\))|\b(?:Makefile|Dockerfile|Jenkinsfile|Vagrantfile|Rakefile|Gemfile|Procfile|Justfile):\d|\bFile "[^"\n]+", line \d/;
// Lines of a comparison: added, removed, or pointed at. Not the "---" that go test starts a result with.
const COMPARED = /^[ \t]*(?:\+(?!\+\+)|-(?!--)|>(?: {3}| +\d+ \|))/;
// How the run as a whole went: a label and its number alone (not "test 4 ok"), or "12 passed".
const TOTALS = /^[ \t]{0,8}(?:[#ℹ] ?)?(?:tests?|test (?:suites|files)|suites|snapshots|pass(?:ed)?|skipped|todo|cancelled|total|duration(?:_ms)?|time)\b[ :]{0,8}\d[\d.,]{0,12} ?(?:ms|s)?[ \t]{0,8}$|(?<!\w)\d{1,9} (?:passed|passing|skipped|pending|failing|tests?\b)|^[ \t]{0,8}Tests:/i;
// docker build puts its step number and the time in front of what a command printed.
const DOCKER_STEP = /^#\d{1,4} +(?:\d{1,6}\.\d{1,4} )?/;

// ---- the kind of a line

const REPEATS = 8; // a kind of line seen fewer times than this is never left out
const LONG_LINE = 500; // nor is a line longer than this
const WORD = /[^\s()[\]{},;:="'<>|]+/g;
const WEB_REQUEST = /\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|HTTP|status)\b/i;
const HTTP_BAD = /(?<![\w.])[45]\d\d(?!\w|\.\d)/;
// Status stems inside snake_case / camelCase identifiers that keep rare anomalous lines distinct from healthy ones.
const ANOMALY_STEM = /err|fail|warn|corrupt|mismatch|crash|broken|invalid|bad|denied|refus|miss|lost|leak|stale|dirty|timeout|panic|abort|segfault|oom/i;

/** One word of a line with what changes from line to line taken out. Plain words are what tell lines apart, so they stay. */
function general(word) {
  // Numeric fractions such as "0/10" vs "10/10" carry zero-vs-nonzero meaning and are not file paths.
  if (/^\d+\/\d+$/.test(word)) return word.replace(/\d+/g, (number) => (number === '0' ? '0' : '9'));
  if (/[/\\]/.test(word)) return '\x01'; // a path
  if (/^(?:0x[0-9a-f]+|(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{6,})$/i.test(word)) return '\x02'; // a hex id
  // A name from code: camelCase, snake_case, file.ext. Keep words carrying anomaly stems or all-caps states.
  if (/[a-z]/.test(word) && /[a-z][A-Z]|_[A-Za-z0-9]|[A-Za-z]\.[A-Za-z]/.test(word) && !ANOMALY_STEM.test(word)) return '\x03';
  return word.replace(/\d+(?:\.\d+)*/g, (number) => (number === '0' ? '0' : '9')); // "0 files" is not "7 files"
}

/** The kind of a line, or null when it has to be treated as one of a kind. */
function kindOf(line) {
  const plain = stripAnsi(line);
  if (plain.length > LONG_LINE) return null;
  const shape = plain.replace(WORD, general).replace(/\s+/g, ' ').trim();
  // With no plain word left (a lone name, a row of dots) we can't say two lines are alike.
  if (shape && !/[A-Za-z]{2}/.test(shape)) return null;
  // In a request log the 404 or 500 is the point.
  const failed = WEB_REQUEST.test(plain) ? HTTP_BAD.exec(plain)?.[0] : undefined;
  return failed ? `${shape} ${failed}` : shape;
}

/**
 * Which lines must stay whatever the room. A line may go only when its kind repeats often and there
 * is nothing in it, or around it, to notice.
 */
function mustKeep(lines) {
  const kinds = lines.map(kindOf);
  const seen = new Map();
  for (const kind of kinds) seen.set(kind, (seen.get(kind) ?? 0) + 1);
  const keep = kinds.map((kind) => kind === null || seen.get(kind) < REPEATS);

  let block = Infinity; // the indent of the line whose indented details we are inside
  let captured = false; // inside what pytest saved from a failing test
  lines.forEach((line, i) => {
    const bare = stripAnsi(line).replace(DOCKER_STEP, '');
    const indent = indentOf(bare);
    captured = /^-{3,} Captured /.test(bare) || (captured && !/^(?:_{3}|={3})/.test(bare));
    if (captured || TOTALS.test(bare) || COMPARED.test(bare)) keep[i] = true;
    // Everything indented under a failure belongs to it (stack frames, a diff, a code excerpt), and
    // so does the first line after, which is often the error's own name.
    if (block !== Infinity) {
      keep[i] = true;
      if (bare.trim() && indent <= block) block = Infinity;
    }
    const httpError = WEB_REQUEST.test(bare) && HTTP_BAD.test(bare);
    if (!FAILURE.test(bare) && !POSITION.test(bare) && !httpError) return;
    block = Math.min(block, indent);
    for (let near = Math.max(0, i - 2); near <= Math.min(lines.length - 1, i + 2); near++) keep[near] = true;
  });
  return keep;
}

// ---- redrawn lines

// What a progress display is made of: a percentage, a counter, a size, a bar or a spinner.
const PROGRESS = /\d ?%|\d ?\/ ?\d|\d ?[KMG]i?B\b|[=#>.█▓▒░━-]{3}|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;
// Numbers with their units, and "eta": the parts of a progress display that are not its label.
const AMOUNTS = /\d[\d.:]*(?: ?(?:[KMGT]i?B|B|ms|s|m|h|it)(?:\/s)?(?![A-Za-z]))?|(?<![A-Za-z])eta(?![A-Za-z])/gi;
const wordsOf = (text) => text.replace(AMOUNTS, ' ').match(/\p{L}+/gu) ?? [];

/** A line redrawn with carriage returns shows only its last state, when all it drew before was progress. */
function lastRedraw(line) {
  if (!line.includes('\r')) return line;
  const pieces = line.split('\r');
  const last = pieces.pop();
  const label = new Set(wordsOf(stripAnsi(last)));
  const onlyProgress = (piece) => {
    const clean = stripAnsi(piece);
    if (!clean.trim()) return true;
    const words = wordsOf(clean);
    return PROGRESS.test(clean) && !FAILURE.test(clean) && words.length <= 4 && words.every((word) => label.has(word));
  };
  return pieces.every(onlyProgress) ? last : line;
}

// ---- cutting

// The opening and the end of a log that are kept, from roomy to tight.
const ROOM = [[30, 40], [15, 25], [5, 10]];

/** The lines that must stay, plus the opening and the end. Everything else becomes numbered marks. */
function cutLog({ lines, end, must }, first, [head, tail]) {
  const keep = must.map((needed, i) => needed || i < head || i >= lines.length - tail);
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
  // Claude Code kept it elsewhere, it failed, never finished, or is a picture: not ours to touch.
  const hasExit = response.exitCode !== undefined && response.exitCode !== null && response.exitCode !== '';
  if (response.isImage || response.interrupted || response.persistedOutputPath || response.backgroundTaskId
    || Boolean(response.isError) || (hasExit && Number(response.exitCode) !== 0)) return null;
  if (commandKind(input?.command) !== 'log') return null;

  const prepare = (stream) => {
    const { lines, end } = linesOf(stream);
    const shown = lines.map(lastRedraw);
    return { lines: shown, end, must: mustKeep(shown), redrawn: shown.some((line, i) => line !== lines[i]) };
  };
  const out = prepare(stdout);
  // A short error stream stays exactly as it is.
  const err = stderr.length > 2_000 ? prepare(stderr) : null;
  const errStart = text.slice(0, text.length - stderr.length).split('\n').length;

  for (const room of ROOM) {
    const main = cutLog(out, 1, room);
    const errors = err && cutLog(err, errStart, room);
    const dropped = main.dropped + (errors?.dropped ?? 0);
    const redrawn = Boolean(out.redrawn || err?.redrawn);
    if (!dropped && !redrawn) continue;
    const redraws = redrawn ? 'Redrawn progress lines show their last state.' : '';
    const what = dropped
      ? `${comma(dropped)} lines of kinds that repeat many times were left out, so an unusual line should still be here, `
        + `but open the copy if something seems missing; each mark gives their line numbers.${redraws ? ` ${redraws}` : ''}`
      : redraws;
    const made = noted('Bash', text.length, what,
      (note) => ({ ...response, stdout: `${note}\n${main.text}`, stderr: errors ? errors.text : stderr }));
    if (made.after <= SMALLEST) return made;
  }
  return null; // what must stay is too long on its own: better all of it than some of it
}

// ---------------------------------------------------------------- Bash: is this surely a log?

// Parts of a command that print nothing anyone would need back. `export` and `set` are judged by their words.
const HARMLESS = new Set(['cd', 'echo', 'true', 'sleep', 'mkdir']);
const WRAPPERS = new Set(['sudo', 'time', 'env', 'nohup', 'timeout']);
// Programs that build, test or install. '*' means whatever they are asked; a list names the subcommands.
const BUILDERS = {
  pytest: '*', tox: '*', make: '*', cmake: '*', ninja: '*', gradle: '*', gradlew: '*', mvn: '*', xcodebuild: '*',
  tsc: '*', eslint: '*', jest: '*', vitest: '*', mocha: '*', rspec: '*',
  cargo: ['build', 'test', 'check', 'clippy', 'install'], go: ['build', 'test', 'vet', 'install'],
  dotnet: ['build', 'test', 'restore'], swift: ['build', 'test'], pip: ['install'], pip3: ['install'], uv: ['sync'],
  poetry: ['install'], bundle: ['install'], composer: ['install'], rake: ['test'], terraform: ['init'],
  apt: ['install', 'update', 'upgrade'], 'apt-get': ['install', 'update', 'upgrade'], brew: ['install', 'update', 'upgrade'],
  docker: ['build', 'pull'], 'docker-compose': ['build', 'pull', 'up'],
};
// Builders whose plain words name what to run, and a target can be anything.
const TAKES_TARGETS = new Set(['make', 'gradle', 'gradlew', 'mvn', 'cmake', 'ninja', 'xcodebuild']);
const NPX = new Set(['jest', 'vitest', 'tsc', 'eslint', 'playwright', 'mocha', 'cypress', 'next', 'vite']);
// A script or script name that says what it is: "run-tests.sh", "build:prod". Not "latest".
const NAMED = /(?:^|[-_.:])(?:tests?|build|lint|check|typecheck|compile|install|ci)(?:$|[-_.:])/i;
// A target or script name with one of these hands you something to read, whatever else it says.
const SHOWS = /print|show|dump|list|logs|export|report|config|propert|dependenc|tree|env|data|help|effective|tasks|projects|read|inspect|view|\bcat\b|explain|\binfo\b/i;
// Options that turn a builder into something that prints content to be read.
const PRINTS = /^--?(?:print|show|list|dump|dry-run|just-print|help|collect|json|version|fixtures|markers|explain|setup-show|(?:co|report)(?:=|$))/i;
// Options that stand alone. Any other option before a subcommand may be taking the next word as its value.
const ALONE = /^(?:\+[\w.-]+|-[yqsvr]+|--(?:yes|quiet|silent|verbose|no-color|offline|prefer-offline|no-progress|recursive|workspaces|frozen-lockfile|immutable)|--[\w-]+=.*)$/;

const runs = (name) => NAMED.test(name) && !SHOWS.test(name);

/** The first word that isn't an option: '' when there is none, null when we can't tell which word it is. */
function subcommand(args) {
  for (const arg of args) {
    if (!/^[-+]/.test(arg)) return arg;
    if (!ALONE.test(arg)) return null;
  }
  return '';
}

/** True when an option asks for output meant for another program: a JSON, XML, JUnit, TAP or SARIF report. */
function forPrograms(args) {
  return args.some((arg, i) => {
    if (/^--?[\w-]*(?:json|xml|junit|sarif)/i.test(arg)) return true;
    if (!/^(?:-[foR]|--?[\w-]*(?:format|reporter|output))/i.test(arg)) return false;
    const value = arg.includes('=') ? arg : /^-[foR]./.test(arg) ? arg.slice(2) : args[i + 1] ?? '';
    return /json|xml|junit|tap|sarif/i.test(value);
  });
}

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
  if (/`|\$\(|<<|<\(|>\(/.test(command)) return null;
  const parts = [];
  let words = [];
  let word = null;
  let quote = '';
  let piped = false;
  let toFile = ''; // 'in' after <, 'out' after > or &>
  let readsStdin = false;
  const endWord = () => {
    if (word === null) return;
    if (toFile) {
      if (toFile === 'in' && word !== '/dev/null') readsStdin = true;
      toFile = '';
    } else words.push(word);
    word = null;
  };
  const endPart = (pipe) => {
    endWord();
    if (toFile === 'in') readsStdin = true;
    toFile = '';
    if (words.length) parts.push({ words, piped, readsStdin });
    words = [];
    piped = pipe;
    readsStdin = false;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (quote === '"' && ch === '\\' && i + 1 < command.length) {
        const next = command[++i];
        if (next !== '\n') word += next;
      } else if (ch === quote) quote = '';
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
      toFile = ch === '<' ? 'in' : 'out';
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

/** True when `head` or `tail` only reads stdin with numeric limits and names no file operands. */
function stdinFilterOnly(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^-[nc]$/.test(arg) || arg === '--lines' || arg === '--bytes') {
      if (!/^[+-]?\d+[bkmgtKMGTP]*$/.test(args[++i] ?? '')) return false;
    } else if (/^-(?:[nc][+-]?\d+|\d+|[qvz]+)$/.test(arg) || /^\+\d+$/.test(arg) || /^--(?:lines|bytes)=[+-]?\d+[bkmgtKMGTP]*$/.test(arg) || /^--(?:quiet|silent|verbose|zero-terminated)$/.test(arg)) {
      continue;
    } else return false;
  }
  return true;
}

function partKind({ words, piped, readsStdin = false }, depth) {
  let at = 0;
  let env = false;
  while (at < words.length) {
    if (/^[A-Za-z_]\w*=/.test(words[at])) at++;
    else if (WRAPPERS.has(words[at])) {
      env ||= words[at] === 'env';
      at++;
      while (/^(-|\d)/.test(words[at] ?? '')) at++; // the wrapper's own options
    } else break;
  }
  const [program, ...args] = words.slice(at);
  if (program === undefined) return env ? null : 'harmless'; // a bare `env` prints every variable
  if (HARMLESS.has(program)) return 'harmless';
  // Bare `set` and `export` print the variables too. Setting one, or a shell option, prints nothing.
  if (program === 'export') return args.length && args.every((arg) => /^[A-Za-z_]\w*=/.test(arg)) ? 'harmless' : null;
  if (program === 'set') return /^[-+]/.test(args[0] ?? '') && !/^[-+]o?$/.test(args.join(' ')) ? 'harmless' : null;
  const name = program.slice(program.lastIndexOf('/') + 1);
  if (name === 'head' || name === 'tail') return piped && !readsStdin && stdinFilterOnly(args) ? 'harmless' : null;
  if (depth > 2 || program.startsWith('-') || forPrograms(args) || args.some((arg) => PRINTS.test(arg))) return null;

  const log = (yes) => (yes ? 'log' : null);
  const script = (file = '') => log(runs(file.slice(file.lastIndexOf('/') + 1)));
  const inner = (rest) => (rest.length ? partKind({ words: rest, piped, readsStdin }, depth + 1) : null);
  const after = (word) => args.slice(args.indexOf(word) + 1);
  /** The arguments from the script's name on, past options known to take no value. */
  const fromScript = (alone) => {
    const found = args.findIndex((arg) => !alone.test(arg));
    return found < 0 ? [] : args.slice(found);
  };

  if (['bash', 'sh', 'zsh', 'dash'].includes(name)) {
    const rest = fromScript(/^-[exuv]+$/);
    if (/^-[a-z]*c$/.test(rest[0] ?? '')) return commandKind(rest[1], depth + 1);
    return rest[0]?.startsWith('-') ? null : script(rest[0]);
  }
  if (name === 'python' || name === 'python3') {
    const [first, module, ...rest] = fromScript(/^-[uBOIEsSqbdv]+$/);
    if (first !== '-m') return first?.startsWith('-') ? null : script(first); // -c, -mjson.tool and the like
    if (module === 'pip') return log(subcommand(rest) === 'install');
    return log(['pytest', 'unittest', 'build'].includes(module));
  }
  if (name === 'node') {
    const rest = fromScript(/^--(?:test(?:-[\w-]+)?|enable-source-maps|no-warnings|trace-warnings|expose-gc|max-old-space-size=\d+|conditions=[\w.-]+|env-file=.*|experimental-(?:strip-types|vm-modules|test-[\w-]+))$/);
    if (rest[0]?.startsWith('-')) return null; // -e, -p, --eval=..., --import=... or an option we don't know
    // After the script's name, --test is the script's own business.
    return args.slice(0, args.length - rest.length).includes('--test') ? 'log' : script(rest[0]);
  }
  if (name === 'npx' || name === 'bunx') {
    const tool = subcommand(args);
    const tail = tool ? after(tool) : [];
    if (tail.some((arg) => !arg.startsWith('-') && SHOWS.test(arg))) return null;
    return log(NPX.has(tool) && !args.includes('list'));
  }
  if ((name === 'uv' || name === 'poetry') && subcommand(args) === 'run') return inner(after('run'));
  if (name === 'bundle' && subcommand(args) === 'exec') return inner(after('exec'));

  const sub = subcommand(args);
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
    const next = sub ? subcommand(after(sub)) : '';
    if (sub === 'run' || sub === 'run-script') return log(next && runs(next));
    if (sub === 'exec' || sub === 'dlx' || sub === 'x') return log(NPX.has(next));
    return log(sub === 'i' || sub === 't' || runs(sub) || (name === 'yarn' && sub === ''));
  }
  if (name === 'uv' && sub === 'pip') return log(subcommand(after('pip')) === 'install');
  if (name === 'docker' && sub === 'exec') {
    let rest = after('exec');
    while (rest[0]?.startsWith('-')) {
      const flag = rest[0];
      if (/^-(?:[itd]+|i?t?d?)$/.test(flag) || /^--(?:interactive|tty|detach|privileged)$/.test(flag) || /^--(?:env|env-file|workdir|user)=/.test(flag)) rest = rest.slice(1);
      else if (/^(?:-e|-w|-u|--env|--env-file|--workdir|--user)$/.test(flag)) rest = rest.slice(2);
      else return null;
    }
    return inner(rest.slice(1)); // the first word left names the container
  }
  if (name === 'docker' && sub === 'compose') {
    let rest = after('compose');
    while (rest[0]?.startsWith('-')) {
      const flag = rest[0];
      if (/^--(?:compatibility|dry-run|all-resources)$/.test(flag) || /^--(?:file|project-name|project-directory|profile|env-file|progress|ansi)=/.test(flag)) rest = rest.slice(1);
      else if (/^(?:-f|-p|--file|--project-name|--project-directory|--profile|--env-file|--progress|--ansi)$/.test(flag)) rest = rest.slice(2);
      else return null;
    }
    return log(['build', 'pull', 'up'].includes(rest[0]));
  }
  if (name === 'docker' && sub === 'buildx') return log(['build', 'bake'].includes(subcommand(after('buildx'))));
  if (name === 'make' && args.some((arg) => /^-[a-z]*[npE]|^--ev(?:a(?:l)?)?(?:=|$)/.test(arg))) return null;
  if (name === 'ninja' && args.includes('-t')) return null; // ninja's own tools for looking things up
  if (name === 'tox' && (args.includes('-l') || ['config', 'list', 'l', 'c'].includes(sub))) return null;
  if (name === 'cmake' && args.some((arg) => /^-[ELNP]|^--system-information/.test(arg))) return null;
  if (name === 'go' && args.some((arg) => /^--?(?:tool)?exec(?:=|$)/.test(arg))) return null;
  if ((name === 'gradle' || name === 'gradlew') && args.some((arg) => /^-I|^--init-script(?:=|$)/.test(arg))) return null;
  if (name === 'xcodebuild' && args.some((arg) => /^-(?:show|list|version|usage|help|export)/.test(arg))) return null;
  if (TAKES_TARGETS.has(name) && args.some((arg) => !arg.startsWith('-') && SHOWS.test(arg))) return null;
  if ((name === 'jest' || name === 'vitest') && args.includes('list')) return null;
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

/** For each line: is it part of a code block, and is the block still open after it? Follows CommonMark fence rules. */
function fences(lines) {
  let open = '';
  return lines.map((line) => {
    const match = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!open) {
      if (match) {
        const [, fence, rest] = match;
        // Backtick info strings cannot contain backticks (CommonMark), and a single-line ~~~...~~~ span is treated as prose.
        const opens = fence[0] === '`' ? !rest.includes('`') : !/~{3,}/.test(rest);
        if (opens) {
          open = fence;
          return { inside: true, stillOpen: true };
        }
      }
      return { inside: false, stillOpen: false };
    }
    // A closing fence uses the same marker, at least as long, with only optional trailing whitespace.
    if (match && match[1][0] === open[0] && match[1].length >= open.length && /^[ \t]*$/.test(match[2])) open = '';
    return { inside: true, stillOpen: open !== '' };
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
// An empty list or object is an answer ("no issues"), so only these two count as nothing.
const isEmpty = (value) => value === null || value === '';
const LEFT_OUT = {
  empties: 'empty fields (null or "") deep inside list records',
  twins: 'HTML copies of plain text fields',
  repeats: 'identical repeats of a record (marked same_as_above)',
  cuts: 'the middle of long texts in lists',
};

function shortenData(tool, response, before) {
  // Check the whole tool name after the server prefix ("mcp__server__<tool>"), even when the tool itself contains "__".
  const afterServer = tool.indexOf('__', 5);
  const namePart = afterServer >= 0 ? tool.slice(afterServer + 2) : tool.slice(5);
  if (KEEP_WHOLE.test(namePart)) return null;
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
    const made = slim(json, state, { depth: 0, key: '', inList: false });
    for (const reason of made.left) state.left.add(reason);
    slimmed.push(JSON.stringify(made.value));
  }
  if (!slimmed.some((next, i) => next !== null && next !== blocks[i].text)) return null;

  const left = Object.keys(LEFT_OUT).filter((key) => state.left.has(key)).map((key) => LEFT_OUT[key]);
  return noted(tool, before, left.length ? `Left out: ${left.join('; ')}.` : 'Only layout spacing was removed.', (note) => {
    const next = blocks.map((block, i) => (slimmed[i] === null || slimmed[i] === block.text ? block : { ...block, text: `${note}\n${slimmed[i]}` }));
    return typeof response === 'string' ? next[0].text : next;
  });
}

/**
 * False when reading and writing this JSON again would change it: a number that would be spelled
 * differently (1.50, or an id with more digits than a float holds), a key written twice or one
 * that would move, or `__proto__` (escaped or plain).
 */
function faithful(text) {
  const open = [];
  for (const [token, colon] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"([ \t\r\n]*:)?|[{}]|-?\d[\d.eE+-]*/g)) {
    if (token === '{') open.push(new Set());
    else if (token === '}') {
      if (!sameOrder(open.pop())) return false;
    } else if (colon !== undefined) {
      const key = JSON.parse(token.slice(0, -colon.length));
      if (key === '__proto__' || open.at(-1).has(key)) return false;
      open.at(-1).add(key);
    } else if (token[0] !== '"' && String(Number(token)) !== token) return false;
  }
  return true;
}

/** True when an object gives its keys back in the order written. Keys that look like whole numbers move to the front. */
function sameOrder(keys) {
  const written = [...keys];
  return Object.keys(Object.fromEntries(written.map((key) => [key, 0]))).every((key, i) => key === written[i]);
}

/**
 * A smaller copy of one value. `id` stands for the ORIGINAL value: two values get the same number
 * only when they are deeply identical, without building ever longer strings to compare. `left` holds
 * only the kinds of cuts that actually survive in the returned value.
 */
function slim(value, state, { depth, key, inList }) {
  if (Array.isArray(value)) {
    const list = inList || (value.length >= 3 && value.every(isRecord));
    const items = value.map((item) => slim(item, state, { depth: depth + 1, key, inList: list }));
    const left = new Set();
    for (const item of items) for (const reason of item.left) left.add(reason);
    return { value: items.map((item) => item.value), id: state.id(`[${items.map((item) => item.id)}`), left };
  }
  if (!isRecord(value)) {
    const id = state.id(JSON.stringify(value));
    if (!inList || typeof value !== 'string' || value.length <= LONG_TEXT) return { value, id, left: new Set() };
    return { value: middleOut(value), id, left: new Set(['cuts']) };
  }
  const fields = Object.entries(value).map(([name, held]) => [name, held, slim(held, state, { depth: depth + 1, key: name, inList })]);
  const id = state.id(`{${fields.map(([name, , made]) => `${JSON.stringify(name)}:${made.id}`)}`);

  if (typeof value.id === 'string' || typeof value.id === 'number') {
    const same = `${id} ${key}`;
    // A single record was asked for by name, so only repeats inside lists are pointed back.
    // A record of one or two fields is shorter than the note that would point back to it.
    if (inList && fields.length > 2 && state.seen.has(same)) {
      const name = typeof value.name === 'string' ? { name: value.name } : typeof value.title === 'string' ? { title: value.title } : {};
      return { value: { id: value.id, ...name, same_as_above: true }, id, left: new Set(['repeats']) };
    }
    state.seen.add(same);
  }
  const out = Object.create(null);
  const left = new Set();
  for (const [name, held, made] of fields) {
    // Outside lists and near the top, "nothing here" is often the answer itself: next_cursor: null.
    if (inList && depth > 2 && isEmpty(held)) left.add('empties');
    else if (inList && isHtmlTwin(value, name)) left.add('twins');
    else {
      out[name] = made.value;
      for (const reason of made.left) left.add(reason);
    }
  }
  return { value: out, id, left };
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
// The only tags that say nothing a plain text doesn't, and only without attributes.
const PLAIN_TAG = /<\/?(p|div|br|li|ul|ol|em|strong|b|i|span)[ \t\r\n]*\/?>/gi;

/** True when an HTML field says exactly what a plain field beside it already says. */
function isHtmlTwin(record, name) {
  const base = name === 'html' ? null : name.endsWith('_html') ? name.slice(0, -'_html'.length) : undefined;
  const html = record[name];
  if (base === undefined || typeof html !== 'string') return false;
  const untagged = html.replace(PLAIN_TAG, (tag, kind) => (/^(?:em|strong|b|i|span)$/i.test(kind) ? '' : ' '));
  // A link, a tick box, a struck-out word or an attachment says something the plain text may not.
  if (/<[a-z!/?]/i.test(untagged)) return false;
  const text = even(untagged
    .replace(/&(?:#x([0-9a-f]{1,6})|#([0-9]{1,7})|([a-z]{2,6}));/gi, (whole, hex, dec, named) => {
      if (named) return ENTITIES[named.toLowerCase()] ?? whole;
      const point = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
      return Number.isInteger(point) && point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    }));
  const plain = base === null ? [record.plain_text, record.text, record.markdown]
    : [record[base], record[`${base}_text`], record[`${base}_plain_text`]];
  return text !== '' && plain.some((other) => typeof other === 'string' && even(other) === text);
}
