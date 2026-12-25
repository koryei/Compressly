// The closed box a rerun works in: a throwaway copy of the project, and a relay that is the only way out.
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { chmod, lstat, mkdir, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { accessSync, constants, realpathSync } from 'node:fs';
import { git } from './shell.js';
import { INSTALLED, locateIn } from './workshop.js';
import { changesSince, prepare, runClaude } from './trial.js';
import { RERUN_LIMITS } from './guard.js';

const LIMIT_REACHED = "The plan's limit was reached.";
const LARGEST_REQUEST = 40 * 1024 * 1024;
const MOST_AT_ONCE = 8; // requests in one run
const REFUSALS = 3; // "too many requests" answers in a row before we take it as the plan's limit

/** Where a program is, following links, or '' when it isn't installed. */
export function findProgram(name, path = process.env.PATH) {
  for (const folder of String(path || '').split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(folder, name), constants.X_OK);
      return realpathSync(join(folder, name));
    } catch { /* not here */ }
  }
  return '';
}

/**
 * The project as it was at one commit, with no history, no remotes and no files that hold secrets. The history is
 * left out on purpose: later commits would hold the answer. Returns what is in it, so that changes can be found.
 */
export async function makeCopy(root, commit, dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const packed = `${dir}.tar`;
  try {
    // Files are dated now. With the commit's own date, a build tool would take older build output for up to date.
    await git(root, ['archive', '--format=tar', `--mtime=${new Date().toISOString()}`, '-o', packed, commit]);
    const out = await runClaude(['-xf', packed, '-C', dir], { cwd: dir, env: process.env, input: '', command: 'tar' });
    if (out.code !== 0) throw new Error('The project could not be copied.');
  } finally {
    await rm(packed, { force: true });
  }
  const files = await prepare(dir);
  const plain = ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Rerun', '-c', 'user.email=rerun@localhost', '-c', 'commit.gpgsign=false'];
  await git(dir, ['init', '-q', '-b', 'work', '--template=']);
  await git(dir, ['add', '-A', '-f']);
  await git(dir, [...plain, 'commit', '-q', '--allow-empty', '-m', 'start']);
  return files;
}

/**
 * Writes files into a fresh copy that no agent has worked in, so there are no links in it that lead outside.
 * A file without content is taken away.
 */
export async function putFiles(dir, files) {
  const root = resolve(dir);
  // Deletions run first and prune empty folders, so replacing a file with a folder (or the reverse) works.
  for (const { path, content } of files) {
    if (content !== null) continue;
    const to = await locateIn(dir, path);
    await rm(to, { force: true });
    for (let parent = dirname(to); parent !== root && parent.startsWith(root + sep); parent = dirname(parent)) {
      try { await rmdir(parent); } catch { break; }
    }
  }
  for (const { path, content, mode } of files) {
    if (content === null) continue;
    const to = await locateIn(dir, path);
    await mkdir(dirname(to), { recursive: true });
    await writeFile(to, content);
    if (mode !== undefined) await chmod(to, mode & 0o777);
  }
}

/** The files an agent changed in its copy. Links are left behind, and so is anything that isn't an ordinary file. */
export async function filesChanged(dir, before) {
  await runClaude(['-R', 'u+rwX', dir], { cwd: dir, env: process.env, input: '', command: 'chmod' }); // it may have locked a folder
  const changes = await changesSince(dir, before, { skip: INSTALLED });
  return Promise.all(changes.map(async (change) => (change.content === null ? change : { ...change, mode: (await lstat(join(dir, change.path))).mode })));
}

/**
 * Passes Claude Code's requests on to the address the person already uses, and adds their sign-in out here, so the
 * box never holds it. It only lets through questions to a Claude model, and stops a run that asks too many.
 */
export async function openRelay({ socket, base, token, most = RERUN_LIMITS.requests }) {
  const seen = { requests: 0, models: new Set(), efforts: new Set(), refusals: 0, limited: false, tooMany: false };
  const target = new URL(base);
  const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
  const refuse = (res, message) => {
    res.writeHead(400, { 'content-type': 'application/json' }); // not a kind of error Claude Code tries again
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }));
  };
  let open = 0;
  const server = createServer(async (req, res) => {
    open++;
    res.once('close', () => { open--; });
    try {
      // Everything that can be refused without reading it is refused first, because reading happens outside the box.
      const refuseUnread = (message) => { res.setHeader('connection', 'close'); refuse(res, message); res.once('finish', () => req.destroy()); };
      if (req.method !== 'POST' || !/^\/v1\/messages(\/count_tokens)?(\?|$)/.test(req.url)) return refuseUnread('The relay only passes on messages.');
      if (open > MOST_AT_ONCE) return refuseUnread('Too many requests at once.');
      const pieces = [];
      let size = 0;
      for await (const piece of req) {
        size += piece.length;
        if (size > LARGEST_REQUEST) return refuseUnread('That request is too large.');
        pieces.push(piece);
      }
      const body = Buffer.concat(pieces);
      const { model, output_config: options } = JSON.parse(body);
      if (typeof model !== 'string' || !/^claude-[\w.[\]-]+$/.test(model)) return refuse(res, 'The relay only passes on Claude models.');
      if (seen.limited) return refuse(res, LIMIT_REACHED);
      if (seen.requests >= most) { seen.tooMany = true; return refuse(res, 'This run asked too many times.'); }
      if (res.destroyed) return; // nobody is waiting for the answer any more
      seen.requests++;
      seen.models.add(model);
      if (typeof options?.effort === 'string') seen.efforts.add(options.effort.slice(0, 10));
      const { host, authorization, 'x-api-key': key, connection, 'transfer-encoding': coding, ...headers } = req.headers;
      const onward = send({
        protocol: target.protocol, hostname: target.hostname, port: target.port, method: 'POST', path: target.pathname.replace(/\/$/, '') + req.url,
        headers: { ...headers, 'content-length': body.length, authorization: `Bearer ${token}` },
      }, (answer) => {
        if (answer.statusCode === 429) {
          seen.refusals++;
          if (answer.headers['anthropic-ratelimit-unified-status'] === 'rejected' || seen.refusals >= REFUSALS) seen.limited = true;
        } else if (answer.statusCode < 400) seen.refusals = 0; // it was only a busy moment
        // Claude Code would wait and ask again after a 429, so at the limit it is told no in a way that ends the run.
        if (seen.limited) { answer.destroy(); return refuse(res, LIMIT_REACHED); }
        res.writeHead(answer.statusCode, answer.headers);
        answer.on('error', () => res.destroy());
        answer.pipe(res);
      });
      onward.on('error', () => { if (res.destroyed || res.writableEnded) return; if (res.headersSent) res.destroy(); else { res.writeHead(502); res.end(); } });
      res.on('close', () => { if (!res.writableFinished) onward.destroy(); });
      onward.end(body);
    } catch {
      if (!res.headersSent && !res.destroyed) refuse(res, 'That request could not be read.');
    }
  });
  await rm(socket, { force: true });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  await chmod(socket, 0o600);
  return { seen, close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) };
}

export const isFolder = (path) => stat(path).then((info) => info.isDirectory(), () => false);
