// Everything Compressly knows about a project: its files, its rules, its checks and its GitHub copy.
import { readFile, realpath, lstat, access } from 'node:fs/promises';
import { basename, extname, join, sep } from 'node:path';
import { git } from './shell.js';

const CODE = new Set('.js .jsx .ts .tsx .mjs .cjs .py .go .rs .java .kt .swift .c .h .cc .cpp .hpp .cs .rb .php .scala .dart .lua .sh .zig .ex .exs .vue .svelte .sql .css .scss .html'.split(' '));
const TEXT = new Set('.md .mdx .txt .rst .json .yaml .yml .toml .ini .cfg .xml .graphql .proto .env.example'.split(' '));
const NAMED = new Set(['Dockerfile', 'Makefile', 'Justfile', 'Procfile', '.editorconfig', '.cursorrules', '.gitignore']);
const SKIP = /(^|\/)(node_modules|vendor|third_party|dist|build|out|coverage|\.next|__snapshots__)\/|(\.min\.(js|css)|\.map|\.snap|\.lock)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|bun\.lock|go\.sum)$/;
// Files that usually hold passwords or keys. They are never read, so they are never sent. Source code such as secrets.go is still read.
const SECRET_FILE = /(^|\/)([^/]*\.env(\.(?!example$).*)?|id_(rsa|ed25519|ecdsa)|\.(netrc|npmrc|pypirc)|[^/]*(secret|credential|service[-_]?account)[^/]*\.(json|ya?ml|toml|ini|cfg|txt|xml)|.*\.(pem|key|p12|pfx|keystore|tfstate|tfvars))$/i;
const RULES = /(^|\/)(AGENTS\.md|CLAUDE\.md|GEMINI\.md|CONTRIBUTING\.md|\.cursorrules|\.editorconfig|\.github\/copilot-instructions\.md)$/i;
const TEST = /(^|\/)(tests?|__tests__|specs?|e2e|fixtures)\/|[._-](test|spec)s?\.[a-z]+$|(^|\/)tests?([-_.][^/]*)?\.[cm]?[jt]sx?$|(^|\/)(test_[^/]*|conftest)\.py$/i;
const MAX_FILE = 600_000;

export const isRules = (path) => RULES.test(path);
export const isTest = (path) => TEST.test(path);
export const isSecretFile = (path) => SECRET_FILE.test(path);
export const isCode = (path) => CODE.has(extname(path).toLowerCase());
export const countLines = (text) => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0);
export const estimateTokens = (characters) => Math.ceil(characters / 3.5);

const exists = (path) => access(path).then(() => true, () => false);
const readable = (path) => isCode(path) || TEXT.has(extname(path).toLowerCase()) || NAMED.has(basename(path));

/** One file as Compressly sees it, or null for a file that is never read. The same rules hold for now and for an older commit. */
export function describeFile(path, text) {
  if (isSecretFile(path) || SKIP.test(path) || !readable(path) || Buffer.byteLength(text) > MAX_FILE || text.includes('\0')) return null;
  return { path, text, lines: countLines(text), code: isCode(path), test: isTest(path), rules: isRules(path) };
}

/** Reads every tracked text file. Links, secrets, lock files and generated files are left out on purpose. */
export async function readProject(root) {
  const listed = (await git(root, ['ls-files', '-z'])).split('\0').filter(Boolean);
  const files = [];
  const skipped = { secret: 0, other: 0 };
  for (let start = 0; start < listed.length; start += 64) {
    const group = await Promise.all(listed.slice(start, start + 64).map(async (path) => {
      if (isSecretFile(path)) { skipped.secret++; return null; }
      if (SKIP.test(path) || !readable(path)) { skipped.other++; return null; }
      const info = await lstat(join(root, path)).catch(() => null);
      if (!info?.isFile() || info.size > MAX_FILE) { skipped.other++; return null; }
      const file = describeFile(path, await readFile(join(root, path), 'utf8'));
      if (!file) skipped.other++;
      return file;
    }));
    files.push(...group.filter(Boolean));
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, skipped };
}

