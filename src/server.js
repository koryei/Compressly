// A tiny web server that only this computer can reach. It serves the screen and does what the buttons ask.
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { home, loadConfig, saveConfig, makeProvider, publicConfig } from './config.js';
import { openProject, summarise } from './repo.js';
import { git, runCheck } from './shell.js';
import { testProvider } from './model.js';
import { redact } from './guard.js';
import { Run, JOBS } from './jobs.js';
import { makeBill, hotFilesForProject, checkDays } from './bill.js';
import { makeSimulation } from './simulate.js';
import { flip } from './switch.js';

const WEB = fileURLToPath(new URL('../web/', import.meta.url));
// The published version. Compressly installs from GitHub, so that is where it looks for a newer one.
const NEWEST = 'https://raw.githubusercontent.com/koryei/Compressly/main/package.json';
const SAMPLE = 'https://github.com/fastify/fastify';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const PAGES = new Set(['app.js', 'brief.js', 'bill.js', 'style.css', 'pixels.js', 'mark.svg', 'fonts/newsreader.woff2', 'fonts/hanken-grotesk.woff2', 'fonts/jetbrains-mono.woff2']);

const run = (file, args) => new Promise((resolve, reject) => execFile(file, args, { timeout: 5 * 60_000 }, (error, out, err) => (error ? reject(Object.assign(error, { err })) : resolve(out.trim()))));

/**
 * An action that reads the logs for a number of days. A second click while they are being read waits for the
 * same answer instead of reading them all again.
 */
function overDays(read) {
  const running = new Map(); // by number of days
  return ({ days = 30 }) => {
    checkDays(days);
    if (!running.has(days)) running.set(days, read({ days }).finally(() => running.delete(days)));
    return running.get(days);
  };
}

