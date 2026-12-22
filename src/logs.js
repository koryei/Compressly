// Reads Claude Code's local logs and keeps only the numbers the AI bill needs.
// The logs hold private conversations, so text is measured for its length and then dropped:
// nothing a person or a tool wrote is ever kept, returned or put into an error.
import { createReadStream, statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';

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

/** One row for every answer the model gave between `since` and `until`, counted once however often it was logged. */
export async function readLogs({ folders, since = 0, until = Infinity }) {
  const logs = [];
  let unreadable = 0;
  let missingFiles = 0;
  for (const { path, side } of await findLogs(folders, since)) {
    const log = await readLog(path, side);
    if (!log) { missingFiles++; continue; }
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
async function readLog(path, inSubagentFolder) {
  const log = { path, project: '', answers: new Map(), forked: false, first: Infinity, last: -Infinity, unreadable: 0, record: null };
  const toolNames = new Map(); // tool_use id -> tool name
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
      if (!log.project && typeof line.cwd === 'string') log.project = line.cwd.split(/[\\/]/).filter(Boolean).pop() ?? '';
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
          waiting.added.push({ useId: part.tool_use_id, tool: toolNames.get(part.tool_use_id) ?? 'unknown', tokens: Math.round(lengthOf(part.content) / 4) });
        }
      } else if (line.type === 'assistant') {
        for (const part of content) {
          if (part?.type !== 'tool_use' || typeof part.name !== 'string') continue;
          toolNames.set(part.id, part.name.startsWith('mcp__') ? 'mcp' : part.name);
        }
        readAnswer(log, line, { at, side, waiting });
      }
    }
  } catch {
    return null;
  }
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
      for (const { useId, tool, tokens } of added) {
        if (useId && results.has(useId)) continue;
        results.add(useId);
        fresh.push({ tool, tokens });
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
