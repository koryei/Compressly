// The AI bill: what your Claude Code sessions cost at list prices, and where money went to waste.
// It only reads logs on this computer. It needs no key and sends nothing anywhere.
import { logFolders, readLogs } from './logs.js';
import { readOthers } from './others.js';
import { analyse, compare } from './waste.js';
import { PRICES_READ_ON } from './prices.js';
import { firstSteps } from './steps.js';

const DAY = 24 * 60 * 60 * 1000;

/** The one check of a period, so the bill and the other screens refuse the same numbers in the same words. */
export function checkDays(days) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('The number of days must be a whole number from 1 to 365.');
}

export async function makeBill({ days = 30, now = Date.now(), env = process.env } = {}) {
  checkDays(days);
  const none = `I couldn't find any Claude Code sessions from the last ${days === 1 ? 'day' : `${days} days`}.`;
  const folders = logFolders(env);
  if (!folders.length) throw new Error(`${none} There is no Claude Code log folder on this computer.`);

  // Logs are slow to read, so both periods are read in one go and split by time afterwards.
  const start = now - days * DAY;
  // charsPerToken and ratioMeasured come from the log reader: how many characters of text this person's own
  // conversations spend on a token, and whether there were enough of them to measure it at all.
  const { requests, records, unreadable, missingFiles, charsPerToken, ratioMeasured } = await readLogs({ folders, since: start - days * DAY, until: now });
  if (!requests.some((request) => request.at >= start)) throw new Error(none);

  const report = analyse(requests, { since: start, records });
  const earlier = analyse(requests.filter((request) => request.at < start), {
    since: start - days * DAY, records: records.filter((record) => record.at < start),
  });
  let before = compare(report, earlier);
  // An empty earlier period often means the logs are gone, not that no work was done.
  if (!before.enough && earlier.activeDays < 3) before = { ...before, reason: `${before.reason} Claude Code deletes old logs after a while (30 days unless you change it).` };
  const others = await readOthers({ since: start, until: now, env });
  return {
    job: 'shrink', kind: 'bill', status: 'done', days, pricesReadOn: PRICES_READ_ON, ...report, steps: firstSteps(report),
    charsPerToken, ratioMeasured, before, others, skipped: { files: missingFiles, lines: unreadable },
  };
}

/** Most-read files in one project over the last `days` days, dearest first. Never throws when logs are missing. */
export async function hotFilesForProject(projectRoot, { days = 30, now = Date.now(), env = process.env } = {}) {
  if (!projectRoot) return [];
  try {
    const folders = logFolders(env);
    if (!folders.length) return [];
    const since = now - days * DAY;
    const { requests } = await readLogs({ folders, since, until: now, projectRoot });
    return requests.length ? analyse(requests, { since }).files : [];
  } catch {
    return [];
  }
}
