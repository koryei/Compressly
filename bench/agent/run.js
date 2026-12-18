// Gives one task to the agent, then grades the result with Fastify's own tests.
// node bench/agent/run.js with|without <task> --fastify <full clone> --out <folder>
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { costOf } from '../../src/model.js';
import { SAVANT, home } from '../../src/config.js';

const ASK = 'Before you change anything, ask Compressly every place this change touches and what it could break. When you think you are done, ask Compressly what you missed, and fix it.';
const RULES = "You are in the project's folder. Make this change completely: the code, the types, the documents and the tests. Work only in this folder, and don't look the change up online.";
const MINUTES = 40;

const { positionals: [way, task], values } = parseArgs({ allowPositionals: true, options: { fastify: { type: 'string' }, out: { type: 'string' } } });
if (!['with', 'without'].includes(way) || !task || !values.fastify || !values.out) throw new Error('Use: run.js with|without <task> --fastify <full clone> --out <folder>');
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(values.out);
mkdirSync(out, { recursive: true });

const git = (...args) => execFileSync('git', ['-C', values.fastify, ...args], { maxBuffer: 1e9 });
const unpack = (commit, folder, ...paths) => execFileSync('tar', ['-x', '-C', folder], { input: git('archive', commit, ...paths) });
const inside = (folder, command, args, more = {}) => spawnSync(command, args, { cwd: folder, encoding: 'utf8', maxBuffer: 1e9, ...more });
const changed = git('show', '--name-only', '--format=', task).toString().trim().split('\n');

/** The project just before the change, with the packages it needs and no link to what came next. */
function prepare() {
  const folder = mkdtempSync(join(tmpdir(), 'fastify-'));
  unpack(task, folder, 'package.json');
  inside(folder, 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund']);
  unpack(`${task}^`, folder);
  inside(folder, 'git', ['init', '-q']);
  writeFileSync(join(folder, '.git/info/exclude'), '.vibe/\nnode_modules/\npackage-lock.json\n');
  inside(folder, 'git', ['add', '-A']);
  // --no-verify: a commit-message hook on the computer must not be able to leave the project without a starting point.
  inside(folder, 'git', ['-c', 'user.name=bench', '-c', 'user.email=bench@example.com', 'commit', '-q', '--no-verify', '-m', 'chore: import the project before the change']);
  return folder;
}

/** Runs the hidden tests over the agent's work. Test files the agent wrote or changed are replaced by the team's. */
function grade(folder) {
  // The agent may have committed its work, so everything is compared with the commit the project started from.
  const start = inside(folder, 'git', ['rev-list', '--max-parents=0', 'HEAD']).stdout.trim().split('\n').pop();
  inside(folder, 'git', ['add', '-A']);
  writeFileSync(join(out, 'change.diff'), inside(folder, 'git', ['diff', '--cached', start]).stdout);
  const touched = inside(folder, 'git', ['diff', '--cached', '--name-only', start]).stdout.split('\n');
  const docs = changed.filter((path) => path.startsWith('docs/'));
  unpack(task, folder, ...changed.filter((path) => path.startsWith('test/')));
  const unit = inside(folder, 'node', ['--test', '--test-timeout=60000', '--test-force-exit', ...changed.filter((path) => /^test\/.*\.test\.js$/.test(path))]).stdout;
  const number = (word) => Number(unit.match(new RegExp(`^ℹ ${word} (\\d+)`, 'm'))?.[1] ?? NaN);
  const types = inside(folder, 'npx', ['tstyche']).status === 0;
  const [pass, fail] = [number('pass'), number('fail')];
  return { solved: pass > 0 && fail === 0 && types, pass, fail, types, docsChanged: docs.filter((path) => touched.includes(path)).length, docsExpected: docs.length };
}

const add = (total, usage) => ({ read: total.read + usage.input_tokens, cached: total.cached + usage.cached_input_tokens, wrote: total.wrote + usage.output_tokens });

const folder = prepare();
const usageFile = join(out, 'compressly.jsonl');
writeFileSync(usageFile, '');
if (way === 'with') {
  mkdirSync(join(folder, '.vibe'));
  const words = (value) => JSON.stringify(value);
  writeFileSync(join(folder, '.vibe/config.toml'), `[[mcp_servers]]\nname = "compressly"\ntransport = "stdio"\ncommand = ${words(process.execPath)}\nargs = [${words(join(here, 'serve.js'))}]\nenv = { USAGE_FILE = ${words(usageFile)}, COMPRESSLY_HOME = ${words(home())} }\nstartup_timeout_sec = 30\n`);
}
const brief = [readFileSync(join(here, 'tasks', `${task}.md`), 'utf8'), RULES, ...(way === 'with' ? [ASK] : [])].join('\n\n');
writeFileSync(join(out, 'brief.md'), brief);

const started = Date.now();
const log = openSync(join(out, 'steps.jsonl'), 'w');
inside(folder, 'vibe', ['--workdir', folder, '--trust', '--model', 'deepseek-flash', '--auto-approve', '--time-limit', String(MINUTES * 60), '--output', 'streaming', '--output-dir', join(out, 'session'), '--prompt-file', join(out, 'brief.md'), '-p'], { stdio: ['ignore', log, log] });
const seconds = Math.round((Date.now() - started) / 1000);

const session = existsSync(join(out, 'session/export.json')) ? JSON.parse(readFileSync(join(out, 'session/export.json'), 'utf8')) : null;
const parts = session ? [session, ...(session.subagents || [])] : [];
const looks = readFileSync(usageFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
const result = {
  way, task, ...grade(folder), seconds, outcome: session?.outcome ?? 'broke',
  agent: { ...parts.reduce((total, part) => add(total, part.usage), { read: 0, cached: 0, wrote: 0 }), steps: parts.reduce((total, part) => total + part.steps, 0), helpers: parts.length - 1 },
  compressly: {
    requests: looks.length, questions: [...new Set(looks.map((look) => look.question))], changedFiles: looks.map((look) => look.changedFiles),
    read: looks.reduce((total, { usage }) => total + usage.prompt_tokens, 0), cached: looks.reduce((total, { usage }) => total + (usage.prompt_tokens_details?.cached_tokens || 0), 0),
    wrote: looks.reduce((total, { usage }) => total + usage.completion_tokens, 0), dollars: looks.reduce((total, { usage }) => total + costOf(usage, SAVANT.price), 0),
  },
};
cpSync(join(folder, '.git'), join(out, 'git'), { recursive: true });
writeFileSync(join(out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
console.log(`${way} ${task}: ${result.solved ? 'solved' : 'not solved'}, ${result.pass} passed, ${result.fail} failed, types ${result.types ? 'ok' : 'wrong'}, documents ${result.docsChanged} of ${result.docsExpected}, ${seconds} s, agent read ${Math.round(result.agent.read / 1000)}K tokens in ${result.agent.steps} steps, Compressly ${result.compressly.requests} requests`);
