// The rules Savant can't talk its way around. They are enforced here in code, so even if a file in the
// project tricks the model, a bad change still can't get through.
import { isRules, isSecretFile, isTest, inside } from './repo.js';

const SECRETS = [
  ['AWS key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g],
  ['GitHub token', /\bgithub_pat_[A-Za-z0-9_]{50,}\b/g],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['PyPI token', /\bpypi-[A-Za-z0-9_-]{50,}/g],
  ['SendGrid key', /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g],
  ['Hugging Face token', /\bhf_[A-Za-z0-9]{34,}\b/g],
  ['Azure storage key', /\bAccountKey=[A-Za-z0-9+/]{86}==/g],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['Stripe key', /\b[rs]k_live_[A-Za-z0-9]{16,}/g],
  ['Google key', /\bAIza[A-Za-z0-9_-]{35}\b/g],
  ['AI provider key', /\bsk-[A-Za-z0-9_-]{24,}/g],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ['password in a link', /\b[a-z][a-z0-9+]*:\/\/[^\s:/@'"`$<{]+:[^\s@/'"`$<{]+@/g],
];

/** Replaces anything that looks like a real key with a label, before a file leaves this computer. */
export function redact(text) {
  const found = [];
  let clean = text;
  for (const [kind, pattern] of SECRETS) {
    for (const match of text.matchAll(pattern)) found.push({ kind, line: text.slice(0, match.index).split('\n').length });
    // Keeps the same number of lines, so line numbers still point to the right place.
    clean = clean.replace(pattern, (match) => `[REDACTED ${kind}]${'\n'.repeat(match.split('\n').length - 1)}`);
  }
  const named = /((?:secret|password|passwd|token|api[_-]?key|access[_-]?key)[\w-]*["']?\s*[:=]\s*["'])([A-Za-z0-9+/=_-]{20,})(?=["'])/gi;
  // The same thing without quotes, as written in settings and shell files. Needs more digits, so ordinary names aren't hidden.
  const bare = /((?:secret|password|passwd|token|api[_-]?key|access[_-]?key)[\w-]*(?:=|:[ \t]+))([A-Za-z0-9+/=_-]{20,})(?=\s|$)/gi;
  const random = (value) => /\d/.test(value) && /[a-z]/.test(value) && (/[A-Z]/.test(value) || /^[0-9a-f]{32,}$/.test(value));
  const digits = (value) => (value.match(/\d/g) || []).length;
  for (const [pattern, real] of [[named, random], [bare, (value) => random(value) && digits(value) > 2]]) {
    for (const match of clean.matchAll(pattern)) if (real(match[2])) found.push({ kind: 'secret value', line: clean.slice(0, match.index).split('\n').length });
    clean = clean.replace(pattern, (all, start, value) => (real(value) ? `${start}[REDACTED secret value]` : all));
  }
  return { clean, found };
}

// Things a cleanup has no reason to add: running programs, running text as code, deleting files, or reaching the network.
// A name can also be reached through a quote or a bracket, as in fs['rmSync'](...), so those are allowed before the opening bracket.
const RISKY = [
  ['runs another program', /child_process|worker_threads|\bsubprocess\b|os\.system|\bpopen\b|Runtime\.getRuntime|ProcessBuilder|exec\.Command|\b(?:spawn(?:Sync)?|fork|exec(?:Sync|File|FileSync)?)['"\]\s]*\(/],
  ['runs text as code', /\beval['"\]\s]*\(|\bFunction['"\]\s]*\(|\b__import__['"\]\s]*\(|import_module['"\]\s]*\(|pickle\.loads|vm\.runIn/],
  ['deletes files', /\b(?:rmSync|unlinkSync|rmdirSync|truncateSync|unlink|rmdir|rmtree|removeSync|RemoveAll|remove_dir_all|remove_file)['"\]\s]*\(|\bfs(?:Promises)?\.rm['"\]\s]*\(|\bos\.[Rr]emove['"\]\s]*\(/],
  ['reaches the network', /https?:\/\/|\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|urllib|\brequests\.|new\s+(?:net\.)?Socket|net\.(?:connect|createConnection|Dial)|http\.(?:Get|Post|request)/],
];
// Loading one of these is fine if the touched files already did, since sharing code may move the import.
const NETWORK_MODULES = /['"](?:node:)?(?:https?|http2|net|dgram|dns|tls)(?:\/[\w/]+)?['"]|\bimport\s+(?:socket|http\.client|requests|httpx|aiohttp)\b|\bfrom\s+(?:socket|http\.client|requests|httpx|aiohttp)\b/;
// Some languages keep tests inside ordinary source files, so count them as well as protecting test files.
const TEST_MARK = /#\[(?:\w+::)?test\b|#\[cfg\(test\)\]|\bdef test_|^\s*(?:it|test|describe)(?:\.\w+)?\s*\(/m;

// Build, automation and test settings. Changing one could switch off the check that judges every change.
export const PROTECTED = /(^|\/)\.(github|gitlab|circleci|husky|git)(\/|$)|(^|\/)(package\.json|Dockerfile|Makefile|Justfile|Rakefile|Gemfile|setup\.(py|cfg)|pyproject\.toml|pytest\.ini|tox\.ini|Cargo\.toml|build\.rs|go\.(mod|work)|pom\.xml|build\.gradle(\.kts)?|requirements[^/]*\.txt|[jt]sconfig[^/]*\.json|\.mocharc[^/]*|\.babelrc[^/]*|karma\.conf\.[cm]?[jt]s|[^/]+\.config\.([cm]?[jt]s|json)|(jest|vitest)[.-]setup\.[cm]?[jt]sx?)$/i;

export function checkPath(root, path) {
  if (typeof path !== 'string' || !path || !inside(root, path) || path.startsWith('/')) return 'It points outside the project.';
  if (isSecretFile(path)) return 'It touches a file that holds secrets.';
  if (isRules(path)) return "It edits the project's own rules.";
  if (PROTECTED.test(path)) return 'It edits build or automation settings.';
  if (isTest(path)) return 'It edits the tests that are meant to judge it.';
  return '';
}

/** Compares a file before and after, and names any new power the change would give it. */
export function checkAdded(before, after) {
  const count = (text, pattern) => (text.match(new RegExp(pattern, pattern.flags + 'g')) || []).length;
  const hit = RISKY.find(([, pattern]) => count(after, pattern) > count(before, pattern));
  if (hit) return `It adds code that ${hit[0]}.`;
  // Swapping one address for another keeps the count the same, so new addresses are compared by name.
  // A link can leave the scheme out, as in //example.com/a, so those names are compared too.
  const sites = (text) => new Set([
    ...[...text.matchAll(/https?:\/\/([^\s\/'"`)>]+)/gi)].map((match) => match[1].toLowerCase()),
    ...[...text.matchAll(/(?:^|[^:\w])\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)].map((match) => match[1].toLowerCase()),
  ]);
  const known = sites(before);
  if ([...sites(after)].some((site) => !known.has(site))) return 'It points the code at a new web address.';
  if (NETWORK_MODULES.test(after) && !NETWORK_MODULES.test(before)) return 'It adds code that reaches the network.';
  return count(after, TEST_MARK) < count(before, TEST_MARK) ? 'It removes tests that are meant to judge it.' : '';
}
