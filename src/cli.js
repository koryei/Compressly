// The same three jobs without the window, for people who like a terminal and for coding agents.
// Progress goes to stderr and the result goes to stdout, so another program can read the result alone.
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { loadConfig, makeProvider } from './config.js';
import { openProject, estimateTokens } from './repo.js';
import { Run, JOBS } from './jobs.js';

export const HELP = `Compressly reads your whole codebase at once. It does three things.

  compressly ask "question"     Ask about the code and documents together
  compressly protect            Find security holes and leaked keys
  compressly shrink             Remove repeated, unused and slow code

  compressly [folder]           Open the window instead
  compressly mcp                Let a coding agent use all three, over MCP

Options
  --in <folder>       The project. The current folder if you leave it out.
  --check <command>   What proves the project works, such as "npm test"
  --focus <text>      What to pay attention to (shrink, protect)
  --deep              Look at every part of the project separately: slower, finds much more (ask)
  --fix               Try every fix that can be checked (protect)
  --json              Print one JSON result, for scripts and agents
  --no-open           Start the window's server without opening it
  --port <number>     Use a fixed port for the window

Shrink and protect --fix never edit your folder. Kept changes are saved on their own branch.

Model
  Uses the one you connected in the window. Without one, it reads SUBQ_API_KEY.
  For another provider, set COMPRESSLY_BASE_URL, COMPRESSLY_MODEL and COMPRESSLY_API_KEY.

Exit codes: 0 finished, 1 could not finish, 2 wrong command.`;

const OPTIONS = {
  in: { type: 'string' }, check: { type: 'string' }, focus: { type: 'string' },
  fix: { type: 'boolean' }, deep: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
};
const count = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const LABEL = { kept: 'Kept', undone: 'Undone', rejected: 'Blocked' };

export const isJob = (word) => JOBS.includes(word);

/** The provider saved by the window, unless the environment names one. */
export function pickProvider(config, env) {
  if (env.COMPRESSLY_BASE_URL) return makeProvider({ kind: 'custom', baseUrl: env.COMPRESSLY_BASE_URL, model: env.COMPRESSLY_MODEL, key: env.COMPRESSLY_API_KEY, contextTokens: env.COMPRESSLY_CONTEXT_TOKENS });
  if (config.provider) return config.provider;
  if (env.SUBQ_API_KEY) return makeProvider({ kind: 'savant', key: env.SUBQ_API_KEY });
  throw new Error('No model is connected. Run compressly once to connect one, or set SUBQ_API_KEY.');
}

/** How much of what was sent the provider still remembered, which makes it faster and cheaper. */
export const fromMemory = (usage) => (usage?.prompt_tokens ? Math.floor((1000 * usage.prompt_tokens_details.cached_tokens) / usage.prompt_tokens) / 10 : undefined);

/** The finished run in a stable shape that scripts can rely on. */
export function result(run, project) {
  const { state } = run;
  const kept = [...state.changes, ...state.findings].filter((item) => item.status === 'kept');
  const source = project.files.reduce((sum, file) => sum + (file.code && !file.test ? file.lines : 0), 0);
  const removed = -state.changes.filter((item) => item.status === 'kept').reduce((sum, item) => sum + item.delta, 0);
  const base = {
    job: state.job, status: state.phase, project: project.name, error: state.error || undefined,
    tokensRead: state.tokens, changedFilesAdded: state.changedSince || undefined, percentFromMemory: fromMemory(state.usage), seconds: Math.round((state.endedAt - state.startedAt) / 1000), listPriceDollars: state.cost ?? undefined,
    branch: kept.length ? state.branch : undefined,
  };
  const pick = (item) => ({ status: item.status, title: item.title, why: item.why, files: item.paths, commit: item.status === 'kept' ? item.commit : undefined, reason: item.reason || undefined });
  if (state.job === 'ask') return { ...base, answerTokens: estimateTokens(state.answer.length), answer: state.answer, sources: state.sources, quotes: state.cited, quotesFoundInSource: state.verified, pointsChecked: state.judged, pointsProved: state.proved, missedLooks: state.missed };
  if (state.job === 'protect') return { ...base, problems: state.findings.map((item) => ({ severity: item.severity, ...pick(item), fixable: item.fixable, sources: item.sources })) };
  return { ...base, passes: state.pass, linesRemoved: removed, percentOfCodeOutsideTests: source ? Number(((removed / source) * 100).toFixed(2)) : 0, missedLooks: state.missed, changes: state.changes.map((item) => ({ kind: item.kind, lines: item.delta, ...pick(item) })) };
}

/** Removes hidden control codes, so text from a model or a file can't take over the terminal. */
const safe = (text) => String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');

