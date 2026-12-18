// Reads the saved runs and prints one table per way. It also recounts the changed documents from each run's saved
// git data, because the first version of the grader missed work the agent had committed.
// node bench/agent/summary.js <folder with the runs> --fastify <full clone of Fastify>
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { positionals: [folder = '.'], values } = parseArgs({ allowPositionals: true, options: { fastify: { type: 'string' } } });
const root = resolve(folder);

/**
 * The documents and the diff, counted against Fastify's own version of the project before the change. That works
 * however the agent used git: its saved index holds every file as it ended, committed or not.
 */
function recount(folder, result, expected) {
  const fastify = join(resolve(values.fastify), '.git');
  const env = { ...process.env, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(fastify, 'objects') };
  const before = (path) => execFileSync('git', [`--git-dir=${fastify}`, 'rev-parse', `${result.task}^:${path}`], { encoding: 'utf8' }).trim();
  const after = (path) => execFileSync('git', [`--git-dir=${join(folder, 'git')}`, 'ls-files', '-s', '--', path], { encoding: 'utf8', env }).split(/\s+/)[1];
  writeFileSync(join(folder, 'change.diff'), execFileSync('git', [`--git-dir=${join(folder, 'git')}`, 'diff', '--cached', `${result.task}^`], { encoding: 'utf8', env, maxBuffer: 1e9 }));
  return { ...result, docsChanged: expected.filter((path) => after(path) !== before(path)).length };
}

const runs = readdirSync(root).filter((name) => /^(with|without)-[0-9a-f]{8}-\d$/.test(name) && existsSync(join(root, name, 'result.json'))).sort().map((name) => {
  const folder = join(root, name);
  const result = JSON.parse(readFileSync(join(folder, 'result.json'), 'utf8'));
  const fixed = existsSync(join(folder, 'git')) ? recount(folder, result, JSON.parse(readFileSync(new URL('./docs.json', import.meta.url), 'utf8'))[result.task]) : result;
  writeFileSync(join(folder, 'result.json'), `${JSON.stringify(fixed, null, 2)}\n`);
  return { name, ...fixed };
});

const k = (n) => `${Math.round(n / 1000).toLocaleString('en-US')}K`;
for (const way of ['without', 'with']) {
  const mine = runs.filter((run) => run.way === way);
  console.log(`\n${way} Compressly: ${mine.filter((run) => run.solved).length} of ${mine.length} solved`);
  console.log('| Run | Solved | Documents | Time | Agent read | Steps | Compressly asks | Compressly $ |\n|---|---|---|---|---|---|---|---|');
  for (const run of mine) console.log(`| ${run.name} | ${run.solved ? 'yes' : 'no'} | ${run.docsChanged} of ${run.docsExpected} | ${Math.round(run.seconds / 60)} min | ${k(run.agent.read)} | ${run.agent.steps} | ${run.compressly.requests} | $${run.compressly.dollars.toFixed(2)} |`);
  const sum = (pick) => mine.reduce((total, run) => total + pick(run), 0);
  console.log(`Total: ${Math.round(sum((run) => run.seconds) / 60)} min, agent read ${k(sum((run) => run.agent.read))} (${k(sum((run) => run.agent.cached))} from memory) and wrote ${k(sum((run) => run.agent.wrote))}, Compressly read ${k(sum((run) => run.compressly.read))} and cost $${sum((run) => run.compressly.dollars).toFixed(2)}`);
}
