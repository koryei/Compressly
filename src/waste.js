// Finds where the money went in AI coding sessions. It only does arithmetic on what it is given: no files, no clock.
//
// Two kinds of finding, never mixed. "measured" is money that paid for work already paid for once. "ceiling" is the
// most a habit could have saved. Ceilings overlap each other, so they are never added up.
import { pictureTokens } from './images.js';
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
    fix: 'If a proxy shares your work between accounts, moving a conversation to another account does this. Otherwise there is no sure fix. A shorter conversation costs less to save again: run /compact at a natural stopping point, or /clear before a new topic.',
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
    fix: 'Use /clear or a new session for a new topic, or run /compact at a natural stopping point. To try a change on your own logs first, run compressly shrink --simulate.',
  },
  output: {
    kind: 'ceiling',
    title: 'Very long command results and files',
    why: 'A result over 5,000 tokens stays in the conversation and is paid for again on each later request. This is a rough upper limit, based on an estimate of its size.',
    fix: 'Ask for the end of a long output instead of all of it, or only the part of a file you need. To have very large logs, web pages and data shortened before they are saved, run compressly shrink --compress on.',
  },
  pictures: {
    kind: 'ceiling',
    title: 'Pictures kept in the conversation',
    why: 'A picture stays in the conversation and is paid for again with every request. The amount shown is a rough upper limit: everything the pictures cost, not what smaller ones would save.',
    fix: 'Take smaller screenshots (about 1,000 px on the long edge is enough for most layouts), and crop to the part that matters.',
  },
};

const written = (request) => request.write5m + request.write1h;
const contextOf = (request) => request.input + written(request) + request.read;

/** The price per million of saving new content, using this request's own mix of 5-minute and 1-hour saves. */
function savingRate(request, rates) {
  if (!written(request)) return rates.input; // nothing was saved to the cache, so new content was plain input
  return (request.write5m * rates.write5m + request.write1h * rates.write1h) / written(request);
}

/**
 * Dollars this request paid for the first `tokens` tokens of its context. The start of a conversation sits at the
 * front, so it is the part most likely to be read from the saved copy, then saved, and only then sent as plain input.
 */
