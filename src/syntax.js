// A quick look at whether a file can still be read by its own language, before the slow check runs.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const PYTHON = 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())';
const READERS = {
  '.js': (file) => [process.execPath, ['--check', file]],
  '.mjs': (file) => [process.execPath, ['--check', file]],
  '.cjs': (file) => [process.execPath, ['--check', file]],
  '.py': (file) => ['python3', ['-I', '-c', PYTHON, file]],
  '.go': (file) => ['gofmt', ['-e', '-l', file]],
};
export const canRead = (path) => extname(path) === '.json' || extname(path) in READERS;

/** True when the file reads fine, false when it doesn't or when the tool for its language isn't installed. */
export async function reads(file) {
  if (extname(file) === '.json') return readFile(file, 'utf8').then((text) => { JSON.parse(text); return true; }).catch(() => false);
  const [tool, args] = READERS[extname(file)](file);
  return new Promise((resolve) => execFile(tool, args, { timeout: 10_000 }, (error) => resolve(!error)));
}
