import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { mustBeInstalled, nodePath } from '../src/hookpath.js';
import { flip } from '../src/switch.js';
import { describeSwitch } from '../src/describe.js';
import { makeTemp } from './helpers.js';

const NODE = process.platform === 'win32' ? 'node.exe' : 'node';

test('hooks use the plain node command when it is the same Node, and never a different one', async () => {
  const [versioned, linked, other] = [await makeTemp(), await makeTemp(), await makeTemp()];
  const running = join(versioned, NODE);
  await writeFile(running, 'this node');
  await symlink(running, join(linked, NODE));
  await writeFile(join(other, NODE), 'another node');
  assert.equal(nodePath({ running, path: [other, linked].join(delimiter) }), join(linked, NODE));
  assert.equal(nodePath({ running, path: other }), running);
  assert.equal(nodePath({ running, path: '' }), running);
});

test('status says when a hook points at something that is gone, and on repairs it', async () => {
  const home = await makeTemp();
  const env = { HOME: home, COMPRESSLY_HOME: join(home, '.compressly') };
  const file = join(home, '.claude', 'settings.json');
  await mkdir(join(home, '.claude'));
  await writeFile(file, '{}');
  await flip('on', { env });
  assert.equal((await flip('status', { env })).broken, false);

  const gone = JSON.parse(await readFile(file, 'utf8'));
  for (const groups of Object.values(gone.hooks)) for (const { hooks } of groups) for (const hook of hooks) hook.command = join(home, 'old-node', NODE);
  await writeFile(file, JSON.stringify(gone));
  const state = await flip('status', { env });
  assert.equal(state.broken, true);
  assert.match(describeSwitch(state, 'status', { star: (text) => text }).replace(/\s+/g, ' '), /isn't working right now.*compressly on/);

  assert.equal((await flip('on', { env })).broken, false);
  await flip('off', { env });
  await rm(home, { recursive: true });
});

test('hooks are never added from the temporary copy npx makes', () => {
  assert.throws(() => mustBeInstalled('/home/a/.npm/_npx/4a72/node_modules/compressly/bin/compressly.js'), /temporary copy[\s\S]*npm install -g/);
  assert.throws(() => mustBeInstalled('C:\\Users\\a\\npm-cache\\_npx\\4a72\\node_modules\\compressly\\bin\\compressly.js'), /temporary copy/);
  mustBeInstalled('/usr/lib/node_modules/compressly/bin/compressly.js');
});
