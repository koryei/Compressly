// "What would my own last weeks have cost with this one change?" Your real requests are replayed with one change
// at a time and priced again at list prices. It is arithmetic on token counts from the logs: nothing is sent.
//
// A flattering number is worse than none. So a change that would have cost more says so, what each result
// takes for granted is printed beside it, and the results are never added to each other.
import { logFolders, readLogs } from './logs.js';
import { frontCost } from './waste.js';
import { pictureTokens, shrunk } from './images.js';
import { PRICES_READ_ON, costOfRequest, ratesOf } from './prices.js';

const DAY = 24 * 60 * 60 * 1000;
const PAUSE = 60 * 60 * 1000; // longer than this away, and the "fresh" change starts a new conversation
const SMALL_START = 25_000;
const SMALL_PICTURE = 1_000; // pixels on the long edge
const NOTE = 2_000; // tokens: the note that carries a task into a new conversation
const SUMMARY = 5_000; // tokens written to summarise a conversation
const LIMITS = [150_000, 200_000, 300_000];
const ASSUMED_GROWTH = 20_000; // the size after a summary, above the start, when the logs show no summary at all
const ROOM = 20_000; // a limit this close to the size after a summary would summarise over and over

const written = (request) => request.write5m + request.write1h;
const contextOf = (request) => request.input + written(request) + request.read;
const tokensAdded = (request) => request.added.reduce((sum, item) => sum + item.tokens, 0);
const dollarsFor = (request) => costOfRequest(request)?.total ?? 0; // no price means it counts as nothing
const comma = (number) => Math.round(number).toLocaleString('en-US');

// ---------------------------------------------------------------- changing one request

/** The same request with `tokens` fewer saved to the cache, keeping its own mix of 5-minute and 1-hour saves. */
function lessSaved(request, tokens) {
  const all = written(request);
  if (!all) return request;
  const keep = (all - tokens) / all;
  return { ...request, write5m: request.write5m * keep, write1h: request.write1h * keep };
}

/**
 * Takes away content that was sent before. It comes out of what was read from the cache. After a long break
 * everything was saved again instead, so whatever is left comes out of that, and then out of plain input.
 * `floor` keeps the cut from reaching into what a conversation can't do without, such as its start.
 * A negative number means the replayed conversation is the bigger one, and adds the difference.
 */
function withoutOld(request, tokens, floor = 0) {
  if (tokens < 0) {
    // A request that saved most of its context again would have saved the extra too.
    if (written(request) <= request.read) return { ...request, read: request.read - tokens };
    return lessSaved(request, tokens);
  }
  let left = Math.min(tokens, Math.max(0, contextOf(request) - floor));
  const read = Math.min(left, request.read);
  left -= read;
  const saved = Math.min(left, written(request));
  left -= saved;
  const input = Math.min(left, request.input);
  return { ...lessSaved(request, saved), read: request.read - read, input: request.input - input };
}

/** Takes away content that arrives with this request. It was saved to the cache, or sent as plain input. */
function withoutNew(request, tokens) {
  const saved = Math.min(tokens, written(request));
  const input = Math.min(tokens - saved, request.input);
  return { ...lessSaved(request, saved), input: request.input - input };
}

/**
 * A request rebuilt for a conversation of `size` tokens, of which `unsaved` are not in the cache yet. The kind of
 * cache write is this request's own, or the one before's. With neither, no cache was in use and it is plain input.
 */
function resized(request, before, size, unsaved) {
  const mix = [request, before].find((row) => row && written(row));
  if (!mix) return { ...request, input: size, write5m: 0, write1h: 0, read: 0 };
  const input = Math.min(request.input, size);
  const saved = Math.min(unsaved, size - input);
  return {
    ...request, input, read: size - input - saved,
    write5m: saved * mix.write5m / written(mix), write1h: saved * mix.write1h / written(mix),
  };
}

const savedAfresh = (request, before, size) => resized(request, before, size, size);

