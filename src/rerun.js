// Which of my AI tasks would have gone just as well on a cheaper setting? A rerun answers with the person's own past
// tasks: Claude Code does each one again at low, medium and high effort, and a hidden check says whether it worked.
//
// This is the one part of Shrink that has to keep some of what the person wrote, because a task can't be done again
// without its request. So it is opt-in, stays in one private folder on this computer, and `forget` deletes all of it.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism, freemem, homedir, loadavg } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { addChecks, findProgram, isFolder, makeCopy, openRelay } from './box.js';
import { setCompress } from './compress.js';
import { home } from './config.js';
import { EFFORTS, RERUN_LIMITS, RERUN_MODEL, boxed, isTrialTest, redact, rerunLaunch, testsPassed, whyNotShown } from './guard.js';
import { BIN, nodePath } from './hookpath.js';
import { findLogs, linesOf, logFolders } from './logs.js';
import { findCheck, isSecretFile } from './repo.js';
import { setGuard } from './sentry.js';
import { readSettings } from './settings.js';
import { git } from './shell.js';
import { runClaude } from './trial.js';
import { INSTALLED } from './workshop.js';

const GB = 1024 ** 3;
const PORT = 8317;
const BRIDGE = fileURLToPath(new URL('./bridge.js', import.meta.url));
const TRIES_WHEN_UNSURE = 3;
const MOST_FOUND = 12;
const MOST_FILES = 15;
const MOST_LINES = 400;
const COMMIT_WITHIN = 15 * 60; // seconds from the command that made a commit to the commit itself
const DAY = 24 * 60 * 60 * 1000;

export const EFFORT_SETTINGS = EFFORTS.map((effort) => ({ name: effort, effort }));
// The same effort twice, with the person's own skills in both, so that only Compressly's switch differs.
export const SWITCH_SETTINGS = [false, true].map((helpers) => ({ name: `switch ${helpers ? 'on' : 'off'}`, effort: 'medium', skills: true, helpers }));

const KINDS = { feat: 'new feature', fix: 'bug fix', refactor: 'tidying', perf: 'speed' };
const folderOf = (env) => join(home(env), 'rerun');
const median = (numbers) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return !sorted.length ? null : sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const mean = (numbers) => numbers.reduce((sum, number) => sum + number, 0) / numbers.length;

// ---------------------------------------------------------------- the private folder

/** What a proof covers. A task that was changed since has to be proved again. */
const printOf = ({ start, known, request, check, files }) => createHash('sha256').update(JSON.stringify([start, known, request, check, files])).digest('hex');

export async function loadTasks(env = process.env) {
  const tasks = [];
  const folder = join(folderOf(env), 'tasks');
  for (const id of (await readdir(folder).catch(() => [])).sort()) {
    const text = await readFile(join(folder, id, 'task.json'), 'utf8').catch(() => null);
    if (text === null) continue;
    let task;
    try { task = JSON.parse(text); } catch { throw new Error(`This task file isn't valid JSON: ${join(folder, id, 'task.json')}`); }
    const missing = ['root', 'start', 'known', 'request', 'check'].find((key) => typeof task[key] !== 'string' || !task[key].trim());
    if (missing || !Array.isArray(task.files) || !task.files.length) throw new Error(`The task "${id}" has no ${missing || 'files'}.`);
    const hidden = (task.show ?? []).map((path) => [path, whyNotShown(path, homedir())]).find(([, why]) => why);
    if (hidden) throw new Error(`The task "${id}" asks to show ${hidden[0]}. ${hidden[1]}`);
    // Whatever wrote the request, a key in it is taken out before it goes anywhere.
    tasks.push({ kind: 'task', show: [], env: {}, ...task, id, request: redact(task.request).clean, folder: join(folder, id) });
  }
  return tasks;
}

async function saveTask(env, id, task, files = {}) {
  const folder = join(folderOf(env), 'tasks', id);
  await mkdir(join(folder, 'check'), { recursive: true, mode: 0o700 });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, 'check', path)), { recursive: true });
    await writeFile(join(folder, 'check', path), content, { mode: 0o600 });
  }
  await writeFile(join(folder, 'task.json'), `${JSON.stringify(task, null, 2)}\n`, { mode: 0o600 });
}

