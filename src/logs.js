// Reads Claude Code's local logs and keeps only the numbers the AI bill needs.
// The logs hold private conversations, so text is measured for its length and then dropped:
// nothing a person or a tool wrote is ever kept, returned or put into an error.
import { createReadStream, readFileSync, realpathSync, statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { pictureSize, pictureTokens } from './images.js';
import { isSecretFile } from './repo.js';
import { shortenLogged } from './shorten.js';

// A model name is printed, so anything that doesn't look like one is not passed on. Other providers write names
// such as "maker/model", so slashes inside are fine. One at the start would be a path on this computer.
const MODEL_NAME = /^(?=.{1,100}$)[\w.:@[\]-]+(?:\/[\w.:@[\]-]+){0,3}$/;
export const nameOf = (model) => (MODEL_NAME.test(model) ? model : 'unknown model');

// Tool, server, rules-file and skill names are printed too, so only plain ones are passed on.
const TOOL_NAME = /^[A-Za-z][\w-]{0,63}$/;
const SERVER_NAME = /^[\w. -]{1,40}$/;
const RULES_NAME = /^[\w. -]{1,60}$/;
const SKILL_NAME = /^(?=.*\w)[\w.:-]{1,64}$/;
const SKILL_FILE = /skills[\\/]+([\w.:-]{1,64})[\\/]+SKILL\.md/g;
// A command the person typed is logged as tags at the start of their line.
const COMMAND_LINE = /^\s*<command-(?:name|message)>/;
const COMMAND_NAME = /<command-name>\/?([\w.:-]{1,64})<\/command-name>/;
// Sizes of text are logged in characters. Four to a token is the usual guess and far too many for current models,
// so it is measured from the person's own logs and the guess is kept only when they show too little.
const GUESSED_RATIO = 4;
const RATIO_SAMPLES = 20;
const RATIO_CHARS = 4000; // less than this and the rest of a request drowns out what was added
const serverName = (name) => (typeof name === 'string' && SERVER_NAME.test(name) ? name : 'MCP');

/** The name a tool is listed under. All the tools of one MCP server are listed together. */
function toolName(raw) {
  if (raw.startsWith('mcp__')) return `${serverName(raw.split('__')[1])} (MCP)`;
  return TOOL_NAME.test(raw) ? raw : 'unknown';
}

/** The "projects" folders that exist: the ones CLAUDE_CONFIG_DIR names, otherwise the two usual places. */
export function logFolders(env = process.env) {
  const chosen = (env.CLAUDE_CONFIG_DIR || '').split(',').map((dir) => dir.trim()).filter(Boolean);
  const home = env.HOME || homedir();
  const configs = chosen.length ? chosen : [join(home, '.claude'), join(home, '.config', 'claude')];
  const folders = configs.map((dir) => resolve(dir, 'projects'));
  return [...new Set(folders)].filter((folder) => {
    // A folder we may not open is passed over. The error is dropped because it would show the full path.
    try { return statSync(folder).isDirectory(); } catch { return false; }
  });
}

// Only project-relative file paths without control characters are kept, so parent folders and prompt text never leak.
const BAD_PATH = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const READERS = new Set(['cat', 'head', 'tail', 'sed', 'nl', 'bat']);
const PIPE_FILTERS = new Set(['head', 'tail', 'sed', 'nl', 'cut', 'tr', 'fold', 'awk', 'grep', 'rg', 'wc', 'cat']);
const isWin = (path) => /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');

/** Canonical path on disk when it exists, otherwise the resolved path as written. */
function canonical(path) {
  try { return realpathSync(path); } catch { return resolve(path); }
}

// Coding tools work in throwaway copies of a project, in folders named by the tool. The path says which project
// a copy belongs to. A T3 Code scratch folder is named after the person's first words, so its name is never shown.
function rolledUp(path) {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const lower = parts.map((part) => part.toLowerCase());
  const find = (first, second) => lower.findIndex((part, i) => part === first && lower[i + 1] === second);
  if (find('.t3', 'scratch') !== -1) return 'T3 Code scratch';
  const t3 = find('.t3', 'worktrees');
  if (t3 !== -1 && parts[t3 + 2]) return parts[t3 + 2];
  const claude = find('.claude', 'worktrees');
  if (claude > 0 && parts[claude + 2]) return parts[claude - 1];
  return '';
}

/** The folder of the project that a git worktree was made from, or '' when `root` is not one. */
function mainRepo(root) {
  try {
    const dotGit = join(root, '.git');
    if (!statSync(dotGit).isFile()) return '';
    const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, 'utf8'))?.[1] ?? '';
    const parts = resolve(root, gitdir).split(/[\\/]/);
    const at = parts.findIndex((part, i) => part === '.git' && parts[i + 1] === 'worktrees');
    return at > 0 ? parts.slice(0, at).join('/') : '';
  } catch {
    return ''; // no .git here, or the folder is gone
  }
}