/** What one more request costs that reads a conversation of `size` tokens and writes `output` tokens. */
function sideRequest(before, size, output) {
  return dollarsFor({ ...before, input: 0, write5m: 0, write1h: 0, read: size, output });
}

// ---------------------------------------------------------------- the changes
//
// Each one is a function of a conversation that returns a "step", or null to leave that conversation alone.
// A step looks at one request (and the one before it) and answers with:
//   row     the request as it would have been      extra   dollars for work the change adds, or takes away
//   kicks   how many times the change applied      forget  earlier changes no longer affect this conversation

/** Cuts something from each new item, and keeps it out of every later request until a compaction. */
function cutting(removedFrom, watch) {
  return () => {
    let held = 0; // tokens no longer in the conversation, compared with what really happened
    const watched = watch?.();
    return (request) => {
      if (request.compacted) held = 0; // the summary replaced all of it anyway
      const cut = request.added.map((item) => ({ item, tokens: removedFrom(item, request.model) })).filter((entry) => entry.tokens > 0);
      const old = withoutOld(request, held, request.start?.tokens ?? 0);
      const row = withoutNew(old, cut.reduce((sum, entry) => sum + entry.tokens, 0));
      // Sizes are estimates, so only what really came out of this request is kept out of later ones.
      held += contextOf(old) - contextOf(row);
      watched?.({ request, old, row, cut });
      return { row, kicks: cut.length, forget: request.compacted };
    };
  };
}

const pictureCut = (item, model) => (item.pictures ?? []).reduce((sum, size) => (
  sum + Math.max(0, pictureTokens(size, model) - pictureTokens(shrunk(size, SMALL_PICTURE), model))
), 0);

const shortCut = (item) => (item.short >= 0 ? Math.max(0, item.tokens - item.short) : 0);

/**
 * Shortened results, plus the price of being wrong about them. If Claude needs what was cut, it opens the full
 * copy: that takes one more request (reading the conversation again), and then the whole result is saved and read
 * until the next compaction. `reopening` is that cost if it happened once for every shortened result.
 */
function shortening(since) {
  const total = { reopening: 0 };
  const watch = () => {
    let full = 0; // the whole size of the shortened results still in the conversation
    return ({ request, old, row, cut }) => {
      if (request.compacted) full = 0;
      const rates = ratesOf(request);
      if (rates && request.at >= since) {
        // Later reads of a reopened result cost what the cut content really cost on this request.
        const taken = contextOf(request) - contextOf(old);
        const oldRate = taken > 0 ? (dollarsFor(request) - dollarsFor(old)) * 1e6 / taken : rates.read;
        total.reopening += full * oldRate / 1e6;
        const newly = contextOf(old) - contextOf(row);
        const newRate = newly > 0 ? (dollarsFor(old) - dollarsFor(row)) * 1e6 / newly : rates.input;
        for (const { item } of cut) total.reopening += (item.tokens * newRate + contextOf(row) * rates.read) / 1e6;
      }
      full += cut.reduce((sum, { item }) => sum + item.tokens, 0);
    };
  };
  return { follow: cutting(shortCut, watch), total };
}

// What is in a start that the person put there, and so can change. Claude Code's own instructions and tools are
// the rest. A "tools" part with a name lists an MCP server's tools; the one without a name is Claude Code's.
const isSkillOrServer = ({ kind, name }) => kind === 'skills' || kind === 'mcp' || (kind === 'tools' && name !== '');
const isYours = (part) => part.kind === 'rules' || isSkillOrServer(part);

/** How many tokens of a start the wanted parts hold. Sizes are estimates, so never more than the start itself. */
const partTokens = (start, wanted) => Math.min(start.tokens, (start.parts ?? []).filter(wanted).reduce((sum, part) => sum + part.tokens, 0));

/**
 * Main conversations carry a smaller start: `cut` says how many tokens come off it. The start is at the front of
 * every request, also after a compaction, and what comes off is its far end.
 */