/** Every finished run as numbers. A line cut short by a power cut is passed over. */
export async function loadRuns(env = process.env) {
  const text = await readFile(join(folderOf(env), 'runs.jsonl'), 'utf8').catch(() => '');
  return text.split('\n').flatMap((line) => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } });
}

export async function forget(env = process.env) {
  const there = await isFolder(folderOf(env));
  await rm(folderOf(env), { recursive: true, force: true });
  return { job: 'shrink', kind: 'rerun', status: 'done', mode: 'forget', deleted: there, folder: folderOf(env) };
}

// ---------------------------------------------------------------- finding tasks

/** When and where Claude Code ran `git commit`. The command is only used to recognise the commit, and then dropped. */
async function commitsMade(folders, since) {
  const made = [];
  for (const { path } of await findLogs(folders, since)) {
    try {
      for await (const text of linesOf(path)) {
        if (!text.includes('"tool_use"') || !text.includes('commit')) continue;
        let line;
        try { line = JSON.parse(text); } catch { continue; }
        for (const part of Array.isArray(line?.message?.content) ? line.message.content : []) {
          const command = part?.type === 'tool_use' && part.input?.command;
          if (typeof command === 'string' && /\bgit\b[^\n]*\bcommit\b/.test(command) && typeof line.cwd === 'string') made.push({ at: Date.parse(line.timestamp) / 1000, cwd: line.cwd, command });
        }
      }
    } catch { /* a log that vanished or can't be read is passed over */ }
  }
  return made;
}

/** Small commits Claude Code made that changed code and tests together, newest first. */
async function candidates(env, since) {
  const made = await commitsMade(logFolders(env), since);
  const roots = new Map();
  for (const { cwd } of made) {
    if (roots.has(cwd)) continue;
    const shared = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => '');
    roots.set(cwd, shared.trim().endsWith('/.git') ? dirname(shared.trim()) : '');
  }
  const found = [];
  let looked = 0;
  for (const root of new Set([...roots.values()].filter(Boolean))) {
    const mine = made.filter(({ cwd }) => roots.get(cwd) === root);
    const log = await git(root, ['log', '--all', '--no-merges', `--since=${new Date(since).toISOString()}`, '--format=%H%x09%ct%x09%P%x09%s']).catch(() => '');
    for (const entry of log.split('\n').filter(Boolean)) {
      const [commit, seconds, parent, ...rest] = entry.split('\t');
      const subject = rest.join('\t');
      const at = Number(seconds);
      if (!parent || !mine.some((call) => at >= call.at - 2 && at <= call.at + COMMIT_WITHIN && call.command.includes(subject))) continue;
      looked++;
      const sizes = (await git(root, ['diff-tree', '-r', '--no-renames', '--numstat', '-z', parent, commit])).split('\0').filter(Boolean).map((row) => row.split('\t'));
      const paths = sizes.map(([, , path]) => path);
      const lines = sizes.reduce((sum, [added, removed]) => sum + (Number(added) || 0) + (Number(removed) || 0), 0);
      const tests = paths.filter(isTrialTest);
      if (!tests.length || tests.length === paths.length || paths.length > MOST_FILES || lines > MOST_LINES || paths.some(isSecretFile)) continue;
      found.push({ root, start: parent, known: commit, at, subject, tests });
    }
  }
  return { looked, found: found.sort((a, b) => b.at - a.at) };
}

