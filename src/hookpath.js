// Where Claude Code finds Node and Compressly when it runs one of our hooks.
//
// The path Node reports for itself often names its exact version, and an upgrade deletes that folder.
// Every message would then bring up a hook error. So when the plain `node` command leads to the same
// program, that path is used instead, because it still works after an upgrade.
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BIN = fileURLToPath(new URL('../bin/compressly.js', import.meta.url));

export function nodePath({ path = process.env.PATH, running = process.execPath } = {}) {
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  try {
    const real = realpathSync(running);
    for (const folder of String(path || '').split(delimiter)) {
      const found = join(folder, name);
      if (!isAbsolute(folder) || !existsSync(found) || realpathSync(found) !== real) continue;
      return found; // the first one is what typing `node` runs
    }
  } catch {
    // a folder we may not look in: the path Node gave still works today
  }
  return running;
}

export const INSTALL = 'npm install -g github:koryei/Compressly';

/** True for a copy that `npx` fetched for one try. It can be deleted at any time. */
export const isTemporary = (bin = BIN) => /[\\/]_npx[\\/]/.test(bin);

/** Claude Code would keep looking for a hook in a deleted copy, so hooks are only added from an installed one. */
export function mustBeInstalled(bin = BIN) {
  if (isTemporary(bin)) throw new Error(`This is a temporary copy, and Claude Code needs one that stays. Install it first:\n\n  ${INSTALL}\n\nThen run the same command again, starting with compressly.`);
}

/** True when a hook of ours points at a Node or a Compressly that is no longer there. */
export const isBroken = (hook) => ![hook.command, hook.args[0]].every((path) => typeof path === 'string' && existsSync(path));
