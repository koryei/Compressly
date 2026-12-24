// The compressor: a Claude Code hook that shortens very large tool results before they become part
// of a conversation, where they would be paid for again on every later request. The full text is
// saved next to the conversation first, and the short version says where, so nothing is lost.
// For a large picture it only says what the picture costs. Pictures are never changed.
//
// The hook runs inside another program, so its first rule is to never get in the way: anything
// unexpected means it prints nothing and Claude Code carries on with the result as it was.
import { lstat, mkdir, open, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { BIN, isBroken, mustBeInstalled, nodePath } from './hookpath.js';

const BIG_INPUT = 20 * 1024 * 1024; // more than this is not read at all
const SMALL = 12_000; // nothing shorter than this many characters is ever shortened
const BIG_PICTURE = 2_500; // tokens; below this a note about a picture isn't worth its own cost
const PICTURE_START = 256 * 1024; // a picture says its size at the start of its file
const SAFE_NAME = /^[\w-]{1,128}$/; // these become file names, so no dots and no slashes
const SHORTENS = /^(Bash|WebFetch|mcp__.+)$/;

// ---------------------------------------------------------------- the hook

/** `compressly hook compress`: reads what Claude Code sends after a tool ran and, only when it helps, answers. */
export async function runCompressHook({ input, output, env = process.env }) {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of input) {
      size += chunk.length;
      if (size <= BIG_INPUT) chunks.push(Buffer.from(chunk));
    }
    if (size > BIG_INPUT) return;
    const event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (event?.hook_event_name !== 'PostToolUse') return;
    let answer = null;
    if (event.tool_name === 'Read') answer = await aboutPicture(event);
    // Most results are small. Leaving here means the shortening rules are never even loaded for them.
    else if (size >= SMALL && SHORTENS.test(event.tool_name)) answer = await shortened(event);
    if (answer) output.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', ...answer } })}\n`);
  } catch {
    // Silence is the safe answer: Claude then sees the result exactly as the tool gave it.
  }
}

/** A shorter result, but only once the full text is safely on disk. */
async function shortened({ tool_name: tool, tool_input: toolInput, tool_response: response, session_id: session, tool_use_id: use, transcript_path: transcript }) {
  if (![session, use].every((name) => typeof name === 'string' && SAFE_NAME.test(name))) return null;
  if (typeof transcript !== 'string' || !isAbsolute(transcript) || !transcript.endsWith('.jsonl')) return null;
  // Reject "." and ".." segments and any symlink anywhere in the transcript path so we never follow links outside it.
  if (transcript.split(/[\\/]/).some((part) => part === '.' || part === '..')) return null;
  if (!(await lstat(transcript)).isFile() || !(await lstat(dirname(transcript))).isDirectory()) return null;
  if (await realpath(transcript) !== resolve(transcript)) return null;

  const { shorten, fullText, FULL_COPY } = await import('./shorten.js');
  const result = shorten({ tool, input: toolInput, response });
  // Claude Code ignores a replacement of another shape, and one without the path would lose the rest.
  if (!result || !sameShape(response, result.response) || !fullText({ tool, response: result.response }).includes(FULL_COPY)) return null;
  const full = fullText({ tool, response });
  if (typeof full !== 'string' || !full) return null;

  const path = await saveCopy(join(dirname(transcript), session), `compressly-${use}.txt`, full);
  return { updatedToolOutput: withPath(tool, result.response, FULL_COPY, path) };
}

/**
 * Saves the full text in the conversation's own `tool-results` folder, which Claude may read and
 * Claude Code tidies away with the conversation. Throws rather than write anywhere else, or over a file.
 */
async function saveCopy(conversation, name, text) {
  const folder = join(conversation, 'tool-results');
  // One level at a time: a link here could lead anywhere, so each must be a real folder before we go in.
  for (const part of [conversation, folder]) {
    await mkdir(part, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(part)).isDirectory()) throw new Error('not a folder');
  }
  const path = join(folder, name);
  const file = await open(path, 'wx', 0o600); // wx: never over something that is already there
  try {
    await file.writeFile(text);
  } catch (error) {
    await rm(path, { force: true }); // half a copy is worse than none
    throw error;
  } finally {
    await file.close();
  }
  return path;
}

/** True when the replacement has exactly the types and names that came in, all the way down. */
function sameShape(before, after) {
  if (typeof before !== typeof after || (before === null) !== (after === null)) return false;
  if (before === null || typeof before !== 'object') return true;
  if (Array.isArray(before) !== Array.isArray(after)) return false;
  const keys = Object.keys(before);
  return keys.length === Object.keys(after).length
    && keys.every((key) => Object.hasOwn(after, key) && sameShape(before[key], after[key]));
}

