// Compressly for agents, exactly as installed, plus a note of what each request used.
import { appendFileSync } from 'node:fs';
import { Run } from '../../src/jobs.js';
import { serveMcp } from '../../src/mcp.js';

const { count } = Run.prototype;
Run.prototype.count = function noted(usage) {
  appendFileSync(process.env.USAGE_FILE, `${JSON.stringify({ question: this.wish, changedFiles: this.state.changedSince, usage })}\n`);
  return count.call(this, usage);
};
await serveMcp();
