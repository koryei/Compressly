// What each model costs at API list prices, so the bill comes from the run's own token counts.
// A model that isn't listed here is left unpriced. A guessed price would be an invented figure.
export const PRICES_READ_ON = '2026-12-21'; // from platform.claude.com/docs/en/about-claude/pricing

/** Dollars per million tokens. */
const row = (input, write5m, write1h, read, output) => Object.freeze({ input, write5m, write1h, read, output });

const HAIKU_STEP = 100_000; // Haiku 5.5 charges more for the whole request once its prompt is longer than this
const HAIKU_SHORT = row(0.10, 0.125, 0.20, 0.01, 0.50);
const HAIKU_LONG = row(0.50, 0.625, 1, 0.05, 2.50);

const PRICES = new Map();
const price = (names, prices) => { for (const name of names) PRICES.set(`claude-${name}`, prices); };
price(['fable-5-2', 'mythos-5-2'], row(8, 10, 16, 0.20, 40));
price(['fable-5-1', 'mythos-5-1'], row(10, 12.50, 20, 0.25, 50));
price(['fable-5', 'mythos-5'], row(10, 12.50, 20, 1, 50));
price(['opus-5-6', 'opus-5-5'], row(4, 5, 8, 0.20, 20));
price(['opus-5', 'opus-4-8', 'opus-4-7', 'opus-4-6', 'opus-4-5'], row(5, 6.25, 10, 0.50, 25));
price(['sonnet-5-6', 'sonnet-5-5'], row(2, 2.50, 4, 0.10, 10));
price(['sonnet-5'], row(2, 2.50, 4, 0.20, 10));
price(['sonnet-4-6', 'sonnet-4-5'], row(3, 3.75, 6, 0.30, 15));
price(['sonnet-4'], row(3, 3.75, 6, 0.30, 15));
price(['opus-4-1', 'opus-4'], row(15, 18.75, 30, 1.50, 75));
price(['haiku-5-5'], HAIKU_SHORT);
price(['haiku-4-5'], row(1, 1.25, 2, 0.10, 5));

/** The model's own name, without the release date or the long-context mark that some logs add. */
export const plainModel = (model) => String(model).replace(/\[1m\]$/, '').replace(/-\d{8}$/, '');

/** The list price for a model, given how long the prompt was, or null when we don't know it. */
export function priceOf(model, promptTokens) {
  const prices = PRICES.get(plainModel(model));
  if (!prices) return null;
  return prices === HAIKU_SHORT && promptTokens > HAIKU_STEP ? HAIKU_LONG : prices;
}

/** The prices that apply to one request, including where it ran. Fast mode has its own prices, which aren't in this table. */
export function ratesOf(request) {
  if (request.fast) return null;
  const prices = priceOf(request.model, request.input + request.write5m + request.write1h + request.read);
  if (!prices || request.geo !== 'us') return prices;
  return Object.fromEntries(Object.entries(prices).map(([part, dollars]) => [part, dollars * 1.1]));
}

export function costOfRequest(request) {
  const rates = ratesOf(request);
  if (!rates) return null;
  const input = request.input * rates.input / 1e6;
  const write = (request.write5m * rates.write5m + request.write1h * rates.write1h) / 1e6;
  const read = request.read * rates.read / 1e6;
  const output = request.output * rates.output / 1e6;
  return { input, write, read, output, total: input + write + read + output };
}