/** Replaces the placeholder only inside the text fields that `shorten()` writes into, leaving other fields untouched. */
function withPath(tool, value, placeholder, path) {
  const swap = (text) => (typeof text === 'string' ? text.split(placeholder).join(path) : text);
  if (tool === 'Bash') return { ...value, stdout: swap(value.stdout), stderr: swap(value.stderr) };
  if (tool === 'WebFetch') return typeof value === 'string' ? swap(value) : { ...value, result: swap(value.result) };
  if (typeof value === 'string') return swap(value);
  return value.map((block) => (block?.type === 'text' && typeof block.text === 'string' ? { ...block, text: swap(block.text) } : block));
}

/** A short note when a picture Claude just opened is large enough to matter. */
async function aboutPicture({ tool_input: toolInput, tool_response: response, model }) {
  // Anything else (such as "this file hasn't changed") puts no picture into the conversation.
  if (response?.type !== undefined && response.type !== 'image') return null;
  const { pictureSize, pictureTokens } = await import('./images.js');
  // Claude Code may resize a picture before sending it. What it sent is what counts, when it says.
  const shown = response?.file?.dimensions;
  let size = [shown?.displayWidth, shown?.displayHeight];
  if (!size.every((side) => Number.isInteger(side) && side > 0)) size = pictureSize(await startOf(toolInput?.file_path));
  if (!size) return null;
  // "claude-opus-4-7[1m]" names the same model as "claude-opus-4-7", with a longer memory.
  const tokens = pictureTokens(size, typeof model === 'string' ? model.replace(/\[.*$/, '') : model);
  if (!(tokens > BIG_PICTURE)) return null;
  return {
    additionalContext: `This picture is ${size[0]}x${size[1]}, about ${withCommas(tokens)} tokens that stay in the conversation; `
      + 'when fine detail isn\'t needed, a smaller screenshot (about 1,000 px on the long edge) is enough.',
  };
}

/** The first part of a file as base64, or null when it isn't an ordinary file. */
async function startOf(path) {
  // Checked before opening: opening a pipe would wait for someone to write to it.
  if (typeof path !== 'string' || !isAbsolute(path) || !(await stat(path)).isFile()) return null;
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(PICTURE_START);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.toString('base64', 0, bytesRead);
  } finally {
    await file.close();
  }
}

const withCommas = (number) => String(number).replace(/\B(?=(\d{3})+$)/g, ',');

// ---------------------------------------------------------------- turning it on and off

// Node and the script are passed as separate items, so no shell reads them and spaces in folder
// names need no quoting, on any system.
const ourHook = (only) => ({ type: 'command', ...only, command: nodePath(), args: [BIN, 'hook', 'compress'], timeout: 5 });

/** The hooks we want in PostToolUse. A plain "Read(*.png)" would miss pictures outside the project; "//" means anywhere. */
const wanted = () => [
  { matcher: 'Bash|WebFetch|mcp__.*', hooks: [ourHook()] },
  { matcher: 'Read', hooks: ['png', 'jpg', 'jpeg', 'webp', 'gif'].map((kind) => ourHook({ if: `Read(//**/*.${kind})` })) },
];

const isOurs = (hook) => Array.isArray(hook?.args) && hook.args.length === 3
  && basename(String(hook.args[0])) === 'compressly.js' && hook.args[1] === 'hook' && hook.args[2] === 'compress';

/** Every one of our hooks now in the settings, each with the matcher it sits under. */
function ourEntries(groups) {
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : [])
    .filter(isOurs).map((hook) => ({ matcher: group.matcher, hook })));
}

const installed = (settings) => wanted().every(({ matcher }) => ourEntries(settings.hooks?.PostToolUse).some((entry) => entry.matcher === matcher));

/** `compressly shrink --compress on|off|status`: adds or removes our hooks in Claude Code's settings. */
export async function setCompress(mode, { env = process.env } = {}) {
  if (!['on', 'off', 'status'].includes(mode)) throw new Error('Use on, off or status.');
  // Loaded here, not at the top: the hook itself runs after every tool and doesn't need it.
  const { changeSettings, hookList, readSettings, removeHooks } = await import('./settings.js');
  if (mode === 'status') {
    const { file, settings } = await readSettings(env);
    return { on: installed(settings), file, changed: false, broken: ourEntries(settings.hooks?.PostToolUse).some(({ hook }) => isBroken(hook)) };
  }
  if (mode === 'on') mustBeInstalled();
  const { isDeepStrictEqual } = await import('node:util');
  const change = (settings, note, file) => {
    if (mode === 'off') {
      removeHooks(settings, isOurs);
      delete note.on;
      return;
    }
    const groups = hookList(settings, 'PostToolUse', file);
    const entries = wanted().flatMap(({ matcher, hooks }) => hooks.map((hook) => ({ matcher, hook })));
    // Left as they are when already right, so "on" twice changes nothing. Otherwise (missing, or
    // Node or Compressly has moved) ours are taken out and added fresh.
    if (!isDeepStrictEqual(ourEntries(groups), entries)) {
      removeHooks(settings, isOurs);
      hookList(settings, 'PostToolUse', file).push(...wanted());
    }
    note.on = true;
  };
  const { file, changed, settings } = await changeSettings({ env, owner: 'compress', change });
  return { on: installed(settings), file, changed };
}