export function frontCost(request, tokens) {
  const rates = ratesOf(request);
  if (!rates || !(tokens > 0)) return 0;
  const read = Math.min(tokens, request.read);
  const saved = Math.min(tokens - read, written(request));
  const plain = Math.min(tokens - read - saved, request.input);
  return (read * rates.read + saved * savingRate(request, rates) + plain * rates.input) / 1e6;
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

const sumOf = (numbers) => numbers.reduce((sum, number) => sum + number, 0);
const plus = (sizes, key, tokens) => sizes.set(key, (sizes.get(key) || 0) + tokens);

/**
 * Dollars this request paid for `held` tokens of results already in the conversation. They are read from the saved
 * copy as far as the reading goes. The rest was saved again, which happens when the saved copy expired, but only
 * in the room the request had left after saving the `arriving` new results.
 */
function heldCost(request, rates, held, arriving) {
  const read = Math.min(held, request.read);
  const room = Math.max(0, written(request) + request.input - arriving);
  const savedAgain = Math.min(held - read, room);
  return (read * rates.read + savedAgain * savingRate(request, rates)) / 1e6;
}

/**
 * Works out what results cost while they stay in one conversation: saved once, then paid for on each later request.
 * Files, tools and pictures all go through here, so their figures are always worked out the same way. Sizes are
 * estimates, so together they are never allowed to exceed what a request really read, saved and sent.
 */
function shelf(credit) {
  let held = new Map(); // what it is -> estimated tokens sitting in this conversation
  // Each thing gets its part of the dollars in line with its size.
  const share = (request, sizes, dollarsFor) => {
    const total = sumOf([...sizes.values()]);
    if (!total) return;
    const dollars = dollarsFor(total);
    for (const [key, tokens] of sizes) credit(key, dollars * tokens / total, request);
  };
  return {
    empty: () => { held = new Map(); },
    /** `added` is what this shelf counts among the new results; `arriving` is the size of all of them. */
    add(request, added, arriving) {
      const rates = ratesOf(request);
      if (rates) {
        share(request, added, (total) => Math.min(total, written(request) + request.input) * savingRate(request, rates) / 1e6);
        share(request, held, (total) => heldCost(request, rates, total, arriving));
      }
      for (const [key, tokens] of added) plus(held, key, tokens);
    },
  };
}

/** Walks one session in order. Each piece of waste goes to `report`; files, tools and pictures are counted in `count`. */
function followSession(requests, since, report, count) {
  let before = null;
  let minutesKept = 5; // how long the cache lives, going by the last save. A request that only read says nothing about it
  let heldResults = 0; // tokens of long results still sitting in the conversation
  let uncounted = 0; // long results that haven't cost anything we can price yet
  const files = shelf((path, dollars, request) => count.file(request.project, path, { dollars }));
  const tools = shelf((tool, dollars) => count.tool(tool, { dollars }));
  // Pictures are weighed beside all other results, so they get the same share of each request as their tool does.
  const pictures = shelf((kind, dollars) => { if (kind === 'picture') count.pictures.dollars += dollars; });
  for (const request of requests) {
    if (request.previous) { // this file carries on from another one
      before = request.previous;
      if (written(before)) minutesKept = before.write1h > 0 ? 60 : 5;
    }
    if (request.compacted) { // the old results are gone, replaced by the summary
      heldResults = 0;
      uncounted = 0;
      for (const held of [files, tools, pictures]) held.empty();
    }
    const inPeriod = request.at >= since;
    const spend = inPeriod ? report : () => {}; // earlier requests are history, not part of this bill
    const longResults = request.added.filter((result) => result.tokens > LONG_RESULT);
    const newResults = sumOf(longResults.map((result) => result.tokens));
    uncounted += longResults.length;
    const arriving = sumOf(request.added.map((result) => result.tokens)); // every new result, long or short

    const rates = ratesOf(request); // an unpriced request still counts as history, but never as money
    if (rates) {
      const cost = costOfRequest(request);
      const redone = redoneTokens(request, before);
      if (redone) spend(reasonFor(request, before, minutesKept), redone * (savingRate(request, rates) - rates.read) / 1e6);
      if (request.compacted) spend('compaction', cost.write);
      spend('long', Math.max(0, request.read - LONG_CONTEXT) * rates.read / 1e6);

      // Result sizes are estimates, so they are never allowed to exceed what the request really read, saved and sent.
      const savedNow = Math.min(newResults, written(request) + request.input) * savingRate(request, rates);
      const resultDollars = savedNow / 1e6 + heldCost(request, rates, heldResults, arriving);
      spend('output', resultDollars, uncounted);
      if (resultDollars > 0) uncounted = 0;
    }
    if (inPeriod) {
      const newFiles = new Map();
      const newTools = new Map();
      const newKinds = new Map(); // how much of what arrived is pictures, and how much is text
      for (const item of request.added) {
        const sizes = item.pictures ?? [];
        const inPictures = Math.min(item.tokens, sumOf(sizes.map((size) => pictureTokens(size, request.model))));
        plus(newTools, item.tool, item.tokens);
        plus(newKinds, 'picture', inPictures);
        plus(newKinds, 'text', item.tokens - inPictures);
        count.tool(item.tool, { results: 1, tokens: item.tokens });
        count.pictures.count += sizes.length;
        count.pictures.tokens += inPictures;
        if (!item.file) continue;
        plus(newFiles, item.file, item.tokens);
        count.file(request.project, item.file, { reads: 1, tokens: item.tokens });
      }
      files.add(request, newFiles, arriving);
      tools.add(request, newTools, arriving);
      pictures.add(request, newKinds, arriving);
    }
    heldResults += newResults;
    if (written(request)) minutesKept = request.write1h > 0 ? 60 : 5;
    before = request;
  }
}

/**
 * What main conversations carry from their first answer on, before much has been said: instructions, rules,
 * skills and tools. Subagents are left out, because each starts with a set of its own.
 */
function startOf(conversations, since) {
  const found = [];
  let dollars = 0;
  for (const session of conversations) {
    if (session[0].side) continue;
    const carrying = session.filter((request) => request.at >= since && request.start);
    if (!carrying.length) continue;
    // After a compaction the start is sent again with the summary, so those requests count like any other.
    for (const request of carrying) dollars += frontCost(request, request.start.tokens);
    found.push({ began: session[0].at, start: carrying[0].start });
  }
  if (!found.length) return null;
  const sizes = found.map(({ start }) => start.tokens).sort((a, b) => a - b);
  const median = Math.round((sizes[Math.floor((sizes.length - 1) / 2)] + sizes[Math.floor(sizes.length / 2)]) / 2);
  // The list of parts shows the newest conversation, because that is closest to how things are set up now.
  const newest = found.reduce((latest, entry) => (entry.began > latest.began ? entry : latest)).start;
  return {
    sessions: found.length, tokens: median, smallest: sizes[0], largest: sizes.at(-1), dollars,
    parts: newest.parts.map(({ kind, name, tokens }) => ({ kind, name, tokens })).sort((a, b) => b.tokens - a.tokens),
    other: Math.max(0, newest.tokens - sumOf(newest.parts.map((part) => part.tokens))),
  };
}

/** Splits what one request's output cost into answers, thinking, tool calls and whatever the log doesn't show. */
function addOutput(outputs, request, dollars) {
  if (!request.output) return;
  const wrote = request.wrote ?? { replies: 0, thinking: 0, calls: 0 };
  // The three are estimates, so together they are never allowed to exceed what the request really wrote.
  const scale = Math.min(1, request.output / (wrote.replies + wrote.thinking + wrote.calls || 1));
  let left = request.output;
  for (const kind of ['replies', 'thinking', 'calls']) {
    const tokens = wrote[kind] * scale;
    outputs[kind] += dollars * tokens / request.output;
    left -= tokens;
  }
  outputs.other += dollars * Math.max(0, left) / request.output;
}

/** Adds the amounts to the row kept under `key`, starting from `blank` when there is no row yet. */
function addTo(rows, key, blank, amounts) {
  const row = rows.get(key) || blank;
  for (const [name, amount] of Object.entries(amounts)) row[name] += amount;
  rows.set(key, row);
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

// The same server is spelled differently in different places: its instructions say "claude.ai Docs" while
// its tools say "claude_ai_Docs". Names are compared with everything but letters, digits and dashes turned
// into an underscore, and the friendliest spelling found is the one shown.
export const sameName = (name) => String(name ?? '').replace(/[^\p{L}\p{N}-]+/gu, '_').replace(/^_+|_+$/g, '').toLowerCase();

/** The calendar day a moment falls on, where this computer is. The diet counts days the same way. */
export const localDay = (at) => new Date(at).toDateString();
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
  const outputs = { replies: 0, thinking: 0, calls: 0, other: 0 }; // parts.output, split by what was written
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
    addOutput(outputs, request, cost.output);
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
  const tools = new Map();
  const pictures = { count: 0, tokens: 0, dollars: 0 };
  const count = {
    file: (project, path, amounts) => addTo(files, `${project}\0${path}`, { project, path, reads: 0, tokens: 0, dollars: 0 }, amounts),
    tool: (tool, amounts) => addTo(tools, tool, { tool, results: 0, tokens: 0, dollars: 0 }, amounts),
    pictures,
  };
  const conversations = [...groupByConversation(all).values()];
  for (const session of conversations) followSession(session, since, spend, count);
  spend('pictures', pictures.dollars, pictures.count);
  const shareOf = (amount) => (dollars ? amount / dollars : 0);
  const start = startOf(conversations, since);

  const waste = [...found].filter(([, total]) => total.dollars > 0).map(([id, total]) => {
    const { kind, title, why, fix } = WASTE[id];
    return { id, kind, dollars: total.dollars, share: shareOf(total.dollars), count: total.count, title, why, fix };
  }).sort(byDollars);
  const redone = waste.filter((entry) => entry.kind === 'measured').reduce((sum, entry) => sum + entry.dollars, 0);

  return {
    requests: requests.length, sessions: new Set(requests.map((request) => request.conversation ?? request.session)).size, activeDays: days.size, from, to, dollars,
    unpriced: { requests: unpriced, models: [...unpricedModels].sort() },
    parts,
    models: [...models.values()].sort(byDollars),
    projects: [...projects].map(([project, total]) => ({ project, dollars: total })).sort(byDollars),
    files: [...files.values()].sort((a, b) => b.dollars - a.dollars || b.tokens - a.tokens || b.reads - a.reads || (a.path < b.path ? -1 : 1)),
    start: start && { ...start, share: shareOf(start.dollars) },
    tools: [...tools.values()].sort((a, b) => b.dollars - a.dollars || b.tokens - a.tokens || (a.tool < b.tool ? -1 : 1)),
    pictures,
    outputs,
    waste, redone, redoneShare: shareOf(redone),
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