function projectName(root) {
  const repo = rolledUp(root) ? root : mainRepo(root) || root;
  const raw = rolledUp(repo) || (repo.split(/[\\/]/).filter(Boolean).pop() ?? '');
  return raw.replace(new RegExp(BAD_PATH.source, 'g'), '').trim();
}

/**
 * Turns a file path into a safe POSIX path relative to `root`, or '' when it points outside the project,
 * looks malformed, or names a file that holds secrets.
 */
function projectFile(raw, cwd, root, prefix = '') {
  if (!root || typeof raw !== 'string' || !raw.trim()) return '';
  const api = isWin(root) ? win32 : posix;
  const rel = api.relative(root, api.resolve(cwd || root, raw));
  if (!rel || rel === '.' || rel.startsWith('..') || api.isAbsolute(rel)) return '';
  const clean = (prefix ? `${prefix}/${rel}` : rel).replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!clean || clean.length > 240 || BAD_PATH.test(clean) || clean.split('/').includes('..') || isSecretFile(clean)) return '';
  if (/(^|\/)\.t3\/scratch\//i.test(clean)) return ''; // the folder name there is the person's own words
  return clean;
}

/**
 * Splits a simple read-only shell command into clauses and pipe stages, honouring single and double quotes.
 * Returns null if the command uses redirections, heredocs, command substitution, subshells, or unclosed quotes.
 */
function parseClauses(command) {
  const cleaned = command.replace(/(?:^|\s)2>(?:&\d+|\/dev\/null)(?=\s|$|[;&|])/g, ' ');
  const clauses = [];
  let stages = [];
  let words = [];
  let word = '';
  let hasWord = false;
  let unquotedSpecial = false;
  let quote = '';

  const pushWord = () => {
    if (!hasWord) return;
    words.push({ text: word, special: unquotedSpecial });
    word = '';
    hasWord = false;
    unquotedSpecial = false;
  };
  const pushStage = () => { pushWord(); if (words.length) { stages.push(words); words = []; } };
  const pushClause = () => { pushStage(); if (stages.length) { clauses.push(stages); stages = []; } };

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (quote === "'") {
      if (ch === "'") quote = '';
      else word += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') { quote = ''; continue; }
      if (ch === '\\' && i + 1 < cleaned.length) { word += cleaned[++i]; continue; }
      if (ch === '`' || (ch === '$' && cleaned[i + 1] === '(')) return null;
      if (ch === '$') unquotedSpecial = true;
      word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; hasWord = true; continue; }
    if (ch === '\\' && i + 1 < cleaned.length) { word += cleaned[++i]; hasWord = true; continue; }
    if (ch === '#' && !hasWord && !words.length) {
      const nl = cleaned.indexOf('\n', i);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === '<' || ch === '>' || ch === '`' || ch === '(' || ch === ')') return null;
    if (ch === '&') {
      if (cleaned[i + 1] !== '&') return null;
      pushClause();
      i++;
      continue;
    }
    if (ch === ';') { pushClause(); continue; }
    if (ch === '\n' || ch === '\r') { pushClause(); continue; }
    if (ch === '|') {
      if (cleaned[i + 1] === '|') return null;
      pushStage();
      continue;
    }
    if (ch === ' ' || ch === '\t') { pushWord(); continue; }
    if ('$*?{}~'.includes(ch)) unquotedSpecial = true;
    word += ch;
    hasWord = true;
  }
  if (quote) return null;
  pushClause();
  return clauses;
}

/**
 * Extracts resolved file paths from a clean read-only shell command (such as `cd dir && cat file` or
 * `sed -n '1,80p' file | head -n 40`). Returns [] for writes, edits, scripts, or anything ambiguous.
 */
