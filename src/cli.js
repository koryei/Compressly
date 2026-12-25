// The same three jobs without the window, for people who like a terminal and for coding agents.
// Progress goes to stderr and the result goes to stdout, so another program can read the result alone.
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { loadConfig, makeProvider } from './config.js';
import { openProject, estimateTokens } from './repo.js';
import { Run, JOBS } from './jobs.js';
import { isModelName } from './guard.js';
import { makeBill, hotFilesForProject } from './bill.js';
import { INSTALL, isTemporary } from './hookpath.js';
import { describeBill, describeDiet, describeRerun, describeSimulation, describeSwitch } from './describe.js';

export const HELP = `Compressly reads your whole codebase at once. It does three things.

  compressly ask "question"     Ask about the code and documents together
  compressly protect            Find security holes and leaked keys
  compressly shrink             Remove repeated, unused and slow code

To make Claude Code send less, turn on one switch. Free, and it needs no key.

  compressly on                 Shorten very large results, look after conversations left
                                idle, and hide skills you never use. Changes Claude Code's
                                settings, never your files or your model.
  compressly status             What is on, and the work before beside the work since
  compressly off                Put the settings back

To see what your AI coding cost, and what to do first. Free, and it needs no key.

  compressly bill               The short way to write: compressly shrink --bill

The rest is for a closer look. These look at Claude Code, not your code.

  compressly shrink --bill      What your AI coding cost and wasted, what every
                                conversation starts with, what fills it, and what the AI
                                wrote. Free and private: it only reads logs here.
                                Also lists other AI tools that T3 Code has counted.
  compressly shrink --simulate  Try one change at a time on your own logs: a smaller
                                start, smaller pictures, shortened results, earlier
                                summaries. Free and private: nothing is sent.
  compressly shrink --diet      Which skills, rules files and MCP servers fill the start,
                                and which skills the logs never use. Free: it changes
                                nothing until you add --apply, which changes a setting.
                                Also: --undo, --keep a,b
  compressly shrink --compress on
                                Shorten very large results as they join a conversation,
                                keeping the full copy, and note the token cost of large
                                pictures opened with Read. Free: it changes a setting.
                                Also: off, status
  compressly shrink --guard on  Have Claude Code shorten long conversations left idle,
                                and warn before an expensive return. Changes a setting.
                                Also: off, status. Needs no key.
  compressly shrink --trial     Redo your past commits with several models and test
                                each one. THIS COSTS MONEY. It only shows the plan
                                until you add --yes.
                                --models <a,b>  --tasks <1-10>  --budget <up to 100>

  compressly shrink --rerun find
                                Look in your logs for past tasks that can be done again
                                and checked. Free. Keeps their requests on this computer.
  compressly shrink --rerun run
                                Have Claude Code do them again at low, medium and high
                                effort, in a closed box. THIS USES YOUR PLAN. It only
                                shows the size of the run until you add --yes.
                                --compare-switch does them with "compressly on" and off.
                                Also: result, forget (deletes everything it kept)

  --days <n> sets the period for --bill, --simulate, --diet and --rerun find (30 if you
  leave it out).
  One of these at a time, and only with shrink. None but --trial takes a folder.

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
  --version           Print the version number

Shrink and protect --fix never edit your folder. Kept changes are saved on their own branch.

Model
  Uses the one you connected in the window. Without one, it reads SUBQ_API_KEY.
  For another provider, set COMPRESSLY_BASE_URL, COMPRESSLY_MODEL and COMPRESSLY_API_KEY.

Exit codes: 0 finished, 1 could not finish, 2 wrong command.`;