/** Looks for the command that proves the project works. The person can always change it. */
export async function findCheck(root) {
  const read = (name) => readFile(join(root, name), 'utf8').catch(() => '');
  try {
    const scripts = JSON.parse(await read('package.json')).scripts || {};
    if (scripts.test && !/no test specified/.test(scripts.test)) {
      if (await exists(join(root, 'pnpm-lock.yaml'))) return 'pnpm test';
      if (await exists(join(root, 'bun.lock'))) return 'bun run test';
      if (await exists(join(root, 'yarn.lock'))) return 'yarn test';
      return 'npm test';
    }
  } catch { /* not a JavaScript project */ }
  if (await exists(join(root, 'go.mod'))) return 'go test ./...';
  if (await exists(join(root, 'Cargo.toml'))) return 'cargo test';
  const pytest = /pytest/.test((await read('pyproject.toml')) + (await read('requirements-dev.txt')) + (await read('tox.ini')) + (await read('setup.cfg')));
  if (pytest || (await exists(join(root, 'pytest.ini')))) {
    return (await exists(join(root, '.venv/bin/python'))) ? '.venv/bin/python -m pytest -q' : 'python3 -m pytest -q';
  }
  return /^test:/m.test(await read('Makefile')) ? 'make test' : '';
}

export function parseRemote(url) {
  const match = /(?:@|\/\/)(?:[^@/]*@)?([^/:]+)[/:](.+?)(?:\.git)?\/?$/.exec(url.trim());
  return match ? { host: match[1], name: match[2] } : null; // never keeps a password stored in the link
}

/** Asks the remote directly, so "in step with GitHub" is checked and not assumed. */
export async function checkRemote(root, branch, head) {
  const url = await git(root, ['remote', 'get-url', 'origin']).catch(() => '');
  const remote = url && parseRemote(url);
  if (!remote) return { state: 'none' };
  try {
    const answer = await git(root, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { timeout: 12_000 });
    const theirs = answer.split(/\s/)[0];
    if (!theirs) return { ...remote, state: 'unpushed' };
    return { ...remote, state: theirs === head ? 'same' : 'different' };
  } catch {
    return { ...remote, state: 'unreachable' };
  }
}

export async function openProject(path) {
  const folder = await realpath(path).catch(() => { throw new Error("That folder doesn't exist."); });
  const root = await git(folder, ['rev-parse', '--show-toplevel']).then((out) => out.trim(), () => '');
  if (!root) throw new Error("That folder isn't a git repository. Run git init in it and make one commit, then try again.");
  const head = await git(root, ['rev-parse', 'HEAD']).then((out) => out.trim(), () => '');
  if (!head) throw new Error('This repository has no commits yet. Make one commit, so Compressly always has something to go back to.');
  const branch = (await git(root, ['branch', '--show-current'])).trim();
  const changed = (await git(root, ['status', '--porcelain'])).split('\n').filter(Boolean).length;
  const [{ files, skipped }, remote, check] = await Promise.all([readProject(root), checkRemote(root, branch, head), findCheck(root)]);
  if (!files.some((file) => file.code)) throw new Error('No code files found in this repository.');
  return { root, name: basename(root), head, branch, changed, remote, check, files, skipped };
}

export function summarise(project) {
  const code = project.files.filter((file) => file.code);
  const characters = project.files.reduce((sum, file) => sum + file.text.length, 0);
  return {
    root: project.root, name: project.name, branch: project.branch, changed: project.changed, remote: project.remote,
    check: project.check, skipped: project.skipped,
    lines: code.reduce((sum, file) => sum + file.lines, 0),
    tokens: estimateTokens(characters),
    rules: project.files.filter((file) => file.rules).map((file) => file.path),
    files: project.files.map(({ path, lines, code: isCodeFile, test }) => ({ path, lines, code: isCodeFile, test })),
  };
}

export const inside = (root, path) => join(root, path).startsWith(root + sep) && !path.split(/[\\/]/).includes('..');