function shellReadPaths(command, cwd, root) {
  if (typeof command !== 'string' || !command.trim() || !root) return [];
  const clauses = parseClauses(command);
  if (!clauses?.length) return [];
  const api = isWin(root) ? win32 : posix;
  let cur = cwd || root;
  const found = [];

  for (const stages of clauses) {
    const [head, ...rest] = stages;
    const bin = head[0].text.replace(/^.*[\\/]/, '');
    if (bin === 'cd') {
      if (head.length !== 2 || rest.length || head[1].special) return [];
      cur = api.resolve(cur, head[1].text);
      continue;
    }
    if (bin === 'echo' || bin === 'printf') {
      if (rest.length) return [];
      continue;
    }
    if (!READERS.has(bin)) return [];
    if (rest.some((stage) => !PIPE_FILTERS.has(stage[0].text.replace(/^.*[\\/]/, '')))) return [];

    let afterEnd = false;
    let skipNext = false;
    let sedScript = false;
    for (let i = 1; i < head.length; i++) {
      const { text, special } = head[i];
      if (skipNext) { skipNext = false; continue; }
      if (!afterEnd && text === '--') { afterEnd = true; continue; }
      if (!afterEnd && text.startsWith('-')) {
        if (text === '-') continue;
        if (bin === 'sed' && (/^-[^-]*i/.test(text) || text === '--in-place' || text.startsWith('--in-place='))) return [];
        if ((bin === 'head' || bin === 'tail') && (/^-[nc]$/.test(text) || text === '--lines' || text === '--bytes')) skipNext = true;
        else if (bin === 'sed' && (/^-[ef]$/.test(text) || text === '--expression' || text === '--file')) { skipNext = true; sedScript = true; }
        else if (bin === 'sed' && (/^-[^-]*[ef]/.test(text) || text.startsWith('--expression=') || text.startsWith('--file='))) sedScript = true;
        else if (bin === 'nl' && /^-[bvhswindfl]$/.test(text)) skipNext = true;
        continue;
      }
      if (!afterEnd && bin === 'tail' && /^\+\d+$/.test(text)) continue;
      if (bin === 'sed' && !sedScript) { sedScript = true; continue; }
      if (special) return [];
      found.push(api.resolve(cur, text));
    }
  }
  return [...new Set(found)];
}

/** The one project-relative file read by a tool call, or '' when it did not clearly read a single project file. */
function fileReadBy(part, cwd, root, prefix) {
  if (part.name === 'Read' && typeof part.input?.file_path === 'string') return projectFile(part.input.file_path, cwd, root, prefix);
  if (part.name === 'Bash' && typeof part.input?.command === 'string') {
    const paths = shellReadPaths(part.input.command, cwd, root);
    if (paths.length === 1) return projectFile(paths[0], cwd, root, prefix);
  }
  return '';
}

/**
 * One row for every answer the model gave between `since` and `until`, counted once however often it was logged,
 * and how often each skill was used. With `replay`, each tool result also says how short Compressly's hook would make it.
 * Every size of text is in tokens, at `charsPerToken` characters each. `ratioMeasured` says whether that was measured.
 */
export async function readLogs({ folders, since = 0, until = Infinity, projectRoot = '', replay = false }) {
  const wantedRoot = projectRoot ? canonical(projectRoot) : '';
  const logs = [];
  let unreadable = 0;
  let missingFiles = 0;
  for (const { path, side } of await findLogs(folders, since)) {
    const log = await readLog(path, side, { wantedRoot, replay });
    if (!log) { missingFiles++; continue; }
    if (log.skipped) continue;
    logs.push(log);
    unreadable += log.unreadable;
  }
  const counted = countOnce(logs);
  const { charsPerToken, ratioMeasured } = measureRatio(counted);
  const requests = inTokens(counted, charsPerToken).filter((request) => request.at >= since && request.at <= until);
  const skills = countSkills(logs, since, until);
  // Claude Code also keeps a running total for each session. A fork's total may cover copied work, so it isn't used.
  const records = logs.filter((log) => log.record && !log.forked).map((log) => log.record);
  return { requests: requests.sort((a, b) => a.at - b.at), charsPerToken, ratioMeasured, skills, files: logs.length, unreadable, missingFiles, records };
}