const OPTIONS = {
  in: { type: 'string' }, check: { type: 'string' }, focus: { type: 'string' },
  fix: { type: 'boolean' }, deep: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  bill: { type: 'boolean' }, days: { type: 'string' }, guard: { type: 'string' }, trial: { type: 'boolean' },
  models: { type: 'string' }, tasks: { type: 'string' }, budget: { type: 'string' }, yes: { type: 'boolean' },
  simulate: { type: 'boolean' }, compress: { type: 'string' }, diet: { type: 'boolean' },
  apply: { type: 'boolean' }, undo: { type: 'boolean' }, keep: { type: 'string' },
  rerun: { type: 'string' }, 'compare-switch': { type: 'boolean' },
};
// The commands that look at all of Claude Code's work instead of one project. One at a time.
const USES = ['bill', 'guard', 'trial', 'simulate', 'compress', 'diet', 'rerun'];
const RERUN_MODES = ['find', 'run', 'result', 'forget'];
const count = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const LABEL = { kept: 'Kept', undone: 'Undone', rejected: 'Blocked' };

// One switch for Shrink's helpers. These are not jobs: they need no project, no model and no options.
const SWITCH = ['on', 'off', 'status'];
// The bill is what most people try first, so it has a short name. It is still Shrink's.
const SHORT = { bill: ['shrink', '--bill'] };
export const isJob = (word) => JOBS.includes(word) || SWITCH.includes(word) || Object.hasOwn(SHORT, word);

async function switchCommand(mode, values, words, { env, out, note, paint, wrong, fail }) {
  const extra = Object.keys(values).find((option) => option !== 'json');
  if (extra || words.length) return wrong(`compressly ${mode} takes nothing else${extra ? '' : `. To open a folder called "${mode}": compressly ./${mode}`}.`);
  try {
    const { flip } = await import('./switch.js');
    if (mode === 'on') note('Looking through your Claude Code logs on this computer. This can take a few seconds.');
    const state = clean(await flip(mode, { env }));
    out.write(`${values.json ? JSON.stringify(state, null, 2) : describeSwitch(state, mode, paint)}\n`);
    return 0;
  } catch (error) { return fail(error.message); }
}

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

/** The same cleaning for every piece of text inside a result. */
const clean = (result) => JSON.parse(JSON.stringify(result), (_, value) => (typeof value === 'string' ? safe(value) : value));

/** What is wrong with the way --bill, --guard and the rest of the AI-bill commands were asked for, or nothing. */
function misuse(job, values, words) {
  const uses = USES.filter((use) => values[use] !== undefined);
  if (uses.length > 1) {
    const list = uses.map((use) => `--${use}`);
    const joined = list.length === 2 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
    return `Use one of ${joined} at a time.`;
  }
  if (uses.length && job !== 'shrink') return `--${uses[0]} only works with shrink.`;
  if (values.days !== undefined && !['bill', 'simulate', 'diet'].some((use) => values[use] !== undefined) && values.rerun !== 'find') return '--days works with --bill, --simulate, --diet and --rerun find.';
  const extra = ['models', 'tasks', 'budget', 'yes'].find((option) => values[option] !== undefined);
  if (extra && !values.trial && !(extra === 'yes' && values.rerun === 'run')) return `--${extra} only works with --trial${extra === 'yes' ? ' and --rerun run' : ''}.`;
  if (values.rerun !== undefined && !RERUN_MODES.includes(values.rerun)) return '--rerun takes find, run, result or forget.';
  if (values['compare-switch'] && !['run', 'result'].includes(values.rerun)) return '--compare-switch only works with --rerun run and --rerun result.';
  // Saying nothing would let someone believe the answer was about the folder or words they gave.
  if (uses.length && uses[0] !== 'trial') {
    if (words.length || values.in || values.check || values.focus) return `--${uses[0]} is about all your Claude Code work, so it takes no folder, --in, --check or --focus.`;
  }
  if (values.trial && values.focus) return "--trial doesn't use --focus.";
  const changing = ['apply', 'undo', 'keep'].find((option) => values[option] !== undefined);
  if (changing && !values.diet) return `--${changing} only works with --diet.`;
  if (values.apply && values.undo) return 'Use --apply or --undo, not both.';
  if (values.undo && values.keep !== undefined) return '--undo takes no --keep: it puts back everything this command hid.';
  if (values.undo && values.days !== undefined) return '--undo takes no --days: it puts back everything this command hid.';
  if (values.guard !== undefined && !['on', 'off', 'status'].includes(values.guard)) return '--guard takes on, off or status.';
  if (values.compress !== undefined && !['on', 'off', 'status'].includes(values.compress)) return '--compress takes on, off or status.';
  if (values.days !== undefined && !(/^\d+$/.test(values.days) && Number(values.days) >= 1 && Number(values.days) <= 365)) return '--days takes a whole number from 1 to 365.';
  if (values.keep !== undefined && !listOf(values.keep).length) return '--keep takes skill names separated by commas, such as --keep deploy,review.';
  if (values.tasks !== undefined && !(/^\d+$/.test(values.tasks) && Number(values.tasks) >= 1 && Number(values.tasks) <= 10)) return '--tasks takes a whole number from 1 to 10.';
  if (values.budget !== undefined && !(Number(values.budget) > 0 && Number.isFinite(Number(values.budget)) && Number(values.budget) <= 100)) return '--budget takes an amount in dollars above 0 and at most 100, such as 5.';
  if (values.models !== undefined) {
    const names = listOf(values.models);
    if (!names.length) return '--models takes model names separated by commas.';
    const odd = names.find((model) => !isModelName(model));
    if (odd !== undefined) return `That isn't a model name: ${String(odd).slice(0, 60)}`;
  }
  return '';
}

