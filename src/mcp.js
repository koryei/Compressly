// Lets a coding agent use the same three jobs while it works, over the common MCP format.
// Each message is one line of JSON: requests arrive on stdin and answers leave on stdout.
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { loadConfig } from './config.js';
import { openProject } from './repo.js';
import { Run } from './jobs.js';
import { pickProvider, result } from './cli.js';
import { hotFilesForProject } from './bill.js';

// Many apps give a tool 60 seconds, and reading a big project takes minutes. So a call answers within this time, finished or not.
const WAIT = 40_000;
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
// Sent when the agent connects. Without it, a capable agent was offered these tools and opened the files itself.
const GUIDE = 'For a question that depends on many files, call ask first, then check its answer and look for what it missed. Examples: where the documents and the code disagree, everything that uses a feature, what a change would break. For one known file or a simple text search, use your own tools.';
const folder = { type: 'string', description: 'The project folder. The current folder if you leave it out.' };
const TOOLS = [
  {
    name: 'ask', annotations: { readOnlyHint: true, openWorldHint: true },
    description: `Ask a question about the whole repository, code and documents together. Use it instead of opening many files, when the answer may be spread across the project. A model reads every file at once and returns a short answer where each claim quotes a real line. A big project takes several minutes. If it isn't finished, the reply says so: call again with the same arguments to get the answer.`,
    inputSchema: { type: 'object', required: ['question'], properties: { question: { type: 'string' }, folder, deep: { type: 'boolean', description: 'Go through every part of the project side by side. For questions such as "where do the documents and the code disagree?"' } } },
  },
  {
    name: 'protect', annotations: { readOnlyHint: true, openWorldHint: true },
    description: `Find security holes that cross several files, and keys saved in the code. Changes nothing. Each problem lists the exact lines it passes through. Takes several minutes. If it isn't finished, call again with the same arguments.`,
    inputSchema: { type: 'object', properties: { focus: { type: 'string', description: 'What to pay attention to' }, folder } },
  },
  {
    name: 'shrink', annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    description: "Remove repeated, unused and slow code. Every change has to pass the project's own check, and kept changes are saved on a new branch, never in the folder itself. Can take an hour or more on a big project. If it isn't finished, call again with the same arguments.",
    inputSchema: { type: 'object', properties: { check: { type: 'string', description: 'The command that proves the project works, such as "npm test"' }, focus: { type: 'string' }, folder } },
  },
];

/** The result in as few words as possible, because the agent pays for every one it reads. */
function brief(answer) {
  if (answer.status !== 'done') return `${answer.error || 'It did not finish.'}`;
  const where = (sources) => sources.map((source) => `${source.path}:${source.line}`).join(' -> ');
  const missed = answer.missedLooks ? `\n\n${answer.missedLooks} of the looks didn't finish, so there may be more.` : '';
  if (answer.job === 'ask') return `${answer.answer.replace(/\[\[(\d+)\]\]/g, (_, n) => `(${where([answer.sources[n - 1]])})`)}${missed}`;
  if (answer.job === 'protect') return (answer.problems.map((item) => `${item.severity}: ${item.title}. ${item.why} (${where(item.sources)})`).join('\n\n') || "No problem that can be proved. That isn't a promise that it's safe.") + missed;
  return `Removed ${answer.linesRemoved} lines.${answer.branch ? ` They are on the branch ${answer.branch}.` : ''}\n${answer.changes.filter((item) => item.status === 'kept').map((item) => `${item.lines}  ${item.title}`).join('\n')}${missed}`;
}

/** Where a job that isn't finished stands, and what the agent should do about it. */
function soFar(run, name) {
  const { looks, looked, startedAt, findings, answer } = run.state;
  const minutes = Math.floor((Date.now() - (startedAt || Date.now())) / 60_000);
  const done = looks > 1 ? ` ${looked} of ${looks} looks are done.` : '';
  const found = name === 'ask' ? (answer.match(/^- /gm) || []).length : findings.length;
  return `Not finished yet. It has been working for ${minutes < 1 ? 'less than a minute' : `${minutes} min`}.${done}${found ? ` ${found} found so far.` : ''} It keeps going on its own. Call ${name} again with exactly the same arguments to get the result, and do other work in between. A big project can take several minutes.`;
}