/** Every log file that was written to after `since`, in a fixed order. A folder that vanishes is passed over. */
export async function findLogs(folders, since) {
  const found = new Map();
  async function walk(root, dir) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(root, path);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const info = await stat(path).catch(() => null);
        if (info && info.mtimeMs >= since) found.set(path, { path, side: relative(root, path).split(sep).includes('subagents') });
      }
    }
  }
  for (const folder of folders) await walk(folder, folder);
  return [...found.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

// Lines are split at "\n" only. Node's readline also splits at U+2028 and U+2029, which may
// appear unescaped inside a JSON string, so it would cut good lines in half.
export async function* linesOf(path) {
  let pieces = [];
  for await (const chunk of createReadStream(path)) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      pieces.push(chunk.subarray(start, end));
      yield Buffer.concat(pieces).toString();
      pieces = [];
      start = end + 1;
    }
    if (start < chunk.length) pieces.push(chunk.subarray(start));
  }
  if (pieces.length) yield Buffer.concat(pieces).toString();
}

/** What one file says, as numbers. Null if the file can't be read, so that the others still are. */
async function readLog(path, inSubagentFolder, { wantedRoot, replay }) {
  const log = { path, project: '', answers: new Map(), written: new Map(), fronts: new Map(), skills: [], forked: false, first: Infinity, last: -Infinity, unreadable: 0, record: null };
  let root = ''; // kept private inside this function so parent paths never leave the reader
  let cwd = '';
  let prefix = ''; // relative subdir when wantedRoot is an ancestor of root
  const tools = new Map(); // tool_use id -> { tool, raw, file, input }
  // What has happened since the last answer, and what came before the first one. A subagent's lines are kept
  // apart from the main conversation's. `aside` counts text that arrived which no tool produced.
  const newSide = () => ({ added: [], compacted: false, aside: 0, summary: 0, promptId: '', front: { parts: new Map(), prompt: null, compacted: false, answer: null } });
  const sides = new Map([[false, newSide()], [true, newSide()]]);
  try {
    for await (const text of linesOf(path)) {
      if (!text.trim()) continue;
      let line;
      try {
        line = JSON.parse(text);
      } catch {
        // The error is dropped on purpose: its message quotes the line.
      }
      if (!line || typeof line !== 'object') {
        log.unreadable++;
        continue;
      }
      const at = Date.parse(line.timestamp);
      if (at < log.first) log.first = at;
      if (at > log.last) log.last = at;
      log.forked ||= Boolean(line.forkedFrom);
      // The folder can change many times in one session, so the whole session is listed under where it started.
      if (typeof line.cwd === 'string' && line.cwd) {
        if (!root) {
          root = line.cwd;
          if (wantedRoot) {
            const actual = canonical(root);
            if (actual !== wantedRoot && !actual.startsWith(wantedRoot + sep)) return { skipped: true };
            if (actual !== wantedRoot) prefix = relative(wantedRoot, actual).replaceAll('\\', '/');
          }
          // The person who names a project sees it under that name. Otherwise throwaway copies are rolled up.
          log.project = wantedRoot ? wantedRoot.split(/[\\/]/).filter(Boolean).pop() ?? '' : projectName(root);
        }
        cwd = line.cwd;
      }
      const side = inSubagentFolder || line.isSidechain === true;
      const state = sides.get(side);
      const content = Array.isArray(line.message?.content) ? line.message.content : [];
      // Where a skill was seen. A copy of a line keeps the prompt's id, so a fork doesn't count it again.
      if (line.type === 'user' && typeof line.promptId === 'string') state.promptId = line.promptId;
      const conversation = typeof line.sessionId === 'string' ? line.sessionId : path;
      const noteSkill = (route, name, id) => {
        if (typeof name === 'string' && SKILL_NAME.test(name)) log.skills.push({ route, name, id, at, conversation, prompt: state.promptId || conversation });
      };
      noteSkill('attributed', line.attributionSkill);

      if (line.type === 'cost-state' && !inSubagentFolder) {
        // It has no time of its own, so it covers everything logged up to here. The last one is the fullest.
        const models = Object.entries(line.modelUsage || {}).filter(([, use]) => use?.costUSD > 0);
        log.record = { conversation: basename(path, '.jsonl'), from: log.first, at: log.last, models: Object.fromEntries(models.map(([model, use]) => [nameOf(model), use.costUSD])) };
      } else if (line.type === 'system' && line.subtype === 'compact_boundary') {
        state.compacted = true;
        if (!state.front.answer) state.front.compacted = true;
      } else if (line.type === 'attachment') {
        const { type, skills } = line.attachment ?? {};
        // Skills used earlier are listed again after a compaction. It shows use, but not a new one.
        if (type === 'invoked_skills' && Array.isArray(skills)) for (const skill of skills) noteSkill('invoked', skill?.name);
        if (!state.front.answer) readFrontPart(state.front.parts, line.attachment);
      } else if (line.type === 'user') {
        readUser(line, { state, tools, replay });
        const command = line.isMeta ? undefined : commandTyped(line.message?.content);
        if (command) noteSkill('used', command, `typed:${state.promptId || line.uuid}`);
      } else if (line.type === 'assistant') {
        for (const part of content) {
          if (part?.type !== 'tool_use' || typeof part.name !== 'string') continue;
          tools.set(part.id, { tool: toolName(part.name), raw: part.name, file: fileReadBy(part, cwd, root, prefix), input: replay ? part.input : undefined });
          for (const name of skillsNamedBy(part)) noteSkill('used', name, part.id);
        }
        const answer = readAnswer(log, line, { at, side, state });
        if (answer) {
          state.front.answer ??= answer;
          countWritten(log.written, answer.id, line, content);
        }
      }
    }
  } catch {
    return null;
  }
  if (wantedRoot && !root) return { skipped: true };
  for (const answer of log.answers.values()) answer.written = log.written.get(answer.id);
  for (const [side, { front }] of sides) log.fronts.set(side, front);
  return log;
}

