#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);

// Claude Code runs these on every prompt (`hook`) and after many tool calls (`hook compress`), so they
// are handled before the rest of Compressly is loaded, and each loads only its own file.
// They must never get in the way: whatever goes wrong, they say nothing and exit 0.
if (args[0] === 'hook') {
  process.on('uncaughtException', () => process.exit(0));
  try {
    const run = args[1] === 'compress'
      ? (await import('../src/compress.js')).runCompressHook
      : (await import('../src/sentry.js')).runHook;
    await run({ input: process.stdin, output: process.stdout, env: process.env });
    await new Promise((resolve) => process.stdout.write('', resolve));
  } catch {
    // Dropped on purpose: an error here would interrupt the person's prompt.
  }
  process.exit(0);
}

const { startServer } = await import('../src/server.js');
const { runCli, isJob, HELP } = await import('../src/cli.js');
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (args.includes('--version')) { console.log(version); process.exit(); }
if (args[0] === 'mcp') {
  const { serveMcp } = await import('../src/mcp.js');
  await serveMcp({ version });
  process.exit();
}
if (isJob(args[0])) {
  // Closing the terminal also closes these, and an error from writing to them must not cut the clean-up short.
  for (const pipe of [process.stdout, process.stderr]) pipe.on('error', () => {});
  // Ctrl+C, or closing the terminal, stops the job, cleans up the separate copy and still reports what was finished.
  const code = await runCli(args, { onRun: (run) => { for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => run.stop()); } });
  await new Promise((resolve) => process.stdout.write('', resolve)); // let a long result finish printing
  process.exit(code);
}
if (args.includes('--help') || args.includes('-h')) { console.log(HELP); process.exit(); }
const portAt = args.indexOf('--port');
const port = portAt < 0 ? 0 : Number(args[portAt + 1]);
const folder = args.find((arg, i) => !arg.startsWith('--') && (portAt < 0 || i !== portAt + 1));

// A mistyped command would otherwise open the window, which looks like it worked.
if (folder && !existsSync(folder)) {
  console.error(`I don't know "${folder}", and there is no folder with that name.\nRun compressly --help to see what it can do.`);
  process.exit(2);
}

const app = await startServer({ port, version });
if (folder) await app.open(resolve(folder)).catch((error) => console.error(error.message));
console.log(`Compressly is open at ${app.url}\nPress Ctrl+C to close it.`);
if (!args.includes('--no-open')) openWindow(app.url);

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, async () => { if (closing) return; closing = true; await app.close(); process.exit(); });

/** Opens its own window when Chrome is installed, and a normal browser tab when it isn't. */
function openWindow(url) {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const [file, list] = process.platform === 'darwin'
    ? existsSync(chrome) ? [chrome, [`--app=${url}`, '--window-size=1360,880']] : ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(file, list, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}
