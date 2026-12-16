// Talks to Savant, or to any other provider that speaks the same common format.
import { Pace } from './pace.js';

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

const WAITS = [5000, 15_000, 30_000, 60_000, 60_000]; // how long to pause before each new try

// Savant's limits are 5M tokens a minute and 5M being worked on. Staying a little under leaves room for a count
// that was slightly low. Every run in this window shares them, because the provider counts them together.
const savantPace = new Pace({ perMinute: 4_700_000, atOnce: 4_700_000, requests: 10 });
const noWait = { take: async () => () => {}, full() {} }; // other providers have their own limits, which we don't know

const headers = (provider) => ({ 'content-type': 'application/json', ...(provider.key && { authorization: `Bearer ${provider.key}` }) });

function explain(status, provider) {
  if (status === 401 || status === 403) return `${provider.label} didn't accept that key. Check it and connect again.`;
  if (status === 402) return `Your ${provider.label} account is out of credit.`;
  if (status === 404) return `${provider.label} wasn't found at ${provider.baseUrl}. Check the address and model name.`;
  if (status === 413) return 'This project is too big for that model.';
  if (status === 429) return `${provider.label} is busy or you hit its limit. Wait a minute and try again.`;
  return `${provider.label} had a problem (error ${status}). Try again in a minute.`;
}

// A problem that may be gone on the next try, unlike a refused key or an empty account.
const passing = (message, cause) => Object.assign(new Error(message, { cause }), { passing: true });

async function reach(url, options, provider) {
  try {
    return await fetch(url, { redirect: 'error', ...options }); // never follow a redirect with the key attached
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    throw passing(`Can't reach ${provider.label}. Check your internet connection and the address.`, error);
  }
}

/** Confirms the key works by listing models, which costs nothing. */
export async function testProvider(provider) {
  const response = await reach(`${provider.baseUrl}/models`, { headers: headers(provider), signal: AbortSignal.timeout(20_000) }, provider);
  await response.body?.cancel();
  // Some custom providers don't offer a model list, so only a refused key counts as a failure for them.
  const bad = provider.id === 'savant' ? !response.ok : [401, 403].includes(response.status);
  if (bad) throw new Error(explain(response.status, provider));
}

const dropped = (provider, cause) => passing(`The connection to ${provider.label} dropped before it finished.`, cause);
const QUIET = 10 * 60_000; // Savant sends a sign of life every few seconds, so ten silent minutes means it's gone

/** Passes pieces through, and gives up if nothing at all arrives for too long. */
async function* untilQuiet(body, provider, signal, limit = QUIET) {
  const pieces = body[Symbol.asyncIterator]();
  try {
    while (true) {
      let timer;
      const silence = new Promise((_, reject) => { timer = setTimeout(() => reject(passing(`${provider.label} went quiet for ten minutes. Try again.`)), limit); });
      const { done, value } = await Promise.race([pieces.next().catch((error) => { throw signal?.aborted ? signal.reason : dropped(provider, error); }), silence]).finally(() => clearTimeout(timer));
      if (done) return;
      yield value;
    }
  } finally {
    pieces.return?.().catch(() => {}); // closes the connection when we stop early
  }
}

/** Reads why a request was refused. Only the short code is used, never the provider's own text. */
async function refusal(response) {
  const text = await response.text().catch(() => '');
  try { return JSON.parse(text).error?.code || ''; } catch { return ''; }
}

/** Sends one request and hands over the answer piece by piece as it arrives. */
export async function* stream(provider, messages, options = {}) {
  const pace = options.pace || (provider.id === 'savant' ? savantPace : noWait);
  let end = () => {};
  try {
    yield* answer(provider, messages, options, async () => { end(); end = await pace.take(options.tokens || 0, options.signal); }, pace);
  } finally { end(); }
}

async function* answer(provider, messages, { signal, onUsage, onThinking, onSent, cacheKey }, room, pace) {
  const body = { model: provider.model, messages, stream: true, stream_options: { include_usage: true } };
  if (provider.id === 'savant') {
    // Savant always thinks before it answers. "low" is the least it allows, and the fastest.
    body.reasoning_effort = provider.effort || 'low';
    // Sends later looks at the same project to where it is already loaded, so it isn't read from scratch.
    if (cacheKey) body.prompt_cache_key = cacheKey;
  }
  let response;
  for (let attempt = 0; ; attempt++) {
    await room();
    onSent?.();
    response = await reach(`${provider.baseUrl}/chat/completions`, { method: 'POST', headers: headers(provider), body: JSON.stringify(body), signal }, provider);
    if (response.ok) break;
    const code = await refusal(response);
    // Limits are counted per minute, so it's worth waiting a few minutes before giving up.
    const busy = response.status === 429 || response.status >= 500;
    if (!busy) throw new Error(explain(response.status, provider));
    if (attempt === WAITS.length) throw passing(explain(response.status, provider));
    // A full minute is worth waiting out exactly. A busy model gives no time, so each wait is longer than the last.
    if (code === 'rate_limit_exceeded' && pace !== noWait) pace.full();
    else await wait(WAITS[attempt] * (0.8 + Math.random() * 0.4), signal);
  }
  const decoder = new TextDecoder();
  let buffer = '';
  let ended = '';
  let whole = false; // the provider has said the answer is whole, so the rest of the connection doesn't matter
  for await (const chunk of untilQuiet(response.body, provider, signal)) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') { ended ||= 'stop'; whole = true; continue; }
      let event;
      try { event = JSON.parse(data); } catch { continue; } // one garbled line shouldn't throw away a whole run
      if (event.error) throw passing(`${provider.label} stopped early. Try again.`);
      if (event.usage) onUsage?.(event.usage);
      const choice = event.choices?.[0];
      // Savant keeps its thinking private and sends empty markers, which still show that it's working.
      if (choice?.delta && 'reasoning' in choice.delta) onThinking?.();
      if (choice?.finish_reason) ended = choice.finish_reason;
      if (choice?.delta?.content) yield choice.delta.content;
    }
    if (whole) break;
  }
  if (!ended) throw dropped(provider);
  if (ended === 'length') throw new Error(`${provider.label} ran out of room before it finished. Everything above is still good; run it again for more.`);
}

/** Turns streamed text into one object per finished line. Lines that aren't valid are counted, not hidden. */
export async function* jsonLines(pieces, onBad) {
  let buffer = '';
  const read = (line) => {
    const text = line.trim();
    if (!text || text.startsWith('```')) return null;
    try { return JSON.parse(text); } catch { onBad?.(text); return null; }
  };
  for await (const piece of pieces) {
    buffer += piece;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) { const value = read(line); if (value) yield value; }
  }
  const last = read(buffer);
  if (last) yield last;
}

export function costOf(usage, price) {
  if (!usage || !price) return null;
  const cached = usage.prompt_tokens_details?.cached_tokens || 0;
  return ((usage.prompt_tokens - cached) * price.input + cached * price.cached + usage.completion_tokens * price.output) / 1e6;
}
