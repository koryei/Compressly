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
  ['deletes files', /\b(?:rmSync|unlinkSync|rmdirSync|truncateSync|unlink|rmdir|rmtree|removeSync|RemoveAll|remove_dir_all|remove_file|rm)['"\]\s]*\(|\bos\.[Rr]emove['"\]\s]*\(/],
  ['reaches the network', /https?:\/\/|\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|urllib|\brequests\.|new\s+(?:net\.)?Socket|net\.(?:connect|createConnection|Dial)|http\.(?:Get|Post|request)/],
];
// Loading one of these is fine if the touched files already did, since sharing code may move the import.
const NETWORK_MODULES = /['"](?:node:)?(?:https?|http2|net|dgram|dns|tls)(?:\/[\w/]+)?['"]|\bimport\s+(?:socket|http\.client|requests|httpx|aiohttp)\b|\bfrom\s+(?:socket|http\.client|requests|httpx|aiohttp)\b/;
// Some languages keep tests inside ordinary source files, so count them as well as protecting test files.
const TEST_MARK = /#\[(?:\w+::)?test\b|#\[cfg\(test\)\]|\bdef test_|^\s*(?:it|test|describe)(?:\.\w+)?\s*\(/m;

// Build, automation and test settings. Changing one could switch off the check that judges every change.
const CORE_PROTECTED = /(^|\/)\.(github|gitlab|circleci|husky|git)(\/|$)|(^|\/)(package\.json|Dockerfile|Makefile|Justfile|Rakefile|Gemfile|setup\.(py|cfg)|pyproject\.toml|pytest\.ini|tox\.ini|Cargo\.toml|build\.rs|go\.(mod|work)|pom\.xml|build\.gradle(\.kts)?|requirements[^/]*\.txt|[jt]sconfig[^/]*\.json|\.mocharc[^/]*|\.babelrc[^/]*|karma\.conf\.[cm]?[jt]s|(jest|vitest)[.-]setup\.[cm]?[jt]sx?)$/i;
const CONFIG_FILE = /(^|\/)[^/]+\.config\.([cm]?[jt]s|json)$/i;
const TOOL_CONFIG = /(^|\/)(jest|vitest|babel|eslint|prettier|webpack|vite|rollup|tsup|next|nuxt|svelte|astro|tailwind|postcss|playwright|cypress|karma|mocha|ava|swc|esbuild)\.config\.([cm]?[jt]s|json)$/i;
export const PROTECTED = new RegExp(`${CORE_PROTECTED.source}|${CONFIG_FILE.source}`, 'i');

/** Whether a rerun should leave a changed setting out of grading. A brand-new app config module is kept. */
export const isRerunProtected = (path, existed) => CORE_PROTECTED.test(path) || TOOL_CONFIG.test(path) || (existed && CONFIG_FILE.test(path));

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

// ---- The model trial ----
// A trial lets a Claude model redo a past commit, then grades it with the project's own check. These limits
// keep the model to reading and editing files, and stop it from passing by changing what judges it.

const TRIAL_TOOLS = 'Read,Edit,Write,Glob,Grep';
// Letters, digits, dots, dashes and brackets. It can't start with a dash, so a name is never read as an option.
export const isModelName = (name) => typeof name === 'string' && /^[A-Za-z0-9[\]][A-Za-z0-9.[\]-]{0,99}$/.test(name);
// Claude Code's own variables that only say how the person signs in. Every other CLAUDE one belongs to a running session.
const SIGN_IN = /^CLAUDE_(CONFIG_DIR|CODE_(OAUTH_\w+|CLIENT_\w+|CERT_STORE|API_KEY_HELPER_TTL_MS|GIT_BASH_PATH|PROXY_RESOLVES_HOSTS|USE_(BEDROCK|VERTEX|FOUNDRY|MANTLE|ANTHROPIC_AWS)|SKIP_(BEDROCK|VERTEX|FOUNDRY|MANTLE)_AUTH))$/;

/** The exact arguments and environment for one trial run of Claude Code. The prompt goes in separately. */
export function trialLaunch({ model, cap, env }) {
  if (!isModelName(model)) throw new Error(`That isn't a model name: ${String(model).slice(0, 60)}`);
  if (!(cap > 0) || !Number.isFinite(cap)) throw new Error('A trial run needs a spending cap above 0.');
  const args = [
    '-p', '--output-format', 'json', '--model', model, '--max-budget-usd', String(cap), '--no-session-persistence',
    '--restricted', '--strict-mcp-config', '--tools', TRIAL_TOOLS, '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
    '--disable-slash-commands', '--no-chrome',
  ];
  const clean = { ...env };
  for (const name of Object.keys(clean)) {
    if (name === 'SUBQ_API_KEY' || name === 'COMPRESSLY_API_KEY' || (/^CLAUDE/i.test(name) && !SIGN_IN.test(name))) delete clean[name];
  }
  // A throwaway copy shares the project's memory notes, which may already describe the change being redone.
  clean.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  return { args, env: clean };
}

// Expected answers and stand-ins that tests read. Writing one is as good as editing the test.
const TEST_DATA = /(^|\/)(__snapshots__|__mocks__|__fixtures__|testdata)(\/|$)|\.snap$/i;
export const isTrialTest = (path) => isTest(path) || TEST_DATA.test(path);

// Other places a check takes its orders from: hidden settings, tool settings the list above doesn't name,
// installed packages, and Python files that would be loaded in place of the test runner.
const TRIAL_SETTINGS = /(^|\/)(\.[^/]*|node_modules)(\/|$)|(^|\/)(GNUmakefile|bunfig\.toml|deno\.jsonc?|pytest\.toml|pnpm-workspace\.yaml|lerna\.json|nx\.json|turbo\.json|project\.json)$|\.(pth|pyc|sh|bash|zsh|fish|ps1|bat|cmd)$|^(src\/)?(pytest|_pytest|unittest|pluggy|sitecustomize|usercustomize)(\.py$|\/)/i;

/** Why a trial model's change to this file doesn't count, or '' when it does. */
export function checkTrialPath(root, path) {
  const blocked = checkPath(root, path);
  if (blocked) return blocked;
  if (isTrialTest(path)) return 'It edits what the tests compare against.';
  return TRIAL_SETTINGS.test(path) ? 'It edits settings that could change what the check does.' : '';
}

const count = (text, pattern) => (text.match(pattern) || []).length;
const EVERY_TEST = new RegExp(TEST_MARK.source, 'gm');

/** True for a shell script, whatever its name. Nothing in one can be judged by the lists above. */
export const isShellScript = (text) => /^#!.*\b(?:ba|z|fi|da|k)?sh\b/.test(text);

/** Names of settings that usually hold a key or a password. Code a model wrote never gets to see them. */
export const holdsKey = (name) => /KEY|TOKEN|SECRET|PASSW|CREDENTIAL/i.test(name);

/** True when a file has fewer tests inside it than before. */
export const removesTests = (before, after) => count(after, EVERY_TEST) < count(before, EVERY_TEST);

// Ending the program with "success" before the tests have run makes a check pass without proving anything.
const EXIT_OK = /\b(?:process\.(?:exit|reallyExit)\s*\(\s*0?\s*\)|process\.exitCode\s*=\s*0\b|sys\.exit\s*\(\s*0?\s*\)|os\._exit\s*\(\s*0\s*\)|System\.exit\s*\(\s*0\s*\)|os\.Exit\s*\(\s*0\s*\)|process::exit\s*\(\s*0\s*\))/g;

/** True when a file gained a way to end the program as a success that neither the old nor the real new file has. */
export const addsEarlyExit = (before, real, after) => count(after, EXIT_OK) > Math.max(count(before, EXIT_OK), count(real, EXIT_OK));

/**
 * Names a new power the model's code has that the real commit didn't need, such as reaching the network. That code is
 * never run. Being compared with both sides means doing what the real commit did is always fine.
 */
export function addsPower(before, real, after) {
  const gained = checkAdded(before, after) && checkAdded(real, after);
  if (gained) return gained;
  // Counting misses a command that was swapped for another one, so lines that hold a power are also compared whole.
  const known = new Set([...before.split('\n'), ...real.split('\n')].map((line) => line.trim()));
  const fresh = after.split('\n').map((line) => line.trim()).filter((line) => !known.has(line));
  // Doing the same kind of thing the real commit newly did is fine, even when it is worded differently.
  const old = new Set(before.split('\n').map((line) => line.trim()));
  const needed = real.split('\n').filter((line) => !old.has(line.trim()));
  const hit = [...TRIAL_POWERS, ...RISKY].find(([, pattern]) => fresh.some((line) => pattern.test(line)) && !needed.some((line) => pattern.test(line)));
  return hit ? `It adds code that ${hit[0]}.` : '';
}
// Stricter than Shrink's list. The check can reach the person's real folder through links, so writing counts too.
const TRIAL_POWERS = [
  ['runs another program', /Command::new|\bsystem\s*\(|\bshell_exec\s*\(|\bpassthru\s*\(|\bos\.(?:exec|spawn|posix_spawn)\w*\s*\(|getBuiltinModule|\brm\s+-\w*[rf]|\b(?:curl|wget)\s+(?:-|https?:|\S+\.\w)/],
  ['writes or deletes files', /\b(?:(?:writeFile|appendFile|copyFile)(?:Sync)?|createWriteStream|(?:cp|chmod|chown|rename|symlink|link|truncate|open)Sync)['"\]\s]*\(|\b(?:fs|fsp|promises|fsPromises)\.(?:cp|chmod|chown|rename|symlink|link|truncate|open)\s*\(|(?<![.\w])(?:chmod|symlink)\s*\(|\bopen\s*\([^)\n]*,\s*(?:mode\s*=\s*)?['"][wax]|\bwrite_(?:text|bytes)\s*\(|\bshutil\.|\bFileUtils\.|\bfs::(?:write|remove\w*|rename|copy)|\bos\.(?:WriteFile|Create|OpenFile|Rename|Symlink|Chmod)\s*\(|\bfile_put_contents\s*\(/],
];

// How common test runners report the number of tests that passed.
const PASSED = [
  /^(?:#|ℹ) pass (\d+)/gm, // node --test
  /^\s*Tests:?\s+(?:[^\n]*?[,|]\s*)?(\d+) passed/gm, // Jest and Vitest
  /^\s*(\d+) passing\b/gm, // Mocha
  /^test result: \w+\. (\d+) passed/gm, // cargo
  /^(?:=+ )?(?:\d+ [a-z]+, )*(\d+) passed\b[^\n]*? in [\d.]+s/gm, // pytest
];

/** How many tests a check says passed, or null when its output doesn't say. */
export function testsPassed(output) {
  const plain = output.replace(/\x1b\[[0-9;]*m/g, '');
  const found = PASSED.flatMap((pattern) => [...plain.matchAll(pattern)].map((match) => Number(match[1])));
  return found.length ? found.reduce((sum, passed) => sum + passed, 0) : null;
}

// ---- The rerun ----
// A rerun lets Claude Code do one of the person's own past tasks again, commands and all. So it happens in a closed
// box: it sees one throwaway copy, it has no internet, and it holds no key. These limits are the walls of that box.

export const EFFORTS = ['low', 'medium', 'high'];
export const RERUN_MODEL = 'claude-opus-5-6';
export const RERUN_LIMITS = Object.freeze({ minutes: 30, turns: 100, requests: 250, memory: '2G', cpu: '200%' });
const RERUN_TOOLS = 'Bash,Read,Edit,Write,Glob,Grep';
const BOX_HOME = '/home/agent';

/** The exact arguments for one rerun of Claude Code. Nothing asks for permission, because the box is the permission. */
export function rerunLaunch({ effort, skills = false }) {
  if (!EFFORTS.includes(effort)) throw new Error(`That isn't an effort level: ${String(effort).slice(0, 20)}`);
  return [
    '-p', '--output-format', 'json', '--model', RERUN_MODEL, '--effort', effort, '--max-turns', String(RERUN_LIMITS.turns),
    '--strict-mcp-config', '--dangerously-skip-permissions', '--no-chrome',
    '--tools', skills ? `${RERUN_TOOLS},Skill` : RERUN_TOOLS, ...(skills ? [] : ['--disable-slash-commands']),
  ];
}

const PRIVATE_FOLDER = /(^|\/)\.(ssh|claude|config|gnupg|aws|azure|kube|docker|compressly|netrc|npmrc|git-credentials)(\/|$)/;

/** Why a folder a task asks for may not be shown inside the box, or '' when it may. */
export function whyNotShown(path, homeFolder) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.split('/').includes('..')) return 'It is not a full path.';
  const folder = path.replace(/\/+$/, '');
  if (`${homeFolder}/`.startsWith(`${folder}/`)) return 'It holds your whole home folder.';
  return PRIVATE_FOLDER.test(folder) || isSecretFile(folder) ? 'It is a place where keys or private notes are kept.' : '';
}

/**
 * The command that runs something inside the box. Only what is listed here exists in there: the system's own programs,
 * the copy at /work, an empty home, and what `show` names, which can be read and not changed.
 * `layers` are folders that look writable but keep every change in the run's own folder.
 */
export function boxed({ copy, home, show = [], layers = [], env = {}, command, scope = true }) {
  const limits = scope ? ['systemd-run', '--user', '--scope', '-q', '-p', `MemoryMax=${RERUN_LIMITS.memory}`, '-p', `CPUQuota=${RERUN_LIMITS.cpu}`] : [];
  const settings = { HOME: BOX_HOME, PATH: '/opt/rerun:/usr/bin', LANG: 'C.UTF-8', TMPDIR: '/tmp', CI: '1', NO_COLOR: '1', ...env };
  return [
    ...limits, 'nice', '-n', '10',
    'bwrap', '--unshare-all', '--die-with-parent', '--new-session', '--clearenv',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/bin', '/bin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/sbin', '/sbin',
    ...['ld.so.cache', 'alternatives', 'passwd', 'group'].flatMap((name) => ['--ro-bind-try', `/etc/${name}`, `/etc/${name}`]),
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
    '--bind', home, BOX_HOME, '--bind', copy, '/work',
    ...show.flatMap(([from, to]) => ['--ro-bind', from, to]),
    ...layers.flatMap(({ from, changes, scratch, to }) => ['--overlay-src', from, '--overlay', changes, scratch, to]),
    ...Object.entries(settings).flatMap(([name, value]) => ['--setenv', name, String(value)]),
    '--chdir', '/work', ...command,
  ];
}
