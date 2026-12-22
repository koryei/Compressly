// Small helpers for running git and the project's own checks.
import { execFile, spawn } from 'node:child_process';

export function git(cwd, args, { timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
    execFile('git', args, { cwd, env, timeout, maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      reject(Object.assign(new Error((stderr || error.message).trim()), { code: error.code }));
    });
  });
}

/**
 * Runs the project's check command, such as its tests. Never throws: a failed check is a normal answer.
 * Some projects have tests that fail at random, so a failure is only believed if it happens twice in a row,
 * unless the caller says once is enough.
 */
export async function runCheck(cwd, command, { again = true, ...options } = {}) {
  const first = await runOnce(cwd, command, options);
  if (first.ok || first.reason || !again) return first;
  const second = await runOnce(cwd, command, options);
  return { ...second, shaky: second.ok };
}

function runOnce(cwd, command, { timeout = 10 * 60_000, signal, hide = () => false } = {}) {
  return new Promise((resolve) => {
    const started = performance.now();
    const env = { ...process.env, CI: '1', NO_COLOR: '1' };
    for (const name of ['SUBQ_API_KEY', 'COMPRESSLY_API_KEY']) delete env[name]; // the project's code has no business with these
    delete env.NODE_TEST_CONTEXT;
    for (const name of Object.keys(env)) if (hide(name)) delete env[name];
    const child = spawn(command, { cwd, env, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let reason = '';
    const keep = (chunk) => { output = (output + chunk).slice(-20_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    // The check may start other programs, so stop the whole group and not only the first one.
    const stop = (why) => {
      reason ||= why;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* it already ended */ }
    };
    const timer = setTimeout(() => stop('timeout'), timeout);
    const onAbort = () => stop('stopped');
    // If Compressly itself ends first, the check must not carry on without anyone watching it.
    process.on('exit', onAbort);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    const finish = (ok) => {
      clearTimeout(timer);
      process.off('exit', onAbort);
      signal?.removeEventListener('abort', onAbort);
      resolve({ ok: ok && !reason, reason, output: output.trim(), ms: Math.round(performance.now() - started) });
    };
    child.on('error', (error) => { output += error.message; finish(false); });
    child.on('close', (code) => finish(code === 0));
  });
}