/** The result as plain text for a person. */
function describe(raw, paint) {
  const answer = JSON.parse(JSON.stringify(raw), (_, value) => (typeof value === 'string' ? safe(value) : value));
  const rows = [];
  if (answer.job === 'ask') {
    rows.push(answer.answer.replace(/\[\[(\d+)\]\]/g, '[$1]'), '', ...answer.sources.map((source, i) => paint.quiet(`[${i + 1}] ${source.path}:${source.line}  ${source.quote}`)));
    if (answer.quotes) rows.push('', `${answer.quotesFoundInSource} of ${count(answer.quotes, 'quote')} found in the source.`);
    if (answer.pointsChecked) rows.push(`${answer.pointsProved} of ${count(answer.pointsChecked, 'point')} proved by their quotes, says a second model.`);
    if (answer.missedLooks) rows.push(`${count(answer.missedLooks, 'part')} didn't finish, so there may be more to say.`);
  } else if (answer.job === 'protect') {
    rows.push(answer.problems.length ? `I found ${count(answer.problems.length, 'problem')}.` : "I didn't find a problem I can prove. That isn't a promise that it's safe.");
    for (const item of answer.problems) {
      rows.push('', `${item.severity.toUpperCase()}  ${item.title}${item.status === 'kept' ? '  (fixed)' : ''}`, `  ${item.why}`, ...item.sources.map((source) => paint.quiet(`  ${source.path}:${source.line}  ${source.quote}`)));
      if (item.reason) rows.push(`  Not fixed: ${item.reason}`);
    }
  } else {
    rows.push(answer.linesRemoved > 0 ? `I removed ${count(answer.linesRemoved, 'line')}, ${answer.percentOfCodeOutsideTests}% of the code outside tests.` : 'Nothing was removed.');
    if (answer.missedLooks) rows.push(`${count(answer.missedLooks, 'look')} didn't finish, so there may be more to find.`);
  }
  if (answer.branch) rows.push('', `It's on its own branch. Read it, then merge it:`, `  git diff HEAD...${answer.branch}`, `  git merge ${answer.branch}`);
  return rows.join('\n');
}

/** Runs one job and returns the exit code. */
export async function runCli(argv, { out = process.stdout, err = process.stderr, env = process.env, onRun } = {}) {
  const [job, ...rest] = argv;
  const wrong = (message) => { err.write(`${message}\nRun compressly --help to see what it can do.\n`); return 2; };
  let values;
  let words;
  try { ({ values, positionals: words } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true })); } catch (error) { return wrong(error.message); }
  if (values.help) { out.write(`${HELP}\n`); return 0; }
  const question = job === 'ask' ? words.join(' ').trim() : '';
  if (job === 'ask' && !question) return wrong('Add a question: compressly ask "How does login work?"');
  if (job !== 'ask' && words.length > 1) return wrong(`I don't know what to do with "${words[1]}".`);
  if (values.fix && job !== 'protect') return wrong('--fix only works with protect.');
  if (values.deep && job !== 'ask') return wrong('--deep only works with ask.');

  const colour = err.isTTY && !env.NO_COLOR;
  const paint = { star: (text) => (colour ? `\x1b[38;2;147;165;255m${text}\x1b[0m` : text), quiet: (text) => (out.isTTY && !env.NO_COLOR ? `\x1b[2m${text}\x1b[0m` : text) };
  const note = (text) => err.write(`${paint.star('✦')} ${safe(text)}\n`);
  const fail = (message) => { if (values.json) out.write(`${JSON.stringify({ job, status: 'failed', error: message }, null, 2)}\n`); else err.write(`${safe(message)}\n`); return 1; };

  let run;
  try {
    const config = await loadConfig();
    const provider = pickProvider(config, env);
    const project = await openProject(resolve(values.in || (job === 'ask' ? '.' : words[0] || '.')));
    const check = values.check || config.commands[project.root] || project.check;
    const told = new Set();
    const once = (id, text) => { if (!told.has(id)) { told.add(id); note(text); } };
    run = new Run({
      project, provider, job, wish: question || values.focus || '', check, deep: values.deep,
      onChange() {
        const { state } = run;
        if (state.phase === 'checking') once('checking', `First I make sure your check passes: ${check}`);
        if (state.phase === 'reading') once('reading', `I'm reading all ${count(project.files.length - state.leftOut.length, 'file')} at once, about ${count(state.tokens, 'token')}. ${provider.label} thinks before it answers, so this can take a few minutes.`);
        if (state.pass > 1 && state.phase === 'reading') once(`pass ${state.pass}`, `Pass ${state.pass}: reading the project again as it is now.`);
        if (state.looks > 1) for (const { name, status, found, reason } of state.board) if (['done', 'missed'].includes(status)) once(`look ${state.pass} ${name}`, `Looked at ${name}: ${status === 'missed' ? `didn't finish. ${reason}` : found ? `${found} found` : 'nothing'}`);
        for (const item of state.changes) if (LABEL[item.status]) once(item.id, `${LABEL[item.status].padEnd(7)} ${item.status === 'kept' ? `${item.delta > 0 ? '+' : ''}${item.delta}  ` : ''}${item.title}${item.reason ? `. ${item.reason}` : ''}`);
      },
    });
    onRun?.(run);
    await run.start();
    if (values.fix && run.state.phase === 'done') {
      for (const item of run.state.findings.filter((finding) => finding.fixable)) {
        note(`Fixing: ${item.title}`);
        await run.fix(item.id);
        note(`${LABEL[item.status] || 'Left'}  ${item.title}${item.reason ? `. ${item.reason}` : ''}`);
      }
    }
    const answer = result(run, project);
    out.write(`${values.json ? JSON.stringify(answer, null, 2) : describe(answer, paint)}\n`);
    if (run.state.error && !values.json) err.write(`${safe(run.state.error)}\n`);
    return run.state.phase === 'done' ? 0 : 1;
  } catch (error) {
    return fail(error.message);
  } finally {
    await run?.close();
  }
}