/** Opens the computer's own folder window. */
async function pickFolder() {
  try {
    if (process.platform === 'darwin') return await run('osascript', ['-e', 'tell application "System Events" to activate', '-e', 'tell application "System Events" to POSIX path of (choose folder with prompt "Choose your project folder")']);
    if (process.platform === 'win32') return await run('powershell', ['-NoProfile', '-STA', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; if ($d.ShowDialog() -eq "OK") { $d.SelectedPath }']);
    return await run('zenity', ['--file-selection', '--directory', '--title=Choose your project folder']);
  } catch (error) {
    if (/-128|cancel/i.test(error.err || '') || (process.platform === 'linux' && error.code === 1)) return '';
    throw new Error("The folder window couldn't open. Type the folder's path instead.");
  }
}

export async function startServer({ port = 0, version, readBill = makeBill, readSimulation = makeSimulation, flipSwitch = flip }) {
  const token = randomBytes(24).toString('hex');
  const app = { config: await loadConfig(), project: null, status: { state: 'unknown' }, run: null, starting: false, checking: null, update: { state: 'checking', version } };
  const listeners = new Set();
  let timer = null;
  let switched = Promise.resolve();

  const view = () => ({ ...publicConfig(app.config), project: app.project && summarise(app.project), command: command(), status: app.status, run: app.run?.view() || null, update: app.update });
  const command = () => (app.project ? app.config.commands[app.project.root] ?? app.project.check : '');
  // Screens get a fresh picture at most 12 times a second, however fast the model writes.
  const changed = () => { timer ||= setTimeout(() => { timer = null; const data = `data: ${JSON.stringify(view())}\n\n`; for (const res of listeners) res.write(data); }, 80); };
  const busy = () => app.starting || app.run && ['packing', 'checking', 'reading', 'working'].includes(app.run.state.phase);
  const needIdle = () => { if (busy()) throw new Error('Stop the current run first.'); };
  const needProject = () => { if (!app.project) throw new Error('Choose a project folder first.'); };
  const needRun = () => { if (!app.run) throw new Error('Nothing has run yet.'); return app.run; };

  /** Ends a check that is still running in the project folder, so it can't outlive what it was checking. */
  const endCheck = () => { if (app.checking) { app.checking.abort(); app.checking = null; app.status = { state: 'unknown' }; } };
  /** Holds the door while something slow happens, so a second click can't slip in halfway. */
  async function alone(work) {
    needIdle();
    app.starting = true;
    try { return await work(); } finally { app.starting = false; }
  }

  const open = (path) => alone(async () => {
    const project = await openProject(String(path || '').trim());
    endCheck();
    await app.run?.close();
    Object.assign(app, { project, run: null, status: { state: 'unknown' } });
    app.config.lastProject = project.root;
    await saveConfig(app.config);
  });

  async function checkUpdate() {
    try {
      const response = await fetch(NEWEST, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('no answer');
      const latest = (await response.json()).version;
      const behind = latest.localeCompare(version, 'en', { numeric: true }) > 0;
      app.update = { state: behind ? 'update' : 'latest', version, latest };
    } catch { app.update = { state: 'offline', version }; }
    changed();
  }

  const actions = {
    async name({ name }) {
      const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!clean) throw new Error('Type a name, or a nickname.');
      app.config.name = clean;
      await saveConfig(app.config);
    },
    async connect(input) {
      needIdle();
      const provider = makeProvider(input);
      await testProvider(provider);
      app.config.provider = provider;
      await saveConfig(app.config);
    },
    async pick() { needIdle(); const path = await pickFolder(); if (path) await open(path); },
    async open({ path }) { await open(path); },
    /** A real project to try Compressly on: big enough that reading it all at once means something. */
    async sample() {
      needIdle();
      const folder = join(home(), 'samples', 'fastify');
      if (!existsSync(join(folder, '.git'))) {
        await rm(folder, { recursive: true, force: true }); // left over from a download that was cut off
        await git(homedir(), ['clone', '-q', '--depth', '1', SAMPLE, folder], { timeout: 3 * 60_000 }).catch(() => { throw new Error("I couldn't download the sample. Check your internet connection, or choose a folder."); });
      }
      await open(folder);
    },
    async command({ command: next }) {
      needProject(); needIdle();
      endCheck();
      app.config.commands[app.project.root] = String(next || '').trim().slice(0, 500);
      app.status = { state: 'unknown' };
      await saveConfig(app.config);
    },
    async check() {
      needProject();
      if (!command()) throw new Error('Add a command that proves your project works, such as npm test.');
      if (app.status.state === 'checking') return;
      const mine = new AbortController();
      app.checking = mine;
      app.status = { state: 'checking' };
      runCheck(app.project.root, command(), { signal: mine.signal }).then((result) => {
        if (app.checking !== mine) return;
        app.checking = null;
        app.status = { state: result.ok ? 'working' : 'broken', shaky: Boolean(result.shaky), output: result.ok ? '' : redact(result.output).clean.slice(-4000) };
        changed();
      }, (error) => {
        // A command that can't even start is a broken check, not a reason for the whole app to stop.
        if (app.checking !== mine) return;
        app.checking = null;
        app.status = { state: 'broken', output: redact(error.message).clean.slice(-4000) };
        changed();
      });
    },
    async run({ job, wish, deep, follow }) {
      needProject(); needIdle();
      if (!app.config.provider) throw new Error('Connect a model first.');
      if (!JOBS.includes(job)) throw new Error('Choose one of the three jobs.');
      if (job === 'ask' && !String(wish || '').trim()) throw new Error('Type a question first.');
      const last = app.run?.state;
      const earlier = follow && last?.job === 'ask' && last.phase === 'done' ? [...last.earlier, { question: last.wish, answer: last.answer.replace(/ ?\[\[\d+\]\]/g, '') }] : [];
      await alone(async () => {
        await app.run?.close();
        app.run = null;
        app.project = await openProject(app.project.root); // read the files as they are now
        const hot = job === 'shrink' ? await hotFilesForProject(app.project.root) : [];
        app.run = new Run({ project: app.project, provider: app.config.provider, job, wish, check: command(), deep: Boolean(deep), earlier, hot, onChange: changed });
      });
      app.run.start();
    },
    async stop() { needRun().stop(); },
    // The AI bill and its "What if?" need no project and no model: they only read Claude Code's logs on this computer.
    bill: overDays(readBill),
    simulate: overDays(readSimulation),
    // One at a time: a second click waits for the first instead of changing the settings halfway through it.
    switch({ mode }) {
      const next = switched.then(() => flipSwitch(mode));
      switched = next.catch(() => {});
      return next;
    },
    async undo({ id }) { await needRun().undo(id); },
    async fix({ id }) { await needRun().fix(id); },
    async finish() { endCheck(); await needRun().finish(); app.project = { ...app.project, branch: app.run.state.branch }; },
    async leave() { needIdle(); const branch = await app.run?.close(); app.run = null; return { branch }; },
    async diff({ id }) { return { diff: await needRun().diff(id) }; },
    async file({ path }) {
      needProject();
      const file = app.project.files.find((item) => item.path === path);
      if (!file) throw new Error("That file isn't part of the project.");
      return { text: redact(file.text).clean };
    },
  };

  const allowed = (req, allowQuery) => {
    const raw = req.headers['x-compressly'] || (allowQuery ? new URL(req.url, 'http://x').searchParams.get('key') : '') || '';
    const given = Buffer.from(String(raw));
    return given.length === token.length && timingSafeEqual(given, Buffer.from(token));
  };

  const server = createServer(async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cache-control', 'no-store');
    try {
      // Refuses other websites that try to reach this server through the browser.
      const local = `127.0.0.1:${server.address().port}`;
      if (req.headers.host !== local || (req.headers.origin && req.headers.origin !== `http://${local}`)) return reply(403, { error: 'Not allowed.' });
      const { pathname } = new URL(req.url, `http://${local}`);
      if (req.method === 'GET' && pathname === '/') {
        const page = (await readFile(join(WEB, 'index.html'), 'utf8')).replace('__KEY__', token);
        res.writeHead(200, { 'content-type': TYPES['.html'], 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
        return res.end(page);
      }
      if (req.method === 'GET' && PAGES.has(pathname.slice(1))) {
        res.writeHead(200, { 'content-type': TYPES[extname(pathname)] });
        return res.end(await readFile(join(WEB, pathname)));
      }
      if (!pathname.startsWith('/api/')) return reply(404, { error: 'Not found.' });
      const isEvents = req.method === 'GET' && pathname === '/api/events';
      if (!allowed(req, isEvents)) return reply(403, { error: 'Reload the page.' });
      if (isEvents) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify(view())}\n\n`);
        listeners.add(res);
        return req.on('close', () => listeners.delete(res));
      }
      const name = pathname.slice(5);
      if (req.method !== 'POST' || !Object.hasOwn(actions, name)) return reply(404, { error: 'Not found.' });
      const chunks = [];
      let bytes = 0;
      let tooLong = false;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 100_000) {
          tooLong = true;
          chunks.length = 0;
          if (bytes > 10_000_000) { req.destroy(); return reply(413, { error: 'That is too long.' }); }
        } else {
          chunks.push(Buffer.from(chunk));
        }
      }
      if (tooLong) return reply(413, { error: 'That is too long.' });
      const body = Buffer.concat(chunks).toString('utf8');
      const result = await actions[name](body ? JSON.parse(body) : {});
      changed();
      reply(200, result || {});
    } catch (error) {
      changed();
      reply(400, { error: error.message });
    }
  });

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  if (app.config.lastProject) await open(app.config.lastProject).catch(() => { app.config.lastProject = ''; });
  checkUpdate();
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    open,
    async close() { endCheck(); for (const res of listeners) res.end(); await app.run?.close(); server.close(); },
  };
}