const listOf = (text) => text.split(',').map((item) => item.trim()).filter(Boolean);

/** The period the AI-bill commands look at. */
const daysOf = (values) => (values.days === undefined ? 30 : Number(values.days));

async function billCommand(values, { env, paint, print }) {
  const { isOn } = await import('./switch.js');
  const bill = clean({ ...await makeBill({ days: daysOf(values), env }), helpersOn: await isOn(env) });
  print(bill, () => describeBill(bill, paint));
  return 0;
}

/** Replays the person's own logs with one change at a time. Reads no project and needs no key. */
async function simulateCommand(values, { env, paint, print }) {
  const { makeSimulation } = await import('./simulate.js');
  const simulation = clean(await makeSimulation({ days: daysOf(values), env }));
  print(simulation, () => describeSimulation(simulation, paint));
  return 0;
}

/** What the compressor does, in words someone can act on. Never claims anything was saved. */
function compressText(state, asked) {
  const said = `Shortening very large results is ${state.changed ? 'now ' : asked === 'status' ? '' : 'already '}${state.on ? 'on' : 'off'}.`;
  const rows = [said];
  if (state.on) {
    rows.push(
      'A Claude Code hook shortens any result over 12,000 characters before it joins\nthe conversation, and keeps the full copy in a folder beside the conversation.',
      'Reading files is never shortened, and neither is anything shorter than that.\nFor a large picture opened with Read, it only adds a note of its token cost.',
      'It applies to conversations Claude Code starts from now on.',
    );
  } else rows.push('To turn it on: compressly shrink --compress on');
  return [...rows, `Settings file: ${state.file}`].join('\n');
}

/** Adds or removes the compressor's hook in Claude Code's settings. Needs no key. */
async function compressCommand(values, { env, print }) {
  const { setCompress } = await import('./compress.js');
  const state = clean({ job: 'shrink', kind: 'compress', status: 'done', ...await setCompress(values.compress, { env }) });
  print(state, () => compressText(state, values.compress));
  return 0;
}

/** What fills a conversation's start, and the one command that would change it. Needs no key. */
async function dietCommand(values, { env, paint, print }) {
  const { makeDiet, applyDiet, undoDiet } = await import('./diet.js');
  const ask = { env, days: daysOf(values), keep: values.keep };
  const plan = values.apply ? await applyDiet(ask) : values.undo ? await undoDiet({ env }) : await makeDiet(ask);
  // The names asked to be kept travel with the plan, so the screen can say why nothing was hidden.
  const kept = listOf(values.keep ?? '');
  const diet = clean(kept.length ? { ...plan, kept } : plan);
  print(diet, () => describeDiet(diet, paint));
  return 0;
}

