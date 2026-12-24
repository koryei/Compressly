import test from 'node:test';
import assert from 'node:assert/strict';
import { firstSteps } from '../src/steps.js';
import { describeBill } from '../src/describe.js';

const waste = (id, kind, dollars) => ({ id, kind, dollars, share: 0, count: 1, title: id, why: '', fix: '' });
const report = (over = {}) => ({
  dollars: 100, waste: [], tools: [{ tool: 'claude_ai_Docs (MCP)', dollars: 1 }, { tool: 'Bash', dollars: 1 }],
  start: { tokens: 1, dollars: 20, other: 5000, parts: [
    { kind: 'mcp', name: 'claude.ai Docs', tokens: 1000 }, { kind: 'mcp', name: 'canvas', tokens: 1500 }, { kind: 'tools', name: 'canvas', tokens: 500 },
    { kind: 'rules', name: 'CLAUDE.md', tokens: 2000 },
  ] },
  ...over,
});

test('only a server with no calls is named, with its own part of what the start cost', () => {
  const [step, ...rest] = firstSteps(report());
  assert.equal(rest.length, 0, 'rules this short are left alone');
  assert.match(step.text, /need: canvas\. .*about 2,000 tokens/);
  assert.equal(step.dollars, 4); // 2,000 of the 10,000 tokens of a $20 start
  assert.equal(step.measured, false);
});

test('two settings and two habits at most, biggest first, and nothing too small to matter', () => {
  const parts = [{ kind: 'mcp', name: 'canvas', tokens: 1000 }, { kind: 'rules', name: 'AGENTS.md', tokens: 4000 }];
  const steps = firstSteps(report({
    start: { dollars: 20, other: 5000, parts },
    waste: [waste('switch', 'measured', 0.1), waste('cold', 'measured', 3), waste('long', 'ceiling', 9), waste('output', 'ceiling', 12), waste('lost', 'measured', 50)],
  }));
  assert.deepEqual(steps.map((step) => step.id), ['rules', 'servers', 'output', 'long']);
  const small = firstSteps(report({ start: null, waste: [waste('switch', 'measured', 0.1), waste('cold', 'measured', 3)] }));
  assert.deepEqual(small.map((step) => [step.id, step.measured]), [['cold', true]]);
  assert.deepEqual(firstSteps(report({ dollars: 0 })), []);
});

test('the terminal puts them on top, and offers the switch only while it is off', () => {
  const bill = (over) => describeBill({
    ...report(), days: 30, requests: 1, sessions: 1, from: 0, to: 0, parts: { read: 1 }, models: [], projects: [], files: [], start: null, tools: [], redone: 0,
    unpriced: { requests: 0, models: [] }, before: { enough: false, reason: '' }, skipped: { files: 0, lines: 0 }, ...over,
  }, { star: (text) => text, quiet: (text) => text });
  const steps = firstSteps(report({ waste: [waste('cold', 'measured', 3)] }));
  const off = bill({ steps, helpersOn: false });
  assert.ok(off.indexOf('Do this first') < off.indexOf('Where it went'));
  assert.match(off, /compressly on/);
  assert.match(off, /Up to \$4\.00\./);
  assert.match(off, /This cost \$3\.00\./);
  for (const line of off.split('\n')) assert.ok(line.length <= 78, line);
  assert.doesNotMatch(bill({ steps, helpersOn: true }), /compressly on/);
  assert.match(bill({ steps: [], helpersOn: true }), /Nothing\. The switch is on/);
});
