// A second opinion on an answer. Snap is SubQ's small, quick model: it doesn't write, it only gives the chance that
// something is true. It sees one claim and the lines around its quotes, never the rest, so it can't be talked into it.
// Measured on 30 claims from two real answers: it backed 28, and none of the same claims paired with the wrong quotes.

const AROUND = 20; // lines shown above and below each quote
const AT_ONCE = 8;
const QUESTION = {
  proved: {
    type: 'noul', instructions: 'Do the excerpts show that this statement is true?',
    criteria: { true: 'The excerpts together show the statement is right', false: 'The excerpts contradict it, are about something else, or do not settle it' },
  },
};

/** Returns the chance that each claim is proved by its own quotes, or null where Snap gave no answer. */
export async function secondOpinion(provider, claims, signal) {
  const chances = claims.map(() => null);
  if (provider.id !== 'savant') return chances; // only SubQ has Snap
  const ask = async ({ statement, excerpts }) => {
    const response = await fetch(`${provider.baseUrl}/systemone`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${provider.key}` },
      body: JSON.stringify({ model: 'subq-snap-1.3', state: { statement, excerpts }, questions: QUESTION }),
    });
    const chance = response.ok ? (await response.json()).answers?.proved?.noul : null;
    return typeof chance === 'number' ? chance : null;
  };
  const rest = claims.entries();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    // A second opinion is a bonus, so a failed one is simply missing.
    for (const [i, claim] of rest) chances[i] = await ask(claim).catch(() => null);
  }));
  return chances;
}

/** The lines around one place in a file. */
export const excerpt = (path, text, line) => ({ path, text: text.split('\n').slice(Math.max(0, line - 1 - AROUND), line + AROUND).join('\n') });
