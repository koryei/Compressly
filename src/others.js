// What other AI tools (Antigravity, OpenCode, Codex and so on) used, as counted by T3 Code.
// T3 Code runs many AI tools and keeps a summary for its own Usage page: per day, tool and model, with
// tokens and list prices. We read that one file instead of learning every tool's own log format.
// Its Claude rows are left out, because the bill already counts Claude Code itself.
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { nameOf } from './logs.js';

const DAY = /^\d{4}-\d\d-\d\d$/;
const TOOL = /^[a-z][\w-]{0,30}$/i;
const amount = (value) => Number.isFinite(value) && value >= 0;
/** A date as "2026-12-21" in this computer's time zone, the way T3 Code writes its days. */
const dayOf = (at) => new Date(at).toLocaleDateString('en-CA');

const summaryFile = (env) => join(env.T3CODE_HOME || join(env.HOME || homedir(), '.t3'), 'userdata', 'usage-summary-cache-v1.json');

/**
 * Returns { from, to, tools: [{ tool, dollars, tokens, requests, unpriced, models }] }, or null when T3 Code has
 * no summary we understand. The summary covers the days last looked at in T3 Code, which can be fewer than asked for.
 */
export async function readOthers({ since, until, env = process.env }) {
  let entries;
  // No T3 Code, or a file in a newer format, only means there is nothing to add to the bill.
  try { ({ entries } = JSON.parse(await readFile(summaryFile(env), 'utf8'))); } catch { return null; }
  if (!Array.isArray(entries)) return null;

  const [first, last] = [dayOf(since), dayOf(until)];
  const periods = entries.map((entry) => entry?.summary).filter(isSummary).map((summary) => ({
    buckets: summary.buckets,
    from: summary.sinceDay > first ? summary.sinceDay : first,
    to: summary.untilDay < last ? summary.untilDay : last,
  })).filter(({ from, to }) => from <= to);
  if (!periods.length) return null;

  // T3 Code can keep several periods. The one covering most of the days asked for is used; they are never added.
  const length = ({ from, to }) => Date.parse(to) - Date.parse(from);
  const { buckets, from, to } = periods.sort((a, b) => length(b) - length(a) || b.to.localeCompare(a.to))[0];

  const tools = new Map();
  for (const bucket of buckets) {
    if (bucket.provider === 'claude' || bucket.day < from || bucket.day > to) continue;
    const tool = tools.get(bucket.provider) ?? { tool: bucket.provider, dollars: 0, tokens: 0, requests: 0, unpriced: 0, models: [] };
    tools.set(bucket.provider, tool);
    tool.dollars += bucket.costUsd;
    tool.tokens += tokensOf(bucket.totals);
    tool.requests += bucket.records;
    tool.unpriced += bucket.unpricedRecords;
    if (!tool.models.includes(nameOf(bucket.model))) tool.models.push(nameOf(bucket.model));
  }
  return { from, to, tools: [...tools.values()].sort((a, b) => b.dollars - a.dollars || b.tokens - a.tokens) };
}

// Thinking is already part of the output count, so it isn't added again.
const tokensOf = (totals) => totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens + totals.outputTokens;

/** One row that doesn't look right means the format changed, so the whole summary is passed over, not half read. */
function isSummary(summary) {
  return DAY.test(summary?.sinceDay) && DAY.test(summary.untilDay) && Array.isArray(summary.buckets)
    && summary.buckets.every((bucket) => DAY.test(bucket?.day) && TOOL.test(bucket.provider) && bucket.totals
      && [bucket.costUsd, bucket.records, bucket.unpricedRecords, tokensOf(bucket.totals)].every(amount));
}
