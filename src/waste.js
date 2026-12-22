// Finds where the money went in AI coding sessions. It only does arithmetic on what it is given: no files, no clock.
//
// Two kinds of finding, never mixed. "measured" is money that paid for work already paid for once. "ceiling" is the
// most a habit could have saved. Ceilings overlap each other, so they are never added up.
import { costOfRequest, plainModel, priceOf, ratesOf } from './prices.js';

const REWRITE_EXTRA = 20_000; // saving this much more than the conversation grew means old content was saved again
const LONG_CONTEXT = 150_000;
const LONG_RESULT = 5_000;
const DAYS_TO_COMPARE = 3;
const UNPRICED_TO_COMPARE = 0.05; // with more than this share of requests unpriced, a comparison would mislead

const WASTE = {
  cold: {
    kind: 'measured',
    title: 'The saved conversation expired during a pause',
    why: 'The cheap saved copy (the cache) only lasts a while. After a longer pause, such as a break or a slow command, the whole conversation had to be saved again.',
    fix: 'Coming back with a new topic? Use /clear or a new session. Stopping at a natural point? Run /compact first. To have Claude Code shorten long conversations left idle, and warn you before a costly return, run compressly shrink --guard on.',
  },
  switch: {
    kind: 'measured',
    title: 'Changing model or speed in the middle of a conversation',
    why: 'Each model, and fast mode, keeps its own saved copy, so the new one had to save the whole conversation again.',
    fix: 'Pick the model before you start. To use a different one, begin a new session.',
  },
  lost: {
    kind: 'measured',
    title: 'The conversation was saved again for an unknown reason',
    why: 'Content that was already saved got paid for a second time. The logs don\'t show why.',
    fix: 'There is no sure fix. A shorter conversation costs less to save again: run /compact at a natural stopping point, or /clear before a new topic.',
  },
  compaction: {
    kind: 'ceiling',
    title: 'Saving the summary after a compaction',
    why: 'After a compaction, the shortened conversation is saved afresh. The amount shown is a rough upper limit: everything saved on that first request, without the cost of writing the summary.',
    fix: 'Compact at a natural stopping point with /compact. If the next task doesn\'t need the old conversation, use /clear instead.',
  },
  long: {
    kind: 'ceiling',
    title: 'Very long conversations',
    why: 'Every request reads the conversation again. The amount shown is a rough upper limit: all the reading past 150,000 tokens.',
    fix: 'Use /clear or a new session for a new topic, or run /compact at a natural stopping point.',
  },
  output: {
    kind: 'ceiling',
    title: 'Very long command results and files',
    why: 'A result over 5,000 tokens stays in the conversation and is read again on each later request. This is a rough upper limit, based on an estimate of its size.',
    fix: 'Ask for the end of a long output instead of all of it, or only the part of a file you need.',
  },
};

const written = (request) => request.write5m + request.write1h;
const contextOf = (request) => request.input + written(request) + request.read;

/** The price per million of saving new content, using this request's own mix of 5-minute and 1-hour saves. */
function savingRate(request, rates) {
  if (!written(request)) return rates.input; // nothing was saved to the cache, so new content was plain input
  return (request.write5m * rates.write5m + request.write1h * rates.write1h) / written(request);
}

/** How many tokens this request saved a second time. Zero when it isn't a rewrite. */
function redoneTokens(request, before) {
  if (!before || request.compacted) return 0; // the first request and a fresh summary have to be saved anyway
  const context = contextOf(request);
  const earlier = contextOf(before);
  const growth = Math.max(0, context - earlier); // a conversation that got shorter has no growth, not negative growth
  if (context * 5 < earlier * 3) return 0; // under 60% of before: a different, smaller conversation
  // When most of it was still read from the saved copy, what was saved is new content, for example after going back a step.
  if (request.read * 2 >= context) return 0;
  if (written(request) <= growth + before.output + REWRITE_EXTRA) return 0;
  return Math.max(0, written(request) - growth - before.output);
}

/** The one reason given for a rewrite. A model change explains it even if there was also a long break. */
function reasonFor(request, before, minutesKept) {
  if (plainModel(request.model) !== plainModel(before.model) || request.fast !== before.fast) return 'switch';
  return request.at - before.at > minutesKept * 60_000 ? 'cold' : 'lost';
}