/** What a user line adds to the next request: tool results and pasted pictures. Only sizes are kept. */
function readUser(line, { state, tools, replay }) {
  const raw = line.message?.content;
  const content = Array.isArray(raw) ? raw : [];
  const results = content.filter((part) => part?.type === 'tool_result');
  for (const part of results) {
    const info = tools.get(part.tool_use_id);
    state.added.push({
      useId: part.tool_use_id,
      tool: info?.tool ?? 'unknown',
      file: info?.file || '',
      chars: lengthOf(part.content),
      pictures: picturesIn(part.content),
      // A failed command never reaches the hook, so it is not replayed either.
      shortChars: replay && info && !part.is_error ? shortLength(info, part.content) : undefined,
    });
    // The input was only needed for this one question.
    if (info) info.input = undefined;
  }
  if (line.isCompactSummary) {
    state.summary = lengthOf(raw);
    if (!state.front.answer) state.front.compacted = true;
    return;
  }
  state.aside += lengthOf(raw);
  // Lines Claude Code writes itself are not something a person typed or pasted.
  if (results.length || line.isMeta) return;
  const pictures = picturesIn(content);
  if (!state.front.answer && !state.front.prompt) state.front.prompt = { chars: lengthOf(raw), pictures };
  // A forked copy of this line gets a new id but remembers the old one, so both are known as the same paste.
  const id = line.forkedFrom?.messageUuid ?? line.uuid;
  if (pictures.length) state.added.push({ useId: id && `picture:${id}`, tool: 'Pasted picture', file: '', chars: 0, pictures });
}

/** The sizes of the pictures among `content`. One whose size can't be read is left out. */
function picturesIn(content) {
  if (!Array.isArray(content)) return [];
  return content
    .filter((part) => part?.type === 'image' && part.source?.type === 'base64')
    .map((part) => pictureSize(part.source.data))
    .filter(Boolean);
}

// What a picture costs depends on the model that reads it, which shrinks it to its own limit first.
const pictureCost = (pictures, model) => pictures.reduce((sum, size) => sum + pictureTokens(size, model), 0);

/** The text of a message or a tool result, without its pictures and other parts. */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n');
}

/** The name of the command a person typed, such as a skill run as /name. */
function commandTyped(content) {
  const text = textOf(content);
  return COMMAND_LINE.test(text) ? COMMAND_NAME.exec(text)?.[1] : undefined;
}

/** How many characters the hook would have left of a result, or undefined when it would leave it alone. */
function shortLength({ raw, input }, content) {
  const text = textOf(content);
  if (!text) return undefined;
  return shortenLogged({ tool: raw, input, text }) ?? undefined;
}