/** Looks for past tasks and writes each one down as a draft the person can read and change. Asks no model. */
export async function findTasks({ env = process.env, days = 30, now = Date.now(), note = () => {}, tools } = {}) {
  const { looked, found } = await candidates(env, now - days * DAY);
  const known = new Set((await loadTasks(env)).map((task) => task.known));
  const added = [];
  const left = {};
  const leave = (why) => { left[why] = (left[why] || 0) + 1; };
  for (const { root, start, known: commit, subject, tests } of found) {
    if (known.has(commit)) continue;
    if (added.length >= MOST_FOUND) { leave('enough tasks were found'); continue; }
    const check = await findCheck(root);
    if (!check) { leave('the project has no check'); continue; }
    const message = redact((await git(root, ['log', '-1', '--no-show-signature', '--format=%B', commit])).replace(/^[\w-]+-by: .*$/gim, '').trim()).clean;
    const files = {};
    for (const path of tests) {
      const text = await git(root, ['cat-file', 'blob', `${commit}:${path}`]).catch(() => null);
      if (text !== null) files[path] = text;
    }
    if (!Object.keys(files).length) { leave('its tests were deleted'); continue; }
    const id = `${basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${commit.slice(0, 8)}`;
    const task = { kind: KINDS[/^(\w+)/.exec(subject)?.[1]] ?? 'other', root, start, known: commit, request: message, check, files: Object.keys(files) };
    await saveTask(env, id, task, files);
    const [saved] = (await loadTasks(env)).filter((item) => item.id === id);
    const why = await prove(saved, { env, tools });
    if (why) { leave(why); await rm(saved.folder, { recursive: true, force: true }); } else { added.push(id); note(`Can be done again: ${id}`); }
  }
  return { job: 'shrink', kind: 'rerun', status: 'done', mode: 'find', looked, fits: found.length, added, left, folder: join(folderOf(env), 'tasks') };
}

// ---------------------------------------------------------------- the box

/** The programs a rerun needs. Without a closed box there is no rerun, so this fails instead of doing without. */
export function findTools(path = process.env.PATH) {
  const tools = Object.fromEntries(['bwrap', 'claude', 'node'].map((name) => [name, findProgram(name, path)]));
  if (process.platform !== 'linux' || !tools.bwrap) throw new Error('A rerun needs Linux and bubblewrap (the "bwrap" program), because the AI works in a closed box.');
  if (!tools.claude) throw new Error('Claude Code could not be found. Install it, then try again.');
  return { ...tools, scope: Boolean(findProgram('systemd-run', path)), launch: runClaude };
}

/** Everything one box needs on disk, removed however the work ends. */
export async function withBox(env, task, commit, work) {
  const base = join(folderOf(env), 'work');
  const dir = join(base, randomUUID().slice(0, 8)); // short, because a socket's path may not be long
  const box = { dir, copy: join(dir, 'copy'), home: join(dir, 'home') };
  try {
    await mkdir(box.home, { recursive: true, mode: 0o700 });
    await makeCopy(task.root, commit, box.copy);
    // Only the box's own name. The real file could name the person's other computers.
    await writeFile(join(dir, 'hosts'), '127.0.0.1 localhost\n::1 localhost\n');
    box.show = [[join(dir, 'hosts'), '/etc/hosts']];
    for (const name of INSTALLED) if (name !== 'target' && await isFolder(join(task.root, name)) && !await isFolder(join(box.copy, name))) box.show.push([await realpath(join(task.root, name)), `/work/${name}`]);
    for (const path of task.show) box.show.push([path, path]);
    box.layers = [];
    // Build output made beforehand, so that a run doesn't spend its time building the same things again.
    if (task.built) {
      const layer = { from: join(folderOf(env), 'built', basename(task.built)), changes: join(dir, 'changes'), scratch: join(dir, 'scratch'), to: '/work/target' };
      for (const folder of [layer.changes, layer.scratch]) await mkdir(folder);
      box.layers.push(layer);
    }
    return await work(box);
  } finally {
    await removeBox(dir);
  }
}

/** Runs one command in a box. `show` and `env` add to what the task itself asks for. */
function inBox(tools, box, task, { command, input = '', show = [], env = {}, minutes = RERUN_LIMITS.minutes, signal }) {
  const [program, ...args] = boxed({
    copy: box.copy, home: box.home, layers: box.layers, scope: tools.scope, command,
    show: [[tools.node, '/opt/rerun/node'], ...box.show, ...show], env: { ...task.env, ...env },
  });
  const late = AbortSignal.timeout(minutes * 60_000);
  return tools.launch(args, { cwd: box.copy, env: process.env, input, command: program, signal: signal ? AbortSignal.any([signal, late]) : late, box, task }).then((out) => ({ ...out, late: late.aborted }));
}