/** Walks one session in order and reports each piece of waste to `spend` and each read file to `readFile`. */
function followSession(requests, since, report, readFile) {
  let before = null;
  let minutesKept = 5; // how long the cache lives, going by the last save. A request that only read says nothing about it
  let heldResults = 0; // tokens of long results still sitting in the conversation
  let uncounted = 0; // long results that haven't cost anything we can price yet
  let heldFiles = new Map(); // file path -> estimated tokens sitting in this conversation from reads inside the period
  for (const request of requests) {
    if (request.previous) { // this file carries on from another one
      before = request.previous;
      if (written(before)) minutesKept = before.write1h > 0 ? 60 : 5;
    }
    if (request.compacted) { heldResults = 0; uncounted = 0; heldFiles = new Map(); }
    const inPeriod = request.at >= since;
    const spend = inPeriod ? report : () => {}; // earlier requests are history, not part of this bill
    const longResults = request.added.filter((result) => result.tokens > LONG_RESULT);
    const newResults = longResults.reduce((sum, result) => sum + result.tokens, 0);
    uncounted += longResults.length;

    const rates = ratesOf(request); // an unpriced request still counts as history, but never as money
    if (rates) {
      const cost = costOfRequest(request);
      const redone = redoneTokens(request, before);
      if (redone) spend(reasonFor(request, before, minutesKept), redone * (savingRate(request, rates) - rates.read) / 1e6);
      if (request.compacted) spend('compaction', cost.write);
      spend('long', Math.max(0, request.read - LONG_CONTEXT) * rates.read / 1e6);

      // Result sizes are estimates, so they are never allowed to exceed what the request really saved or read.
      const savedNow = Math.min(newResults, written(request) + request.input) * savingRate(request, rates);
      const readAgain = Math.min(heldResults, request.read) * rates.read;
      const resultDollars = (savedNow + readAgain) / 1e6;
      spend('output', resultDollars, uncounted);
      if (resultDollars > 0) uncounted = 0;
    }
    if (inPeriod) {
      const addedFiles = new Map();
      for (const item of request.added) {
        if (!item.file) continue;
        readFile(request.project, item.file, { reads: 1, tokens: item.tokens, dollars: 0 });
        addedFiles.set(item.file, (addedFiles.get(item.file) || 0) + item.tokens);
      }
      if (rates) {
        const sumNew = [...addedFiles.values()].reduce((sum, tokens) => sum + tokens, 0);
        if (sumNew > 0) {
          const scale = Math.min(1, (written(request) + request.input) / sumNew);
          const rate = savingRate(request, rates);
          for (const [file, tokens] of addedFiles) readFile(request.project, file, { dollars: tokens * scale * rate / 1e6 });
        }
        const sumHeld = [...heldFiles.values()].reduce((sum, tokens) => sum + tokens, 0);
        if (sumHeld > 0) {
          const scale = Math.min(1, request.read / sumHeld);
          for (const [file, tokens] of heldFiles) readFile(request.project, file, { dollars: tokens * scale * rates.read / 1e6 });
        }
      }
      for (const [file, tokens] of addedFiles) heldFiles.set(file, (heldFiles.get(file) || 0) + tokens);
    }
    heldResults += newResults;
    if (written(request)) minutesKept = request.write1h > 0 ? 60 : 5;
    before = request;
  }
}

/** Older logs keep a session's subagents in the same file. Each has its own cache, so they are followed apart. */
function groupByConversation(requests) {
  const sessions = new Map();
  for (const request of requests) {
    const key = `${request.side ? 'side' : 'main'} ${request.session}`;
    if (!sessions.has(key)) sessions.set(key, []);
    sessions.get(key).push(request);
  }
  for (const session of sessions.values()) session.sort((a, b) => a.at - b.at);
  return sessions;
}

const localDay = (at) => new Date(at).toDateString();
const byDollars = (a, b) => b.dollars - a.dollars;

/**
 * What Claude Code's own totals hold beyond the requests it logged one by one, such as writing a summary when it
 * compacts. Only sessions that lie wholly inside the period count, because a total can't be split by time.
 */
function unlisted(all, records, since) {
  const found = [];
  for (const { conversation, from, at, models } of records) {
    if (from < since) continue;
    const session = all.filter((request) => request.conversation === conversation);
    if (!session.length) continue;
    const ours = new Map();
    for (const request of session) {
      if (request.at > at) continue; // logged after the total was written
      const model = plainModel(request.model);
      ours.set(model, (ours.get(model) || 0) + (costOfRequest(request)?.total || 0));
    }
    for (const [model, dollars] of Object.entries(models)) {
      // Claude Code also puts a guessed price on models it doesn't know, even ones running free on this computer.
      if (!priceOf(model, 0)) continue;
      const extra = dollars - (ours.get(plainModel(model)) || 0);
      if (extra > 0.0001) found.push({ model, project: session[0].project, dollars: extra });
    }
  }
  return found;
}

