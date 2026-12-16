// Plants wrong facts in a project's documents and counts which way of reading finds them. The rules are in README.md.
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { git } from '../src/shell.js';
import { readProject, estimateTokens } from '../src/repo.js';
import { pack, buildMessages } from '../src/prompts.js';
import { stream, jsonLines, costOf } from '../src/model.js';
import { pickProvider } from '../src/cli.js';
import { loadConfig } from '../src/config.js';
import { split, search } from './search.js';

const SMALL = 100_000; // tokens per request for the two ways that don't see everything
const DOCS_PER_REQUEST = 25_000;

const TASK = `The documents and the code of this project should agree. Find every place where a document states something that the code contradicts: a wrong default, limit, name, flag, file, accepted value, order or version.
Report a case only when you have seen both the document's line and the line of code that contradicts it.
Return one JSON object per line, nothing else, no code fences:
{"doc":"path of the document","says":"the exact line copied from the document","code":"path of the code file","quote":"one exact line copied from that code file","why":"one plain sentence"}
Be thorough. Check every value the documents state. If everything agrees, return nothing.`;

const { positionals: [way], values } = parseArgs({ allowPositionals: true, options: { in: { type: 'string' }, out: { type: 'string' }, key: { type: 'string', default: new URL('./vite.json', import.meta.url).pathname } } });
if (!['whole', 'search', 'parts'].includes(way) || !values.in || !values.out) throw new Error('Use: node bench/run.js whole|search|parts --in <folder> --out <file>');

const key = JSON.parse(await readFile(values.key, 'utf8'));
const head = (await git(values.in, ['rev-parse', 'HEAD'])).trim();
if (head !== key.commit) throw new Error(`The project is at ${head}. The test was written for ${key.commit}.`);
const provider = pickProvider(await loadConfig(), process.env);

// Plant the wrong facts in memory. The folder is never touched.
const { files } = await readProject(values.in);
for (const fact of key.facts) {
  const file = files.find((entry) => entry.path === fact.doc);
  if (file.text.split(fact.find).length !== 2) throw new Error(`Fact ${fact.id} doesn't fit its document.`);
  file.text = file.text.replace(fact.find, () => fact.replace);
}

const size = (file) => estimateTokens(file.text.length + file.path.length + 40);
/** Puts files into groups, in order, without going over the limit. */
function group(list, limit) {
  const groups = [[]];
  let used = 0;
  for (const file of list) {
    if (used + size(file) > limit && groups.at(-1).length) { groups.push([]); used = 0; }
    groups.at(-1).push(file); used += size(file);
  }
  return groups;
}

const docs = files.filter((file) => /^docs\/.*\.md$/.test(file.path) && !/^docs\/blog\//.test(file.path));
const code = files.filter((file) => file.code && !file.test);
const focus = (some) => `Check these documents, and only these, against the code:\n${some.map((file) => file.path).join('\n')}`;

/** Each request: the files it sees, and what it is told to check. */
function requests() {
  if (way === 'parts') return group(files.flatMap((file) => split(file, SMALL - 5000)), SMALL).map((some) => ({ files: some, focus: 'This is one part of the project. Check every document you can see against the code you can see.' }));
  const groups = group(docs, DOCS_PER_REQUEST);
  if (way === 'whole') return groups.map((some) => ({ files, focus: focus(some) }));
  return groups.map((some) => ({ files: [...some, ...search(some, code, SMALL - some.reduce((sum, file) => sum + size(file), 0))], focus: focus(some) }));
}

const usage = { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } };
const reports = [];
const failed = [];
let cached; // the whole project is packed once
async function ask(request, index) {
  const packed = way === 'whole' ? (cached ??= pack(files, provider.contextTokens)) : pack(request.files, provider.contextTokens);
  const [system, user] = buildMessages(packed, 'ask', '');
  const content = `${user.content.slice(0, user.content.lastIndexOf('\n\n=== TASK ==='))}\n\n=== TASK ===\n${TASK}\n\n${request.focus}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const found = [];
    const startedAt = Date.now();
    try {
      for await (const row of jsonLines(stream(provider, [system, { role: 'user', content }], {
        cacheKey: packed.cacheKey,
        onUsage: (sum) => {
          usage.prompt_tokens += sum.prompt_tokens || 0;
          usage.completion_tokens += sum.completion_tokens || 0;
          usage.prompt_tokens_details.cached_tokens += sum.prompt_tokens_details?.cached_tokens || 0;
        },
      }))) found.push(row);
      reports.push(...found.map((row) => ({ request: index, ...row })));
      console.error(`${way} ${index + 1}: ${found.length} reports, about ${Math.round(packed.tokens / 1000)}K tokens, ${Math.round((Date.now() - startedAt) / 1000)} s`);
      return;
    } catch (error) {
      console.error(`${way} ${index + 1}: attempt ${attempt} failed. ${error.message}`);
      if (attempt === 2) failed.push({ request: index, reason: error.message });
    }
  }
}

const list = requests();
const startedAt = Date.now();
const rest = list.entries();
const worker = async () => { for (const [index, request] of rest) await ask(request, index); };
const atOnce = way === 'whole' ? 2 : 5;
// The first whole read gets a head start, so the others can reuse it.
await Promise.all(Array.from({ length: atOnce }, async (_, i) => { if (way === 'whole' && i) await new Promise((done) => setTimeout(done, 50_000)); await worker(); }));

// A model often drops the marks around a word, so `true` and true count as the same.
const plain = (text) => String(text ?? '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
const scored = key.facts.map((fact) => {
  const hits = reports.filter((row) => row.doc === fact.doc && overlaps(row.says, fact));
  return { id: fact.id, found: hits.length > 0, proved: hits.some((row) => row.code === fact.code) };
});
/** The quote has to contain the words that were changed, not just another piece of the same long line. */
function overlaps(says, fact) {
  let start = 0;
  while (fact.find[start] === fact.replace[start]) start++;
  let end = 0;
  while (end < fact.replace.length - start && fact.find.at(-1 - end) === fact.replace.at(-1 - end)) end++;
  const around = fact.replace.slice(Math.max(0, start - 8), fact.replace.length - end + 8);
  return plain(says).includes(plain(around));
}

const result = {
  way, project: key.project, commit: key.commit, model: provider.model, requests: list.length, failed,
  planted: key.facts.length, found: scored.filter((fact) => fact.found).length, proved: scored.filter((fact) => fact.proved).length,
  otherReports: reports.filter((row) => !key.facts.some((fact) => row.doc === fact.doc && overlaps(row.says, fact))).length,
  seconds: Math.round((Date.now() - startedAt) / 1000), listPriceDollars: costOf(usage, provider.price), usage, facts: scored, reports,
};
await writeFile(values.out, `${JSON.stringify(result, null, 2)}\n`);
console.log(`${way}: found ${result.found} of ${result.planted}, proved ${result.proved}, ${result.otherReports} other reports, ${list.length} requests, ${failed.length} failed, ${result.seconds} s, $${result.listPriceDollars?.toFixed(2)}`);