/** One line on whether long conversations left idle get shortened. */
function idleLine({ from, turnedOff }) {
  if (turnedOff) return 'Shortening idle conversations is turned off in these settings, so that was\nleft alone.';
  if (!from) return 'To also shorten long conversations left idle, run:\n  compressly shrink --guard on';
  return `Where Claude Code supports it, a conversation of ${from.toLocaleString('en-US')} tokens or more\nthat sits idle for about an hour is replaced by a summary.\nT3 Code has its own setting for this.`;
}

async function guardCommand(values, { env, print }) {
  const { setGuard } = await import('./sentry.js');
  const guard = clean({ job: 'shrink', kind: 'guard', status: 'done', ...await setGuard(values.guard, { env }) });
  const state = `The guard is ${guard.changed ? 'now ' : values.guard === 'status' ? '' : 'already '}${guard.on ? 'on' : 'off'}.`;
  const meaning = guard.on ? 'Claude Code will warn you before an expensive return.' : 'Turn it on with: compressly shrink --guard on';
  print(guard, () => [`${state} ${meaning}`, guard.on && idleLine(guard.idle), `Settings file: ${guard.file}`].filter(Boolean).join('\n'));
  return 0;
}

/** Does the person's own past tasks again. Only `run --yes` asks a model anything. */
async function rerunCommand(values, { env, paint, note, print, onRun, standIns }) {
  const rerun = await import('./rerun.js');
  const mode = values.rerun;
  const settings = values['compare-switch'] ? rerun.SWITCH_SETTINGS : rerun.EFFORT_SETTINGS;
  const tools = standIns.tools;
  if (mode === 'forget') {
    const gone = clean(await rerun.forget(env));
    print(gone, () => (gone.deleted ? `Deleted every request, check and result in ${gone.folder}.` : 'There was nothing to delete.'));
    return 0;
  }
  if (mode === 'find') {
    note('Looking through your Claude Code logs, and running the checks of the tasks it finds. This asks no model.');
    const found = clean(await rerun.findTasks({ env, days: daysOf(values), note, tools }));
    print(found, () => [
      `Claude Code made ${count(found.looked, 'commit')} here in this period. ${found.fits} ${found.fits === 1 ? 'was' : 'were'} small and changed code and tests together.`,
      `${count(found.added.length, 'new task')} can be done again.`,
      ...Object.entries(found.left).map(([why, n]) => `  Left out ${n}: ${why}`),
      '', `Read them before you go on: ${found.folder}`,
      'Each request was drafted from a commit message. If a request leaves out a name that its',
      'check needs, no setting can pass it. Add it to task.json, or delete the task.',
      '', 'Then see the plan: compressly shrink --rerun run',
    ].join('\n'));
    return 0;
  }
  if (mode === 'run') {
    const [tasks, runs] = [(await rerun.loadTasks(env)).filter(rerun.isProved), await rerun.loadRuns(env)];
    if (!tasks.length) throw new Error('There are no tasks to do again yet. Look for some first: compressly shrink --rerun find');
    const left = rerun.stillToDo(tasks, runs, settings).length;
    if (!values.yes && left) {
      const done = runs.filter((run) => run.tokens?.written);
      const each = done.length ? Math.round(done.reduce((sum, run) => sum + run.seconds, 0) / done.length / 60) : null;
      const plan = clean({ job: 'shrink', kind: 'rerun', status: 'planned', tasks: tasks.map((task) => ({ task: task.id, kind: task.kind })), settings: settings.map((setting) => setting.name), runs: left });
      const command = `compressly shrink --rerun run${values['compare-switch'] ? ' --compare-switch' : ''} --yes`;
      print({ ...plan, command }, () => [
        `${count(tasks.length, 'task')}, ${settings.map((setting) => setting.name).join(', ')}: ${count(left, 'run')} of Claude Code to do now.`,
        `Tasks where the settings disagree are then tried up to 3 times each, so at most ${tasks.length * settings.length * 3} runs in all.`,
        each === null ? 'Each run uses about as much of your plan as doing that task once.' : `The runs so far took about ${count(each, 'minute')} each.`,
        '', 'This uses the limits of your Claude plan. Your code and these requests go to Claude, as',
        'they did the first time. Nothing has been used yet.', '', `To run it:\n  ${command}`,
      ].join('\n'));
      return 0;
    }
    const controller = new AbortController();
    onRun?.({ stop: () => controller.abort() });
    const status = left ? await rerun.runTasks({ env, settings, note, signal: controller.signal, tools }) : 'done';
    const result = clean(await rerun.rerunResult({ env, settings, status }));
    print(result, () => describeRerun(result, paint));
    return status === 'done' ? 0 : 1;
  }
  const result = clean(await rerun.rerunResult({ env, settings }));
  print(result, () => describeRerun(result, paint));
  return 0;
}

