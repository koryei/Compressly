// The short list at the top of the bill: what this person could do first, worked out from their own logs.
//
// Two kinds, never mixed. "once" is a setting to change a single time. "habit" is something to do while
// working. Every amount is a figure the bill already holds, or a part of one, and says whether it was
// measured or is a rough upper limit. This file does arithmetic only: no files, no clock.
import { sameName } from './waste.js';

const WORTH_IT = 0.005; // under half a percent of the bill isn't worth anyone's attention
const EACH = 2; // of each kind; a longer list is the bill itself
const LONG_RULES = 3_000; // tokens; shorter rules files are doing no harm

// The habits, by the waste each one is about. Waste that isn't here has no plain action to offer.
const HABITS = {
  cold: 'Leaving for more than an hour? Finish first, or start a new conversation when you come back.',
  switch: 'Pick the model before you start, and keep it for that conversation.',
  long: 'Start a new conversation for each new topic.',
  output: 'Name the file or function you mean, so the AI opens less to find it.',
  pictures: 'Crop screenshots to the part that matters.',
};

/** At most two things to change once, then at most two habits, biggest amount first in each. */
export function firstSteps(bill) {
  if (!(bill.dollars > 0)) return [];
  const worthIt = (step) => step.dollars >= bill.dollars * WORTH_IT;
  const biggest = (steps) => steps.filter(worthIt).sort((a, b) => b.dollars - a.dollars).slice(0, EACH);
  const habits = bill.waste.filter((entry) => HABITS[entry.id])
    .map((entry) => ({ id: entry.id, when: 'habit', text: HABITS[entry.id], dollars: entry.dollars, measured: entry.kind === 'measured' }));
  return [...biggest([...unusedServers(bill), ...longRules(bill)]), ...biggest(habits)];
}

/** What some tokens of the start cost, as their part of what the whole start cost. */
function partOfStart({ start }, tokens) {
  const whole = start.parts.reduce((sum, part) => sum + part.tokens, 0) + (start.other || 0);
  return whole > 0 ? start.dollars * Math.min(1, tokens / whole) : 0;
}

function unusedServers(bill) {
  const used = new Set((bill.tools ?? []).map(({ tool }) => /^(.+) \(MCP\)$/.exec(tool)?.[1]).filter(Boolean).map(sameName));
  const unused = new Map();
  // Instructions first: their spelling of a server's name is the friendliest.
  for (const kind of ['mcp', 'tools']) {
    for (const part of bill.start?.parts ?? []) {
      if (part.kind !== kind || !part.name || used.has(sameName(part.name))) continue;
      const seen = unused.get(sameName(part.name)) ?? { name: part.name, tokens: 0 };
      unused.set(sameName(part.name), { ...seen, tokens: seen.tokens + part.tokens });
    }
  }
  if (!unused.size) return [];
  const servers = [...unused.values()].sort((a, b) => b.tokens - a.tokens);
  const tokens = servers.reduce((sum, server) => sum + server.tokens, 0);
  const named = servers.slice(0, 3).map((server) => server.name).join(', ');
  const more = servers.length > 3 ? ` and ${servers.length - 3} more` : '';
  return [{
    id: 'servers', when: 'once', dollars: partOfStart(bill, tokens), measured: false,
    text: `Turn off MCP servers you don't need: ${named}${more}. They were not used in this period, and add about ${tokens.toLocaleString('en-US')} tokens to every request. In Claude Code, type /mcp.`,
  }];
}

function longRules(bill) {
  const tokens = (bill.start?.parts ?? []).filter((part) => part.kind === 'rules').reduce((sum, part) => sum + part.tokens, 0);
  if (tokens < LONG_RULES) return [];
  return [{
    id: 'rules', when: 'once', dollars: partOfStart(bill, tokens), measured: false,
    text: `Shorten your rules files (such as CLAUDE.md). All of it, about ${tokens.toLocaleString('en-US')} tokens, goes with every request. Keep what the AI gets wrong without it.`,
  }];
}
