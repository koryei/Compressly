// Reads Claude Code's local logs and keeps only the numbers the AI bill needs.
// The logs hold private conversations, so text is measured for its length and then dropped:
// nothing a person or a tool wrote is ever kept, returned or put into an error.
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, posix, relative, resolve, sep, win32 } from 'node:path';
import { isSecretFile } from './repo.js';

// A model name is printed, so anything that doesn't look like one is not passed on. Other providers write names
// such as "maker/model", so slashes inside are fine. One at the start would be a path on this computer.
const MODEL_NAME = /^(?=.{1,100}$)[\w.:@[\]-]+(?:\/[\w.:@[\]-]+){0,3}$/;
export const nameOf = (model) => (MODEL_NAME.test(model) ? model : 'unknown model');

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

/**
 * Turns a file path into a safe POSIX path relative to `root`, or '' when it points outside the project,
 * looks malformed, or names a file that holds secrets.
 */
function projectFile(raw, cwd, root, prefix = '') {
  if (!root || typeof raw !== 'string' || !raw.trim()) return '';
  const api = isWin(root) ? win32 : posix;
  const rel = api.relative(root, api.resolve(cwd || root, raw));
  if (!rel || rel === '.' || rel.startsWith('..') || api.isAbsolute(rel)) return '';
  const clean = (prefix ? `${prefix}/${rel}` : rel).replaceAll('\\', '/').replace(/^\.\//, '');
  if (!clean || clean.length > 240 || BAD_PATH.test(clean) || clean.split('/').includes('..') || isSecretFile(clean)) return '';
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

/** One row for every answer the model gave between `since` and `until`, counted once however often it was logged. */
export async function readLogs({ folders, since = 0, until = Infinity, projectRoot = '' }) {
  const wanted = projectRoot ? canonical(projectRoot) : '';
  const logs = [];
  let unreadable = 0;
  let missingFiles = 0;
  for (const { path, side } of await findLogs(folders, since)) {
    const log = await readLog(path, side, wanted);
    if (!log) { missingFiles++; continue; }
    if (log.skipped) continue;
    logs.push(log);
    unreadable += log.unreadable;
  }
  const requests = countOnce(logs).filter((request) => request.at >= since && request.at <= until);
  // Claude Code also keeps a running total for each session. A fork's total may cover copied work, so it isn't used.
  const records = logs.filter((log) => log.record && !log.forked).map((log) => log.record);
  return { requests: requests.sort((a, b) => a.at - b.at), files: logs.length, unreadable, missingFiles, records };
}

/** Every log file that was written to after `since`, in a fixed order. A folder that vanishes is passed over. */
async function findLogs(folders, since) {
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
async function* linesOf(path) {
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
async function readLog(path, inSubagentFolder, wantedRoot = '') {
  const log = { path, project: '', answers: new Map(), forked: false, first: Infinity, last: -Infinity, unreadable: 0, record: null };
  let root = ''; // kept private inside this function so parent paths never leave the reader
  let cwd = '';
  let prefix = ''; // relative subdir when wantedRoot is an ancestor of root
  const tools = new Map(); // tool_use id -> { tool, file }
  // What has happened since the last answer. A subagent's lines are kept apart from the main conversation's.
  const since = new Map([[false, { added: [], compacted: false }], [true, { added: [], compacted: false }]]);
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
          log.project = (wantedRoot || root).split(/[\\/]/).filter(Boolean).pop() ?? '';
        }
        cwd = line.cwd;
      }
      const side = inSubagentFolder || line.isSidechain === true;
      const waiting = since.get(side);
      const content = Array.isArray(line.message?.content) ? line.message.content : [];

      if (line.type === 'cost-state' && !inSubagentFolder) {
        // It has no time of its own, so it covers everything logged up to here. The last one is the fullest.
        const models = Object.entries(line.modelUsage || {}).filter(([, use]) => use?.costUSD > 0);
        log.record = { conversation: basename(path, '.jsonl'), from: log.first, at: log.last, models: Object.fromEntries(models.map(([model, use]) => [nameOf(model), use.costUSD])) };
      } else if (line.type === 'system' && line.subtype === 'compact_boundary') {
        waiting.compacted = true;
      } else if (line.type === 'user') {
        for (const part of content) {
          if (part?.type !== 'tool_result') continue;
          const info = tools.get(part.tool_use_id);
          waiting.added.push({
            useId: part.tool_use_id,
            tool: info?.tool ?? 'unknown',
            tokens: Math.round(lengthOf(part.content) / 4),
            file: info?.file || '',
          });
        }
      } else if (line.type === 'assistant') {
        for (const part of content) {
          if (part?.type !== 'tool_use' || typeof part.name !== 'string') continue;
          const tool = part.name.startsWith('mcp__') ? 'mcp' : part.name;
          tools.set(part.id, { tool, file: fileReadBy(part, cwd, root, prefix) });
        }
        readAnswer(log, line, { at, side, waiting });
      }
    }
  } catch {
    return null;
  }
  if (wantedRoot && !root) return { skipped: true };
  return log;
}

// One answer is written as several lines that share an id and repeat the usage. Only the first
// of them takes what was waiting: tool results written between the lines belong to the next request.
function readAnswer(log, line, { at, side, waiting }) {
  const { message } = line;
  const usage = message?.usage;
  if (!usage || typeof message.model !== 'string' || message.model === '<synthetic>') return;
  const id = message.id || line.requestId || line.uuid;
  if (!id || !Number.isFinite(at)) return;
  const known = log.answers.get(id);
  if (known) {
    Object.assign(known, tokensOf(usage)); // the last line wins
    return;
  }
  log.answers.set(id, {
    id,
    model: nameOf(message.model),
    conversation: typeof line.sessionId === 'string' ? line.sessionId : '',
    at,
    ...tokensOf(usage),
    side,
    compacted: waiting.compacted,
    added: waiting.added,
  });
  waiting.added = [];
  waiting.compacted = false;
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
      for (const { useId, tool, tokens, file } of added) {
        if (useId && results.has(useId)) continue;
        results.add(useId);
        fresh.push(file ? { tool, tokens, file } : { tool, tokens });
      }
      const row = { session, project: log.project, ...answer, added: fresh };
      // A subagent has its own file, but belongs to the conversation that started it.
      row.conversation = answer.side && answer.conversation ? answer.conversation : name;
      if (copied) row.previous = copied;
      copied = undefined;
      requests.push(row);
    }
  }
  return requests;
}