/** An argument written so that it can be pasted back into a terminal. */
const quoted = (arg) => (/^[\w./:=,@-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`);

/** Says what a trial is doing, one line for each thing that happens. */
function trialProgress(note, check) {
  const told = new Set();
  const once = (id, text) => { if (!told.has(id)) { told.add(id); note(text); } };
  const short = (commit) => commit.slice(0, 8);
  return (state) => {
    if (state.phase === 'planning') once('planning', `Looking for past commits to redo. This runs your check and costs nothing: ${check}`);
    for (const task of state.tasks) once(`task ${task.commit}`, `Can be a task: ${short(task.commit)} ${task.title}`);
    for (const task of state.dropped) once(`dropped ${task.commit}`, `Skipped ${short(task.commit)}: ${task.reason}`);
    for (const run of state.runs) {
      const id = `${run.task} ${run.model}`;
      if (run.status === 'running') once(`start ${id}`, `${run.model} is redoing ${short(run.task)}. This spends money and can take a while.`);
      else if (run.status !== 'waiting') once(`end ${id}`, `${run.model} on ${short(run.task)}: ${run.status}${run.reason ? `, ${run.reason}` : ''}`);
    }
  };
}

/** Without --yes this only plans, which spends nothing. */
async function trialCommand(argv, values, words, { env, paint, note, print, onRun, standIns }) {
  const { Trial, trialResult, describeTrial } = await import('./trial.js');
  const config = await loadConfig();
  const project = await openProject(resolve(values.in || words[0] || '.'));
  const check = values.check || config.commands[project.root] || project.check;
  if (!check) throw new Error('A trial needs a check to grade the work. Add one: --check "npm test"');
  const trial = new Trial({
    project, check, launch: standIns.launch, onChange: trialProgress(note, check),
    models: values.models === undefined ? undefined : listOf(values.models),
    tasks: values.tasks === undefined ? undefined : Number(values.tasks),
    budget: values.budget === undefined ? undefined : Number(values.budget),
  });
  try {
    onRun?.(trial);
    await trial.plan();
    const planned = clean(trialResult(trial));
    if (trial.state.phase === 'planned' && !trial.state.tasks.length) throw new Error(planned.note);
    if (!values.yes || trial.state.phase !== 'planned') {
      const command = trial.state.phase === 'planned' ? `compressly ${[argv[0], '--yes', ...argv.slice(1)].map(quoted).join(' ')}` : undefined;
      print({ ...planned, command }, () => `${describeTrial(planned, paint)}${command ? `\n\nTo run it:\n  ${safe(command)}` : ''}`);
      return command ? 0 : 1;
    }
    // A fault part of the way through still prints the result, because money may already be spent.
    await trial.start().catch(() => {});
    const done = clean(trialResult(trial));
    print({ ...done, error: trial.state.error ? safe(trial.state.error) : undefined }, () => describeTrial(done, paint));
    return trial.state.phase === 'done' ? 0 : 1;
  } finally {
    await trial.close();
  }
}

/** Runs one job and returns the exit code. */
export async function runCli(argv, { out = process.stdout, err = process.stderr, env = process.env, onRun } = {}, standIns = {}) {
  const [job, ...rest] = Object.hasOwn(SHORT, argv[0]) ? [...SHORT[argv[0]], ...argv.slice(1)] : argv;
  const wrong = (message) => { err.write(`${message}\nRun compressly --help to see what it can do.\n`); return 2; };
  let values;
  let words;
  try { ({ values, positionals: words } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true })); } catch (error) { return wrong(error.message); }
  if (values.help) { out.write(`${HELP}\n`); return 0; }
  const switching = SWITCH.includes(job);
  const question = job === 'ask' ? words.join(' ').trim() : '';
  if (job === 'ask' && !question) return wrong('Add a question: compressly ask "How does login work?"');
  if (!switching && job !== 'ask' && words.length > 1) return wrong(`I don't know what to do with "${words[1]}".`);
  if (!switching && values.fix && job !== 'protect') return wrong('--fix only works with protect.');
  if (!switching && values.deep && job !== 'ask') return wrong('--deep only works with ask.');
  const mistake = switching ? '' : misuse(job, values, job === 'ask' ? [] : words);
  if (mistake) return wrong(mistake);

  const outColour = Boolean(out.isTTY && !env.NO_COLOR);
  const errColour = Boolean(err.isTTY && !env.NO_COLOR);
  const paint = {
    star: (text) => (outColour ? `\x1b[38;2;147;165;255m${text}\x1b[0m` : text),
    quiet: (text) => (outColour ? `\x1b[2m${text}\x1b[0m` : text),
  };
  const errStar = (text) => (errColour ? `\x1b[38;2;147;165;255m${text}\x1b[0m` : text);
  const note = (text) => err.write(`${errStar('✦')} ${safe(text)}\n`);
  const kind = switching ? 'switch' : values.bill ? 'bill' : values.trial ? 'trial' : values.guard !== undefined ? 'guard'
    : values.simulate ? 'simulate' : values.compress !== undefined ? 'compress' : values.diet ? 'diet' : values.rerun !== undefined ? 'rerun' : undefined;
  const fail = (message) => { if (values.json) out.write(`${JSON.stringify({ job: switching ? 'shrink' : job, kind, status: 'failed', error: safe(message) }, null, 2)}\n`); else err.write(`${safe(message)}\n`); return 1; };

  if (switching) return switchCommand(job, values, words, { env, out, note, paint, wrong, fail });

  let run;
  try {
    // The AI-bill commands need no model or project, so they come before both.
    const print = (object, text) => out.write(`${values.json ? JSON.stringify(object, null, 2) : text()}\n`);
    if (values.bill) {
      const code = await billCommand(values, { env, paint, print });
      if (isTemporary()) note(`You are trying a temporary copy. To keep Compressly, and to use the commands above: ${INSTALL}`);
      return code;
    }
    if (values.simulate) return await simulateCommand(values, { env, paint, print });
    if (values.diet) return await dietCommand(values, { env, paint, print });
    if (values.compress !== undefined) return await compressCommand(values, { env, print });
    if (values.guard !== undefined) return await guardCommand(values, { env, print });
    if (values.rerun !== undefined) return await rerunCommand(values, { env, paint, note, print, onRun, standIns });
    if (values.trial) return await trialCommand(argv, values, words, { env, paint, note, print, onRun, standIns });

    const config = await loadConfig();
    const provider = pickProvider(config, env);
    const project = await openProject(resolve(values.in || (job === 'ask' ? '.' : words[0] || '.')));
    const check = values.check || config.commands[project.root] || project.check;
    const hot = job === 'shrink' ? await hotFilesForProject(project.root, { env }) : [];
    const hotCode = hot.filter((item) => project.files.some((file) => file.path === item.path && file.code && !file.test && !file.rules)).slice(0, 10);
    if (hotCode.length) note(`Starting with the ${count(hotCode.length, 'code file')} Claude Code read most here: ${hotCode.slice(0, 3).map((item) => item.path).join(', ')}${hotCode.length > 3 ? ` and ${hotCode.length - 3} more` : ''}.`);
    const told = new Set();
    const once = (id, text) => { if (!told.has(id)) { told.add(id); note(text); } };
    run = new Run({
      project, provider, job, wish: question || values.focus || '', check, deep: values.deep, hot,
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
