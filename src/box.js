// The closed box a rerun works in: a throwaway copy of the project, and a relay that is the only way out.
import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { chmod, cp, mkdir, rm, stat } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { accessSync, constants, realpathSync } from 'node:fs';
import { git } from './shell.js';
import { locateIn } from './workshop.js';
import { prepare, runClaude } from './trial.js';
import { RERUN_LIMITS } from './guard.js';

const LARGEST_REQUEST = 40 * 1024 * 1024;
const REFUSALS = 3; // "too many requests" answers in one run before we take it as the plan's limit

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
 * left out on purpose: later commits would hold the answer.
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
  await prepare(dir);
  const plain = ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Rerun', '-c', 'user.email=rerun@localhost', '-c', 'commit.gpgsign=false'];
  await git(dir, ['init', '-q', '-b', 'work', '--template=']);
  await git(dir, ['add', '-A', '-f']);
  await git(dir, [...plain, 'commit', '-q', '--allow-empty', '-m', 'start']);
}

/** Puts the hidden checks into a copy, over anything the agent left in their place. */
export async function addChecks(dir, from, paths) {
  for (const path of paths) {
    await locateIn(dir, path).catch(() => rm(join(dir, path), { force: true })); // the agent may have left a link there
    const to = await locateIn(dir, path);
    await rm(to, { recursive: true, force: true });
    await mkdir(dirname(to), { recursive: true });
    await cp(join(from, path), to);
  }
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
  const server = createServer(async (req, res) => {
    try {
      const pieces = [];
      let size = 0;
      for await (const piece of req) if ((size += piece.length) <= LARGEST_REQUEST) pieces.push(piece);
      if (size > LARGEST_REQUEST) return refuse(res, 'That request is too large.');
      if (req.method !== 'POST' || !/^\/v1\/messages(\/count_tokens)?(\?|$)/.test(req.url)) return refuse(res, 'The relay only passes on messages.');
      const body = Buffer.concat(pieces);
      const { model, output_config: options } = JSON.parse(body);
      if (!/^claude-[\w.[\]-]+$/.test(model)) return refuse(res, 'The relay only passes on Claude models.');
      if (seen.limited) return refuse(res, "The plan's limit was reached.");
      if (seen.requests >= most) { seen.tooMany = true; return refuse(res, 'This run asked too many times.'); }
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
        }
        res.writeHead(answer.statusCode, answer.headers);
        answer.on('error', () => res.destroy());
        answer.pipe(res);
      });
      onward.on('error', () => { if (res.headersSent) res.destroy(); else { res.writeHead(502); res.end(); } });
      res.on('close', () => onward.destroy());
      onward.end(body);
    } catch {
      if (!res.headersSent) refuse(res, 'That request could not be read.');
    }
  });
  await rm(socket, { force: true });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  await chmod(socket, 0o600);
  return { seen, close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) };
}

export const isFolder = (path) => stat(path).then((info) => info.isDirectory(), () => false);