function smallerStart(cut) {
  return (session) => {
    if (session[0].side) return null;
    let told = false;
    return (request) => {
      const { start } = request;
      const tokens = start ? cut(start) : 0;
      if (!(tokens > 0)) return {};
      const kicks = told ? 0 : 1;
      told = true;
      return { extra: frontCost(request, start.tokens - tokens) - frontCost(request, start.tokens), kicks };
    };
  };
}

/** After a long pause a new conversation starts: the start, a note, and whatever is new in that request. */
function freshAfterPause(session) {
  if (session[0].side) return null;
  const sizes = session.map(contextOf).filter((size) => size > 0);
  const base = session.find((request) => request.start)?.start.tokens ?? (sizes.length ? Math.min(...sizes) : 0);
  let held = 0;
  return (request, before) => {
    if (request.compacted) held = 0;
    if (!before || request.at - before.at <= PAUSE) return { row: withoutOld(request, held, base), forget: request.compacted };
    // The note is one more request at the end of the old conversation, written while it is still cached.
    const note = sideRequest(before, contextOf(before) - held, NOTE);
    // What came in besides the last answer, which the note stands in for.
    const arriving = Math.max(tokensAdded(request), contextOf(request) - contextOf(before) - before.output);
    const size = base + NOTE + arriving;
    held = contextOf(request) - size; // below zero when the real conversation was smaller than a new one
    return { row: savedAfresh(request, before, size), extra: note, kicks: 1, forget: true };
  };
}

/**
 * Summarise main conversations as soon as they pass `limit`. A compaction you really had is repeated only if this
 * conversation has not been summarised since the one before: otherwise it is already smaller and doesn't need it.
 *
 * `after` is what your own conversations looked like right after compacting: their usual size, and how much of it
 * was still read from the cache (the instructions and tools at the front don't change, so they aren't saved again).
 */
function summariseAt(limit, after) {
  return (session) => {
    if (session[0].side) return null;
    const start = session.find((request) => request.start)?.start.tokens;
    const size = after?.size ?? (start ?? Math.min(...session.map(contextOf))) + ASSUMED_GROWTH;
    if (size > limit - ROOM) return null;
    let held = 0;
    return (request, before) => {
      if (request.compacted && held <= 0) {
        held = 0;
        return { forget: true };
      }
      const earlier = before ? contextOf(before) - held : 0;
      if (earlier > limit) {
        held = contextOf(request) - size;
        const row = resized(request, before, size, size - (after?.cached ?? 0));
        return { row, extra: sideRequest(before, earlier, SUMMARY), kicks: 1, forget: true };
      }
      if (request.compacted) {
        // Skipped: this conversation carries on. Your real summary isn't among the listed requests, but the ones
        // made here are charged, so the one that now never happens is taken off at the same price.
        const spared = sideRequest(before, contextOf(before), SUMMARY);
        // After a break longer than the cache lives, the whole conversation is saved again.
        const arriving = before.output + tokensAdded(request);
        const now = earlier + arriving;
        held = contextOf(request) - now;
        const cold = request.at - before.at > (before.write1h > 0 ? PAUSE : 5 * 60 * 1000);
        return { row: resized(request, before, now, cold ? now : arriving), extra: -spared };
      }
      return { row: withoutOld(request, held, size) };
    };
  };
}

// ---------------------------------------------------------------- the replay

/** Older logs keep a session's subagents in the same file. Each has its own cache, so they are followed apart. */
function groupByConversation(requests) {
  const sessions = new Map();
  for (const request of requests) {
    const key = `${request.side ? 'side' : 'main'} ${request.session}`;
    if (!sessions.has(key)) sessions.set(key, []);
    sessions.get(key).push(request);
  }
  for (const session of sessions.values()) session.sort((a, b) => a.at - b.at);
  return [...sessions.values()];
}