// One answer is written as several lines that share an id and repeat the usage. Only the first
// of them takes what was waiting: tool results written between the lines belong to the next request.
function readAnswer(log, line, { at, side, state }) {
  const { message } = line;
  const usage = message?.usage;
  if (!usage || typeof message.model !== 'string' || message.model === '<synthetic>') return;
  const id = message.id || line.requestId || line.uuid;
  if (!id || !Number.isFinite(at)) return;
  const known = log.answers.get(id);
  if (known) return Object.assign(known, tokensOf(usage)); // the last line wins
  const model = nameOf(message.model);
  const answer = {
    id,
    model,
    conversation: typeof line.sessionId === 'string' ? line.sessionId : '',
    at,
    ...tokensOf(usage),
    side,
    compacted: state.compacted,
    // Characters stay characters until the ratio has been measured. Pictures have their own rule.
    added: state.added.map((item) => ({ ...item, pictureCost: pictureCost(item.pictures, model) })),
    aside: state.aside,
    summaryChars: state.compacted ? state.summary : 0,
  };
  log.answers.set(id, answer);
  Object.assign(state, { added: [], compacted: false, aside: 0, summary: 0 });
  return answer;
}

/** Adds up the characters of what the model wrote, by kind. The lines of one answer hold one block each. */
function countWritten(written, id, line, content) {
  if (!written.has(id)) written.set(id, { seen: new Set(), replies: 0, thinking: 0, calls: 0 });
  const total = written.get(id);
  content.forEach((part, index) => {
    // A tool call has an id of its own. Other blocks are known by their line, in case a line is logged twice.
    const key = part?.id ?? (line.uuid ? `${line.uuid}/${index}` : part);
    if (total.seen.has(key)) return;
    total.seen.add(key);
    if (part?.type === 'text' && typeof part.text === 'string') total.replies += part.text.length;
    if (part?.type === 'thinking' && typeof part.thinking === 'string') total.thinking += part.thinking.length;
    if (part?.type === 'tool_use' && typeof part.name === 'string') total.calls += part.name.length + JSON.stringify(part.input ?? {}).length;
  });
}

/**
 * The output by kind, in tokens. The model says how much of it was thinking, and the rest is shared between
 * replies and tool calls by their length. Older logs don't say, so there all three are estimated from length.
 * Together they never exceed what the model reports it wrote.
 */
function wroteBy({ replies = 0, thinking = 0, calls = 0 } = {}, { output, thought, ratio }) {
  if (thought !== undefined) {
    const exact = Math.min(thought, output);
    const share = replies + calls ? (output - exact) / (replies + calls) : 0;
    return { replies: Math.floor(replies * share), thinking: exact, calls: Math.floor(calls * share) };
  }
  const estimate = (replies + thinking + calls) / ratio;
  const scale = estimate > output ? output / estimate : 1;
  const tokens = (chars) => Math.floor((chars / ratio) * scale);
  return { replies: tokens(replies), thinking: tokens(thinking), calls: tokens(calls) };
}

const contextOf = (request) => request.input + request.write5m + request.write1h + request.read;
const sumOf = (items, key) => items.reduce((sum, item) => sum + item[key], 0);

/**
 * How many characters make a token in these logs. Where a request mostly added tool results, the conversation
 * grew by exactly those, so their characters divided by the growth is the answer. The answer before stays in
 * the conversation whole, its thinking included: leaving thinking out gave much more scattered results.
 */
function measureRatio(requests) {
  const latest = new Map(); // session -> the request before
  const ratios = [];
  for (const request of [...requests].sort((a, b) => a.at - b.at)) {
    const before = latest.get(request.session);
    latest.set(request.session, request);
    // A first request, a compaction, a copy or a change between main and subagent isn't plain growth.
    if (!before || request.compacted || request.previous || request.side !== before.side) continue;
    const chars = sumOf(request.added, 'chars');
    // Much other text in the same request, such as a typed prompt, would be counted as growth it didn't cause.
    if (chars < RATIO_CHARS || request.aside > chars / 10) continue;
    const growth = contextOf(request) - contextOf(before) - before.output - sumOf(request.added, 'pictureCost');
    const ratio = chars / growth;
    if (growth > 0 && ratio >= 1 && ratio <= 8) ratios.push(ratio);
  }
  if (ratios.length < RATIO_SAMPLES) return { charsPerToken: GUESSED_RATIO, ratioMeasured: false };
  ratios.sort((a, b) => a - b);
  const middle = (ratios[(ratios.length - 1) >> 1] + ratios[ratios.length >> 1]) / 2;
  return { charsPerToken: Math.round(middle * 100) / 100, ratioMeasured: true };
}