/** Adds the hidden check and runs it, without a way out of the box. A failure is only believed twice in a row. */
async function grade(tools, box, task, signal) {
  await addChecks(box.copy, join(task.folder, 'check'), task.files);
  const once = () => inBox(tools, box, task, { command: ['/bin/sh', '-c', task.check], signal });
  let out = await once();
  const first = out.code === 0;
  if (!first && !out.late && !signal?.aborted) out = await once();
  const output = `${out.stdout}\n${out.stderr}`;
  return { ok: out.code === 0 && !out.late, shaky: !first && out.code === 0, late: out.late, passing: testsPassed(output), output: output.slice(-6000) };
}

/** Why a task can't be used, or '' once its check fails on the starting code and passes on the known good result. */
export async function prove(task, { env = process.env, tools = findTools(), signal } = {}) {
  const at = (commit) => withBox(env, task, commit, (box) => grade(tools, box, task, signal));
  const before = await at(task.start);
  if (before.ok) return 'its check already passes on the starting code';
  if (before.late) return 'its check takes too long';
  const after = await at(task.known);
  if (after.shaky) return 'its check gives different answers each time';
  if (!after.ok) return 'its check fails on the known good result';
  const { folder, id, ...kept } = task;
  await saveTask(env, id, { ...kept, proved: { print: printOf(task), passing: after.passing } });
  return '';
}

export const isProved = (task) => task.proved?.print === printOf(task);

/**
 * The tasks that may be used with these settings. With the switch on, the box also holds Compressly's own program,
 * and for a task from Compressly's own history that would show the answer. So the switch comparison leaves those out.
 */
export async function readyTasks(env, settings = EFFORT_SETTINGS) {
  const proved = (await loadTasks(env)).filter(isProved);
  return settings.some((setting) => setting.helpers) ? proved.filter((task) => !existsSync(join(task.root, 'bin/compressly.js'))) : proved;
}

// ---------------------------------------------------------------- the runs

const COUNTS = ['passed', 'failed'];
const triesOf = (runs, task, setting) => runs.filter((run) => run.task === task.id && run.setting === setting.name && COUNTS.includes(run.result));
const rateOf = (tries) => tries.filter((run) => run.result === 'passed').length / tries.length;

/**
 * What is still to do: every task once with every setting, then the tasks where the settings disagree until each has
 * three tries. The order turns with each task, so that no setting is always first.
 */
export function stillToDo(tasks, runs, settings) {
  const turn = (list, by) => list.map((_, i) => list[(i + by) % list.length]);
  const first = tasks.flatMap((task, i) => turn(settings, i).filter((setting) => !triesOf(runs, task, setting).length).map((setting) => ({ task, setting })));
  if (first.length) return first;
  const unsure = tasks.filter((task) => new Set(settings.map((setting) => rateOf(triesOf(runs, task, setting)))).size > 1);
  const left = unsure.flatMap((task, i) => turn(settings, i).map((setting) => ({ task, setting, left: TRIES_WHEN_UNSURE - triesOf(runs, task, setting).length })));
  return Array.from({ length: TRIES_WHEN_UNSURE }, (_, round) => left.filter((item) => item.left > round).map(({ task, setting }) => ({ task, setting }))).flat();
}