/** Follows every conversation with one change. Requests before `since` only build up state: they cost nothing. */
function replay(sessions, since, follow) {
  let after = 0;
  let changes = 0;
  for (const session of sessions) {
    const step = follow(session) ?? (() => ({}));
    let before = null;
    let waiting = 0; // changes made before the period that still shape what is sent inside it
    for (const request of session) {
      if (request.previous) before = request.previous; // this file carries on from another one
      const { row = request, extra = 0, kicks = 0, forget = false } = step(request, before);
      waiting = (forget ? 0 : waiting) + kicks;
      if (request.at >= since) {
        changes += waiting;
        waiting = 0;
        const cost = costOfRequest(row);
        if (cost) after += cost.total + extra;
      }
      before = request;
    }
  }
  return { after, changes };
}

const median = (numbers) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  return Math.round((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2);
};

/** The usual size right after your own compactions, and how much of it was cached. Null when there were none. */
function afterCompaction(requests) {
  const rows = requests.filter((request) => request.compacted && !request.side && contextOf(request) > 0);
  if (!rows.length) return null;
  const sizes = rows.map(contextOf);
  const size = median(sizes);
  const cached = Math.min(size, median(rows.map((request) => request.read)));
  return { size, cached, smallest: Math.min(...sizes), largest: Math.max(...sizes) };
}

/** What each main conversation in the period started with, or nothing for one whose first request isn't logged. */
function startsInPeriod(sessions, since) {
  return sessions
    .filter((session) => !session[0].side && session.some((request) => request.at >= since))
    .map((session) => session.find((request) => request.at >= since && request.start)?.start);
}

/** What a 25,000-token start asks of this person: how much of theirs is theirs to cut, and whether that is enough. */
function reach(starts) {
  const lost = 'What is cut wouldn\'t be there when wanted.';
  const known = starts.filter((start) => start?.parts?.length);
  if (!known.length) return `${lost} These logs don't itemise the start, so whether you can get down to ${comma(SMALL_START)} tokens isn't known.`;
  const size = median(known.map((start) => start.tokens));
  const yours = median(known.map((start) => partTokens(start, isYours)));
  const rest = size - yours;
  if (size <= SMALL_START) return `A typical conversation of yours already starts at about ${comma(size)} tokens, so only the bigger ones change. ${lost}`;
  const split = `of the ${comma(size)} tokens a typical conversation of yours starts with, about ${comma(yours)} are yours to change (skills, rules files and MCP servers) and ${comma(rest)} are Claude Code's own or not itemised`;
  if (rest > SMALL_START) return `${comma(SMALL_START)} is out of reach by trimming what is yours: ${split}. Read this as what a smaller start would be worth, not as something those changes can get you.`;
  return `${split[0].toUpperCase()}${split.slice(1)}, so getting to ${comma(SMALL_START)} means cutting about ${comma(size - SMALL_START)} of yours. ${lost}`;
}

/** When to stop trusting the shortened copies, in words. `gain` and `reopening` are both dollars. */
function breakEven(gain, reopening) {
  if (!(gain > 0 && reopening > 0)) return 'Opening a full copy again costs the same as before, and isn\'t counted here.';
  const percent = Math.round(Math.min(1, gain / reopening) * 100);
  return `If Claude had to open the full copy again for ${percent < 1 ? 'even 1%' : `about ${percent}%`} of the shortened results, the gain would be gone.`;
}

/**
 * Replays `requests` with one change at a time. `dollars` is what the priced requests from `since` on cost, one by
 * one as the logs list them. It leaves out what Claude Code only reports as a session total, such as the cost of
 * writing your real summaries, so it can be lower than the bill's total.
 */