export async function serveMcp({ input = process.stdin, output = process.stdout, env = process.env, version = '', wait = WAIT } = {}) {
  const send = (message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const jobs = new Map(); // what was asked -> the job working on it, so asking again picks it up
  const calls = new Map(); // request id -> its job, so a cancelled Shrink can be stopped

  async function start(name, project, wish, given, config) {
    const check = given.check || config.commands[project.root] || project.check;
    const hot = name === 'shrink' ? await hotFilesForProject(project.root, { env }) : [];
    const run = new Run({ project, provider: pickProvider(config, env), job: name, wish, deep: given.deep === true, check, hot, onChange() {} });
    const work = async () => {
      try {
        await run.start();
        const answer = result(run, project);
        return { text: brief(answer), isError: answer.status !== 'done' };
      } finally { await run.close(); }
    };
    return { run, name, finished: work().catch((error) => ({ text: error.message, isError: true })) };
  }

  async function callTool(id, { name, arguments: given = {}, _meta: meta }) {
    const say = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
    let beat;
    let timer;
    try {
      const wish = String((name === 'ask' ? given.question : given.focus) || '').trim();
      if (name === 'ask' && !wish) throw new Error('Add a question.');
      const key = JSON.stringify([name, resolve(String(given.folder || '.')), wish, given.deep === true, given.check || '']);
      // Saved before anything is awaited, so two equal calls at the same moment share one job.
      if (!jobs.has(key)) jobs.set(key, (async () => start(name, await openProject(resolve(String(given.folder || '.'))), wish, given, await loadConfig()))());
      const job = await jobs.get(key).catch((error) => { jobs.delete(key); throw error; });
      calls.set(id, job);
      // Agents give up on a silent tool, so say something every few seconds while the model is thinking.
      let step = 0;
      if (meta?.progressToken !== undefined) {
        beat = setInterval(() => {
          const { looked, looks, phase } = job.run.state;
          send({ method: 'notifications/progress', params: { progressToken: meta.progressToken, progress: ++step, message: looks > 1 ? `${looked} of ${looks} looks done` : phase } });
        }, 5000);
      }
      const done = await Promise.race([job.finished, new Promise((next) => { timer = setTimeout(next, wait); })]);
      if (!done) return say(soFar(job.run, name));
      jobs.delete(key); // asking the same thing later should look at the project as it is then
      return say(done.text, done.isError);
    } catch (error) {
      return say(error.message, true);
    } finally {
      clearInterval(beat);
      clearTimeout(timer);
      calls.delete(id);
    }
  }

  /** An app may cancel a call only because it took long, so reading goes on. Shrink is stopped, because it makes changes. */
  function cancel(id) {
    const job = calls.get(id);
    if (job?.name === 'shrink') job.run.stop();
  }

  async function answer({ id, method, params = {} }) {
    if (method === 'notifications/cancelled') return cancel(params.requestId);
    if (id === undefined) return; // other notifications need no reply
    if (method === 'initialize') return send({ id, result: { protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'compressly', version }, instructions: GUIDE } });
    if (method === 'ping') return send({ id, result: {} });
    if (method === 'tools/list') return send({ id, result: { tools: TOOLS } });
    if (method !== 'tools/call') return send({ id, error: { code: -32601, message: `Compressly doesn't know "${method}".` } });
    if (!TOOLS.some((tool) => tool.name === params.name)) return send({ id, error: { code: -32602, message: `There is no tool called "${params.name}".` } });
    return send({ id, result: await callTool(id, params) });
  }

  const work = new Set();
  for await (const line of createInterface({ input })) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: "That wasn't valid JSON." } }); continue; }
    const job = answer(message || {}).finally(() => work.delete(job));
    work.add(job);
  }
  // The agent closed the connection, so nothing it started should keep running.
  const left = await Promise.allSettled(jobs.values());
  for (const { value } of left) value?.run.stop();
  await Promise.all([...work, ...left.map(({ value }) => value?.finished)]);
}