/** How Claude Code signs in. A key that is billed by use is refused: a rerun only uses a plan. */
export function signIn(env) {
  if (env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is set, and that key is billed by use. A rerun only runs on a plan, so nothing was started.');
  if (!env.ANTHROPIC_BASE_URL || !env.ANTHROPIC_AUTH_TOKEN) throw new Error('For now a rerun only works where Claude Code reaches your plan through ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN. Nothing was started.');
  return { base: env.ANTHROPIC_BASE_URL, token: env.ANTHROPIC_AUTH_TOKEN };
}

const ENDING = `

Work in this folder until the change is finished. You have a shell, and no internet. Tests you can't see will check the result. Don't commit; leave the changes in the folder.`;

/** Claude Code's settings for the switch comparison: the person's skills on both sides, Compressly's part on one. */
async function prepareHome(box, setting, env) {
  if (!setting.skills) return [];
  const boxEnv = { HOME: box.home };
  await mkdir(join(box.home, '.claude'), { recursive: true });
  const settingsFile = join(box.home, '.claude', 'settings.json');
  const show = [];
  for (const place of ['.claude/skills', '.agents/skills']) if (await isFolder(join(env.HOME || homedir(), place))) show.push([await realpath(join(env.HOME || homedir(), place)), `/home/agent/${place}`]);
  if (!setting.helpers) return show;
  const { settings } = await readSettings(env);
  await writeFile(settingsFile, JSON.stringify(settings?.skillOverrides ? { skillOverrides: settings.skillOverrides } : {}));
  await setGuard('on', { env: boxEnv });
  await setCompress('on', { env: boxEnv });
  const node = nodePath();
  return [...show, [await realpath(node), node], [await realpath(dirname(dirname(BIN))), dirname(dirname(BIN))]];
}

/** Does one task once with one setting and returns the numbers. Nothing that was written is in them. */
export async function runOnce({ task, setting, env, tools, signal, account, keep }) {
  return withBox(env, task, task.start, async (box) => {
    const socket = join(box.dir, 's');
    const relay = await openRelay({ socket, ...account });
    const began = performance.now();
    let out;
    try {
      const show = await prepareHome(box, setting, env);
      out = await inBox(tools, box, task, {
        command: ['/opt/rerun/node', '/opt/rerun/bridge.mjs', '/run/relay', String(PORT), '/opt/rerun/claude', ...rerunLaunch(setting)],
        input: task.request + ENDING, signal,
        show: [[BRIDGE, '/opt/rerun/bridge.mjs'], [tools.claude, '/opt/rerun/claude'], [socket, '/run/relay'], ...show],
        env: {
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_AUTH_TOKEN: 'kept-outside-the-box',
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
        },
      });
    } finally {
      await relay.close();
    }
    const seconds = Math.round((performance.now() - began) / 1000);
    const { seen } = relay;
    const answer = readAnswer(out.stdout);
    const used = Object.values(answer?.modelUsage ?? {});
    const add = (key) => used.reduce((sum, use) => sum + (Number(use[key]) || 0), 0);
    const run = {
      task: task.id, kind: task.kind, setting: setting.name, result: '', why: '', seconds, turns: answer?.num_turns ?? null, requests: seen.requests,
      tokens: { fresh: add('inputTokens') + add('cacheCreationInputTokens'), again: add('cacheReadInputTokens'), written: add('outputTokens') }, listPrice: add('costUSD'),
      asked: { models: [...seen.models], efforts: [...seen.efforts] }, at: new Date().toISOString(),
    };
    const outOfTurns = answer?.subtype === 'error_max_turns' || seen.tooMany;
    if (signal?.aborted) return { ...run, result: 'stopped' };
    if (seen.limited) return { ...run, result: 'limit' };
    // Running out of room is a try that didn't do the task. Claude Code itself failing says nothing about the setting.
    if (!out.late && !outOfTurns && (out.code !== 0 || !answer || answer.is_error)) {
      await keep(run, { error: `${out.stderr}\n${out.stdout}`.slice(-4000) });
      return { ...run, result: 'broke', why: 'Claude Code ended with an error' };
    }
    const changed = await inBox(tools, box, task, { command: ['/bin/sh', '-c', "git -c core.hooksPath=/dev/null add -A . ':!target' && git diff --cached \"$(git rev-list --max-parents=0 HEAD | tail -1)\""], signal });
    const graded = await grade(tools, box, task, signal);
    if (signal?.aborted) return { ...run, result: 'stopped' };
    const fewer = graded.ok && task.proved.passing !== null && !(graded.passing >= task.proved.passing);
    run.result = graded.ok && !fewer ? 'passed' : 'failed';
    if (run.result === 'failed') run.why = outOfTurns ? 'it ran out of turns' : out.late ? 'it ran out of time' : fewer ? 'fewer tests ran than with the known good result' : 'the hidden check failed';
    await keep(run, { diff: changed.stdout, check: graded.output, said: String(answer?.result ?? '') });
    return run;
  });
}

function readAnswer(stdout) {
  for (const text of [stdout, stdout.trim().split('\n').pop()]) {
    try { const answer = JSON.parse(text); if (answer && typeof answer === 'object') return answer; } catch { /* try the next shape */ }
  }
  return null;
}

/** Waits while the computer is busy with other work. Returns how many runs may go on at once, or 0 to give up. */
async function roomFor({ signal, note, look = () => ({ load: loadavg()[0], free: freemem() }) }) {
  for (let i = 0; i < 60 && !signal?.aborted; i++) {
    const { load, free } = look();
    if (load <= availableParallelism() && free >= 2.5 * GB) return free >= 4 * GB ? 2 : 1;
    if (!i) note('This computer is busy, so the next run waits.');
    await sleep(30_000, undefined, { signal }).catch(() => {});
  }
  return 0;
}

/** Makes sure two reruns never use the plan at the same time. */
async function onlyOne(env, work) {
  const lock = join(folderOf(env), 'running');
  const holder = Number(await readFile(lock, 'utf8').catch(() => 0));
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  if (holder && alive(holder)) throw new Error('A rerun is already going on.');
  await rm(lock, { force: true });
  await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  try {
    await clearOld(join(folderOf(env), 'work'));
    return await work();
  } finally { await rm(lock, { force: true }); }
}

/** Removes copies that an earlier rerun left behind, for example after a power cut. */
async function clearOld(work) {
  for (const name of await readdir(work).catch(() => [])) {
    const age = Date.now() - (await stat(join(work, name)).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs;
    if (/^[0-9a-f]{8}$/.test(name) && age > DAY) await removeBox(join(work, name));
  }
}

async function removeBox(dir) {
  await rm(dir, { recursive: true, force: true }).catch(async () => {
    // An overlay leaves a folder without any permissions behind.
    await runClaude(['-R', 'u+rwX', dir], { cwd: dirname(dir), env: process.env, input: '', command: 'chmod' });
    await rm(dir, { recursive: true, force: true });
  });
}

/** Everything that is still to do, two at a time at most. Each finished run is saved at once, so it can go on later. */
export async function runTasks({ env = process.env, settings = EFFORT_SETTINGS, only, note = () => {}, signal, tools = findTools(), room = roomFor } = {}) {
  const account = signIn(env);
  const tasks = (await readyTasks(env, settings)).filter((task) => !only || only.includes(task.id));
  if (!tasks.length) throw new Error('There are no tasks to do again yet. Look for some first: compressly shrink --rerun find');
  const folder = folderOf(env);
  const keep = async (run, parts) => {
    const dir = join(folder, 'details', `${run.task}-${run.setting.replace(' ', '-')}-${Date.now()}`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const [name, text] of Object.entries(parts)) await writeFile(join(dir, `${name}.txt`), redact(String(text)).clean, { mode: 0o600 });
  };
  return onlyOne(env, async () => {
    let stopped = '';
    let broke = 0;
    const doOne = async (next) => {
      const run = await runOnce({ ...next, env, tools, signal, account, keep });
      if (COUNTS.includes(run.result)) broke = 0; else if (run.result === 'broke') broke++;
      await appendFile(join(folder, 'runs.jsonl'), `${JSON.stringify(run)}\n`, { mode: 0o600 });
      note(`${run.task}, ${run.setting}: ${run.result}${run.why ? `, ${run.why}` : ''} (${run.seconds} s)`);
      if (run.result === 'limit') stopped = 'limit';
      else if (broke >= 2) stopped = 'broke';
    };
    const over = () => stopped || signal?.aborted;
    while (!over()) {
      const queue = stillToDo(tasks, await loadRuns(env), settings);
      if (!queue.length) break;
      const going = new Set();
      try {
        while (going.size || (queue.length && !over())) {
          const most = queue.length && !over() ? await room({ signal, note }) : 0;
          if (!most && queue.length && !over()) stopped = 'busy';
          if (going.size < most && !over()) {
            const work = doOne(queue.shift()).finally(() => going.delete(work));
            going.add(work);
          } else if (going.size) await Promise.race(going);
        }
      } finally { await Promise.allSettled(going); }
    }
    return signal?.aborted ? 'stopped' : stopped || 'done';
  });
}

// ---------------------------------------------------------------- the result

/** The chance of a split at least this uneven if the two settings were equally good (a two-sided sign test). */
export function chanceOfSplit(worse, better) {
  const n = worse + better;
  let ways = 1;
  let sum = 0;
  for (let i = 0; i <= Math.min(worse, better); i++) { sum += ways; ways = (ways * (n - i)) / (i + 1); }
  return n ? Math.min(1, (2 * sum) / 2 ** n) : 1;
}

/** How one task went with a cheaper setting, set beside the dearest one that was tried. */
function verdict(cheap, dear) {
  if (!cheap || !dear) return 'not finished';
  const all = (side) => side.passed === side.tries;
  if (all(cheap) && all(dear)) return 'held up';
  if (!cheap.passed && !dear.passed) return 'failed on both';
  if (!cheap.passed && all(dear)) return 'did not hold up';
  return "can't tell";
}

/** The whole result in a stable shape. It holds counts and the tasks' names, and nothing that was written. */
export async function rerunResult({ env = process.env, settings = EFFORT_SETTINGS, status = 'done' } = {}) {
  const [tasks, runs] = [await readyTasks(env, settings), await loadRuns(env)];
  const rows = tasks.map((task) => {
    const sides = settings.map((setting) => {
      const tries = triesOf(runs, task, setting);
      return tries.length ? { passed: tries.filter((run) => run.result === 'passed').length, tries: tries.length } : null;
    });
    return { task: task.id, kind: task.kind, sides, verdicts: sides.slice(0, -1).map((side) => verdict(side, sides.at(-1))) };
  });
  const sides = settings.map((setting, i) => {
    // A task that was tried three times must not weigh three times as much, so its tries are averaged first.
    const each = tasks.map((task) => triesOf(runs, task, setting)).filter((tries) => tries.length);
    const middle = (pick) => median(each.map((tries) => mean(tries.map(pick))));
    const dear = settings.length - 1;
    const both = rows.filter((row) => row.sides[i] && row.sides[dear]);
    const gap = (row) => row.sides[i].passed / row.sides[i].tries - row.sides[dear].passed / row.sides[dear].tries;
    const [worse, better] = [both.filter((row) => gap(row) < 0).length, both.filter((row) => gap(row) > 0).length];
    return {
      setting: setting.name, tasks: each.length, tries: each.flat().length, passed: each.flat().filter((run) => run.result === 'passed').length,
      written: middle((run) => run.tokens.written), sent: middle((run) => run.tokens.fresh + run.tokens.again), seconds: middle((run) => run.seconds), turns: middle((run) => run.turns ?? 0), listPrice: middle((run) => run.listPrice),
      beside: i === dear ? null : { worse, better, same: both.length - worse - better, chance: chanceOfSplit(worse, better) },
    };
  });
  const counted = runs.filter((run) => settings.some((setting) => setting.name === run.setting));
  const sum = (pick) => counted.reduce((total, run) => total + pick(run), 0);
  return {
    job: 'shrink', kind: 'rerun', status, model: RERUN_MODEL, settings: settings.map(({ name }) => name), tasks: rows, sides, toDo: stillToDo(tasks, runs, settings).length,
    used: { runs: counted.length, notCounted: counted.filter((run) => !COUNTS.includes(run.result)).length, written: sum((run) => run.tokens.written), sent: sum((run) => run.tokens.fresh + run.tokens.again), minutes: Math.round(sum((run) => run.seconds) / 60) },
    folder: folderOf(env),
  };
}