/** The finished rows: every size of text in tokens, and the working numbers taken off. */
function inTokens(requests, ratio) {
  const starts = new Map(); // one object for all the rows of a conversation
  const answerInTokens = ({ written, thought, aside, summaryChars, ...answer }) => ({
    ...answer,
    wrote: wroteBy(written, { output: answer.output, thought, ratio }),
    ...(summaryChars && { summary: Math.round(summaryChars / ratio) }),
  });
  const itemInTokens = ({ chars, pictureCost: forPictures, pictures, shortChars, ...item }) => ({
    ...item,
    tokens: Math.round(chars / ratio) + forPictures,
    ...(pictures.length && { pictures }),
    ...(shortChars !== undefined && { short: Math.round(shortChars / ratio) + forPictures }),
  });
  return requests.map(({ front, added, previous, ...request }) => {
    if (!starts.has(front)) starts.set(front, startOf(front, ratio));
    return {
      ...answerInTokens(request),
      start: starts.get(front),
      added: added.map(itemInTokens),
      ...(previous && { previous: answerInTokens(previous) }),
    };
  });
}

// Claude Code notes some of what it puts in front of a conversation in "attachment" lines. Their shape is not
// documented, so anything missing or unfamiliar is passed over. `parts` collects characters per kind and name.
function readFrontPart(parts, attachment) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const length = (value) => (typeof value === 'string' ? value.length : 0);
  // Changes are reported piece by piece and add up. A whole copy that is sent again replaces the old one.
  const add = (kind, name, chars) => parts.set(`${kind}:${name}`, { ...parts.get(`${kind}:${name}`), kind, name, chars: (parts.get(`${kind}:${name}`)?.chars ?? 0) + chars });

  switch (attachment?.type) {
    case 'skill_listing':
      add('skills', '', length(attachment.content));
      // How many skills were named says how full the list is. The names themselves are not kept.
      parts.get('skills:').count = (parts.get('skills:').count ?? 0) + list(attachment.names).length;
      break;
    case 'instructions':
      for (const file of list(attachment.files)) {
        // Only the file's own name is kept. Its folders say who the person is and what they work on.
        const path = typeof file?.path === 'string' ? file.path : '';
        const name = path.split(/[\\/]/).pop();
        // Kept under the whole path, which never leaves this function, so two files with one name stay two parts.
        parts.set(`rules:${path}`, { kind: 'rules', name: RULES_NAME.test(name) ? name : '', chars: length(file?.content) });
      }
      break;
    case 'mcp_instructions_delta':
      list(attachment.addedNames).forEach((name, i) => add('mcp', serverName(name), length(list(attachment.addedBlocks)[i])));
      break;
    case 'deferred_tools_delta':
      list(attachment.addedNames).forEach((name, i) => {
        const server = typeof name === 'string' && name.startsWith('mcp__') ? serverName(name.split('__')[1]) : '';
        add('tools', server, length(list(attachment.addedLines)[i]));
      });
      break;
    case 'agent_listing_delta':
      for (const text of list(attachment.addedLines)) add('agents', '', length(text));
      break;
    case 'prompt_snapshot':
      parts.set('system:', { kind: 'system', name: '', chars: list(attachment.systemPrompt).reduce((sum, text) => sum + length(text), 0) });
      break;
  }
}

/**
 * What a conversation started with: everything sent with the first answer except what the person wrote.
 * Null when the logs don't show the start, for example when the first thing in them is a shortened history.
 */
function startOf({ answer, prompt, parts, compacted }, ratio) {
  if (!answer || compacted) return null;
  const context = contextOf(answer);
  if (!context) return null;
  const asked = prompt ? Math.round(prompt.chars / ratio) + pictureCost(prompt.pictures, answer.model) : 0;
  const tokens = Math.max(0, context - asked);
  // The parts are estimates and the total is exact, so together they are never allowed to exceed it.
  const scale = Math.min(1, tokens / (sumOf([...parts.values()], 'chars') / ratio || 1));
  const itemised = [...parts.values()].map(({ kind, name, chars, count }) => ({ kind, name, tokens: Math.floor((chars / ratio) * scale), ...(count && { count }) }));
  return { tokens, parts: itemised.filter((part) => part.tokens > 0) };
}