/** Adds up everything from `since` on. Earlier requests may be passed too: they explain what came after them. */
export function analyse(all, { since = -Infinity, records = [] } = {}) {
  const requests = all.filter((request) => request.at >= since);
  const parts = { read: 0, write: 0, output: 0, input: 0, unlisted: 0 };
  const models = new Map();
  const projects = new Map();
  const days = new Set();
  const unpricedModels = new Set();
  let unpriced = 0;
  let dollars = 0;
  let from = null;
  let to = null;

  for (const request of requests) {
    days.add(localDay(request.at));
    from = from === null ? request.at : Math.min(from, request.at);
    to = to === null ? request.at : Math.max(to, request.at);
    const cost = costOfRequest(request);
    if (!cost) { unpriced++; unpricedModels.add(request.model); continue; }
    for (const part of ['read', 'write', 'output', 'input']) parts[part] += cost[part];
    dollars += cost.total;
    const model = models.get(request.model) || { model: request.model, requests: 0, dollars: 0 };
    models.set(request.model, { ...model, requests: model.requests + 1, dollars: model.dollars + cost.total });
    projects.set(request.project, (projects.get(request.project) || 0) + cost.total);
  }

  for (const extra of unlisted(all, records, since)) {
    parts.unlisted += extra.dollars;
    dollars += extra.dollars;
    projects.set(extra.project, (projects.get(extra.project) || 0) + extra.dollars);
    const model = [...models.values()].find((entry) => plainModel(entry.model) === plainModel(extra.model)) || { model: extra.model, requests: 0, dollars: 0 };
    models.set(model.model, { ...model, dollars: model.dollars + extra.dollars });
  }

  const found = new Map(Object.keys(WASTE).map((id) => [id, { dollars: 0, count: 0 }]));
  const spend = (id, amount, count = 1) => {
    if (!(amount > 0)) return;
    found.get(id).dollars += amount;
    found.get(id).count += count;
  };
  const files = new Map();
  const readFile = (project, path, { reads = 0, tokens = 0, dollars: amount = 0 }) => {
    const key = `${project}\0${path}`;
    const entry = files.get(key) || { project, path, reads: 0, tokens: 0, dollars: 0 };
    entry.reads += reads;
    entry.tokens += tokens;
    entry.dollars += amount;
    files.set(key, entry);
  };
  const conversations = groupByConversation(all);
  for (const session of conversations.values()) followSession(session, since, spend, readFile);

  const waste = [...found].filter(([, total]) => total.dollars > 0).map(([id, total]) => {
    const { kind, title, why, fix } = WASTE[id];
    return { id, kind, dollars: total.dollars, share: total.dollars / dollars, count: total.count, title, why, fix };
  }).sort(byDollars);
  const redone = waste.filter((entry) => entry.kind === 'measured').reduce((sum, entry) => sum + entry.dollars, 0);

  return {
    requests: requests.length, sessions: new Set(requests.map((request) => request.conversation ?? request.session)).size, activeDays: days.size, from, to, dollars,
    unpriced: { requests: unpriced, models: [...unpricedModels].sort() },
    parts,
    models: [...models.values()].sort(byDollars),
    projects: [...projects].map(([project, total]) => ({ project, dollars: total })).sort(byDollars),
    files: [...files.values()].sort((a, b) => b.dollars - a.dollars || b.tokens - a.tokens || b.reads - a.reads || (a.path < b.path ? -1 : 1)),
    waste, redone, redoneShare: dollars ? redone / dollars : 0,
  };
}

/** Sets this period beside the one before. It describes the change and doesn't say what caused it. */
export function compare(now, before) {
  if (now.activeDays < DAYS_TO_COMPARE || before.activeDays < DAYS_TO_COMPARE) {
    return { enough: false, reason: `Not enough to compare yet. Each period needs ${DAYS_TO_COMPARE} days of AI work. Days found: ${now.activeDays} in this period, ${before.activeDays} in the one before.` };
  }
  if ([now, before].some((period) => period.unpriced.requests > period.requests * UNPRICED_TO_COMPARE)) {
    return { enough: false, reason: 'Too many requests in one of the periods have no price here, so comparing the two would mislead.' };
  }
  return {
    enough: true,
    dollarsPerActiveDay: [before.dollars / before.activeDays, now.dollars / now.activeDays],
    redoneShare: [before.redoneShare, now.redoneShare],
  };
}