export function simulate(requests, { since = -Infinity } = {}) {
  const sessions = groupByConversation(requests);
  const dollars = requests.filter((request) => request.at >= since).reduce((sum, request) => sum + dollarsFor(request), 0);
  const usual = afterCompaction(requests);
  const scenarios = [];

  const attempt = (id, title, what, caveat, follow) => {
    const { after, changes } = replay(sessions, since, follow);
    if (!changes || !dollars) return; // a change that never applied has nothing to say
    const difference = dollars - after;
    const note = typeof caveat === 'function' ? caveat(difference) : caveat;
    scenarios.push({ id, title, what, catch: note, changes, dollars, after, difference, share: difference / dollars });
  };

  const starts = startsInPeriod(sessions, since);
  const lean = starts.filter(Boolean).map((start) => partTokens(start, isSkillOrServer)).filter((tokens) => tokens > 0);
  attempt('lean', 'Start without the skill and MCP lists',
    `Main conversations start without the skills list, the MCP servers' instructions and the names of their tools${lean.length ? `, about ${comma(median(lean))} tokens in a typical one` : ''}.`,
    'This is everything those hold, so it is the most a diet could take off; whatever you still use would stay. Their sizes are estimates of what the logs itemise.',
    smallerStart((start) => partTokens(start, isSkillOrServer)));

  attempt('start', 'Start each conversation smaller',
    `Every main conversation starts with at most ${comma(SMALL_START)} tokens of instructions and tool lists.`,
    reach(starts),
    smallerStart((start) => start.tokens - SMALL_START));

  attempt('pictures', 'Send smaller pictures',
    `Each picture is at most ${comma(SMALL_PICTURE)} pixels on its long edge.`,
    'Small print in a screenshot may become unreadable. Taking a second picture to read it isn\'t counted.',
    cutting(pictureCut));

  const short = shortening(since);
  attempt('compress', 'Shorten very large results',
    'Very large results are shortened before they reach the conversation, and a full copy is kept on this computer.',
    (gain) => `Claude sees less of each of these results. ${breakEven(gain, short.total.reopening)}`,
    short.follow);

  attempt('fresh', 'New conversation after a long pause',
    `After more than an hour away, you start a new conversation with a ${comma(NOTE)}-token note on where you were.`,
    'This assumes the old conversation wasn\'t needed again. Anything Claude would have to look up a second time isn\'t counted.',
    freshAfterPause);

  const downTo = usual ? `about ${comma(usual.size)} tokens, your usual size after compacting` : `${comma(ASSUMED_GROWTH)} tokens more than it started with, an assumed size`;
  // These results depend heavily on how much a summary keeps, so that is said beside them.
  const swing = usual
    ? `yours left between ${comma(usual.smallest)} and ${comma(usual.largest)} tokens`
    : 'here that size is assumed';
  for (const limit of LIMITS) {
    attempt(`compact-${limit / 1000}`, `Compact at ${comma(limit)} tokens`,
      `A main conversation is summarised once it passes ${comma(limit)} tokens, down to ${downTo}.`,
      `What a summary loses, and reading files again afterwards, isn't counted, and your own compactions are repeated only where these hadn't already made the conversation smaller. The result swings widely with how much a summary keeps: ${swing}.`,
      summariseAt(limit, usual));
  }

  return { dollars, scenarios };
}

/** Reads this computer's Claude Code logs and replays the last `days` days of them. */
export async function makeSimulation({ days = 30, now = Date.now(), env = process.env } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('The number of days must be a whole number from 1 to 365.');
  const none = `I couldn't find any Claude Code sessions from the last ${days === 1 ? 'day' : `${days} days`}.`;
  const folders = logFolders(env);
  if (!folders.length) throw new Error(`${none} There is no Claude Code log folder on this computer.`);

  // A conversation that began before the period is followed from earlier, so it arrives at the right size.
  const since = now - days * DAY;
  const { requests, unreadable, missingFiles } = await readLogs({ folders, since: since - days * DAY, until: now, replay: true });
  const inPeriod = requests.filter((request) => request.at >= since);
  if (!inPeriod.length) throw new Error(none);
  const times = inPeriod.map((request) => request.at);

  return {
    job: 'shrink', kind: 'simulate', status: 'done', days, pricesReadOn: PRICES_READ_ON,
    from: times.reduce((a, b) => Math.min(a, b)), to: times.reduce((a, b) => Math.max(a, b)), requests: inPeriod.length,
    ...simulate(requests, { since }),
    skipped: { files: missingFiles, lines: unreadable },
  };
}
