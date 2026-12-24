// Where Compressly remembers your name, your model and your last project.
// It lives in your home folder, readable only by you, and never inside a project.
import { mkdir, readFile, writeFile, rename, chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Precedence: explicit env.COMPRESSLY_HOME, explicit env.HOME/.compressly, process.env.COMPRESSLY_HOME (for partial env overrides), then homedir()/.compressly.
export const home = (env = process.env) => env.COMPRESSLY_HOME
  || (env.HOME ? join(env.HOME, '.compressly') : process.env.COMPRESSLY_HOME)
  || join(homedir(), '.compressly');
const file = () => join(home(), 'config.json');

export const SAVANT = {
  id: 'savant',
  label: 'SubQ Savant',
  baseUrl: 'https://api.subq.ai/v1',
  model: 'subq-savant-1.4',
  contextTokens: 3_850_000, // Savant accepts about 4M; the rest is left free for its answer.
  price: { input: 0.1, cached: 0.01, output: 0.5 }, // list price, dollars per million tokens
};

const empty = { name: '', provider: null, lastProject: '', commands: {} };

export async function loadConfig() {
  try {
    return { ...empty, ...JSON.parse(await readFile(file(), 'utf8')) };
  } catch (error) {
    if (error.code === 'ENOENT') return { ...empty };
    throw new Error(`Your settings file can't be read: ${file()}`);
  }
}

let saving = Promise.resolve();

/** Saves one at a time, in order, so two quick changes can't overwrite each other. */
export function saveConfig(config) {
  const text = JSON.stringify(config, null, 2);
  const next = saving.then(async () => {
    await mkdir(home(), { recursive: true, mode: 0o700 });
    const draft = `${file()}.${process.pid}.new`;
    await writeFile(draft, text, { mode: 0o600 });
    await chmod(draft, 0o600);
    await rename(draft, file());
  });
  saving = next.catch(() => {});
  return next;
}

/** Checks what the person typed and returns a complete provider, or throws a readable reason. */
export function makeProvider({ kind, key, baseUrl, model, contextTokens }) {
  const cleanKey = String(key || '').trim();
  if (kind !== 'custom') {
    if (!cleanKey) throw new Error('Paste your SubQ key to connect Savant.');
    return { ...SAVANT, key: cleanKey };
  }
  let url;
  try {
    url = new URL(String(baseUrl || '').trim());
  } catch {
    throw new Error('That address is not a valid link. It usually ends in /v1.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !local) throw new Error('Use an https address, so your code and key are encrypted.');
  if (!String(model || '').trim()) throw new Error('Type the model name your provider uses.');
  const limit = Number(contextTokens) || 200_000;
  if (limit < 8_000 || limit > 20_000_000) throw new Error('The context size should be between 8,000 and 20,000,000 tokens.');
  return { id: 'custom', label: model.trim(), baseUrl: url.href.replace(/\/+$/, ''), model: model.trim(), contextTokens: limit, key: cleanKey, price: null };
}

/** The same settings with the key removed, safe to show on screen. */
export function publicConfig({ name, provider, lastProject }) {
  const shown = provider && { id: provider.id, label: provider.label, model: provider.model, contextTokens: provider.contextTokens, baseUrl: provider.baseUrl };
  return { name, lastProject, provider: shown };
}