/** The skills a tool call used: named outright, or by reading the file that describes one. */
function skillsNamedBy({ name, input }) {
  if (name === 'Skill') return typeof input?.skill === 'string' && SKILL_NAME.test(input.skill) ? [input.skill] : [];
  const text = name === 'Read' ? input?.file_path : name === 'Bash' ? input?.command : '';
  if (typeof text !== 'string') return [];
  const found = [...text.matchAll(SKILL_FILE)].map((match) => match[1]).filter((skill) => SKILL_NAME.test(skill));
  return [...new Set(found)];
}

/**
 * Skill name -> times used between `since` and `until`. One use can show up in several ways: the call itself,
 * the answers marked as made with that skill, and the list kept after a compaction. The call or typed command
 * is counted. The others count only where no such use was logged, so that a used skill never looks unused.
 */
function countSkills(logs, since, until) {
  const found = logs.flatMap((log) => log.skills);
  const uses = new Map();
  const covered = new Set();
  const add = (key, { name, at }) => uses.set(key, { name, at: Math.max(at, uses.get(key)?.at ?? at) });
  for (const use of found.filter((each) => each.route === 'used')) {
    add(`${use.id}|${use.name}`, use);
    covered.add(`${use.name}|${use.prompt}`).add(`${use.name}|${use.conversation}`);
  }
  for (const use of found.filter((each) => each.route === 'attributed')) {
    if (covered.has(`${use.name}|${use.prompt}`)) continue;
    add(`attributed|${use.name}|${use.prompt}`, use);
    covered.add(`${use.name}|${use.conversation}`);
  }
  for (const use of found.filter((each) => each.route === 'invoked')) {
    if (!covered.has(`${use.name}|${use.conversation}`)) add(`invoked|${use.name}|${use.conversation}`, use);
  }
  const times = new Map();
  for (const { name, at } of uses.values()) {
    if (at >= since && at <= until) times.set(name, (times.get(name) ?? 0) + 1);
  }
  return times;
}

function tokensOf(usage) {
  const number = (value) => (Number.isFinite(value) && value > 0 ? value : 0);
  const written = usage.cache_creation;
  return {
    input: number(usage.input_tokens),
    // Older logs give one total for cache writes. The 5-minute kind was the usual one then.
    write5m: number(written ? written.ephemeral_5m_input_tokens : usage.cache_creation_input_tokens),
    write1h: number(written?.ephemeral_1h_input_tokens),
    read: number(usage.cache_read_input_tokens),
    output: number(usage.output_tokens),
    fast: usage.speed === 'fast',
    geo: typeof usage.inference_geo === 'string' ? usage.inference_geo : '',
    // Left out when the log doesn't say, so that a later line without it keeps an earlier one's figure.
    ...(usage.output_tokens_details?.thinking_tokens >= 0 && { thought: usage.output_tokens_details.thinking_tokens }),
  };
}

/** How many characters of text a tool result holds. Pictures and other parts are not counted. */
function lengthOf(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((sum, part) => sum + (part?.type === 'text' && typeof part.text === 'string' ? part.text.length : 0), 0);
}

// A resumed or forked session starts its new file with a copy of the old one. Each answer and each
// tool result is counted in one file only: the one it was copied from. Claude Code marks forked
// copies with `forkedFrom`, so unmarked files come first. Start and end times settle the rest.
function countOnce(logs) {
  logs.sort((a, b) => a.forked - b.forked || a.first - b.first || a.last - b.last || (a.path < b.path ? -1 : 1));
  const answers = new Set();
  const results = new Set();
  const sessions = new Set();
  const requests = [];
  for (const log of logs) {
    const name = basename(log.path, '.jsonl');
    let session = name;
    for (let copy = 2; sessions.has(session); copy++) session = `${name}#${copy}`;
    sessions.add(session);
    let copied; // the last answer that was copied in, which the first new one carries on from
    for (const { added, ...answer } of log.answers.values()) {
      if (answers.has(answer.id)) { copied = answer; continue; }
      answers.add(answer.id);
      const fresh = [];
      for (const { useId, file, ...item } of added) {
        if (useId && results.has(useId)) continue;
        results.add(useId);
        fresh.push(file ? { ...item, file } : item);
      }
      // Every row of one conversation shares the same start, taken from the file's own first answer.
      const row = { session, project: log.project, ...answer, front: log.fronts.get(answer.side), added: fresh };
      // A subagent has its own file, but belongs to the conversation that started it.
      row.conversation = answer.side && answer.conversation ? answer.conversation : name;
      if (copied) row.previous = copied;
      copied = undefined;
      requests.push(row);
    }
  }
  return requests;
}
