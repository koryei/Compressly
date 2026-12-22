// The AI bill: what your Claude Code sessions cost at list prices, and where money went to waste.
// It only reads logs on this computer. It needs no key and sends nothing anywhere.
import { logFolders, readLogs } from './logs.js';
import { readOthers } from './others.js';
import { analyse, compare } from './waste.js';
import { PRICES_READ_ON } from './prices.js';

const DAY = 24 * 60 * 60 * 1000;

export async function makeBill({ days = 30, now = Date.now(), env = process.env } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('The number of days must be a whole number from 1 to 365.');
  const none = `I couldn't find any Claude Code sessions from the last ${days === 1 ? 'day' : `${days} days`}.`;
  const folders = logFolders(env);
  if (!folders.length) throw new Error(`${none} There is no Claude Code log folder on this computer.`);

  // Logs are slow to read, so both periods are read in one go and split by time afterwards.
  const start = now - days * DAY;
  const { requests, records, unreadable, missingFiles } = await readLogs({ folders, since: start - days * DAY, until: now });
  if (!requests.some((request) => request.at >= start)) throw new Error(none);

  const report = analyse(requests, { since: start, records });
  const earlier = analyse(requests.filter((request) => request.at < start), {
    since: start - days * DAY, records: records.filter((record) => record.at < start),
  });
  let before = compare(report, earlier);
  // An empty earlier period often means the logs are gone, not that no work was done.
  if (!before.enough && earlier.activeDays < 3) before = { ...before, reason: `${before.reason} Claude Code deletes old logs after a while (30 days unless you change it).` };
  const others = await readOthers({ since: start, until: now, env });
  return { job: 'shrink', kind: 'bill', status: 'done', days, pricesReadOn: PRICES_READ_ON, ...report, before, others, skipped: { files: missingFiles, lines: unreadable } };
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

const WIDTH = 78;
const PARTS = [
  ['read', 'Reading the conversation again'],
  ['write', 'Saving new content to reuse later'],
  ['output', "The model's replies and thinking"],
  ['input', 'Other text sent to the model'],
  ['unlisted', 'Calls Claude Code logs only as a total'],
];

/** Something above zero is never shown as nothing. */
const money = (dollars) => (dollars > 0 && dollars < 0.01 ? '<$0.01' : `$${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const percent = (share) => (share > 0 && share < 0.01 ? '<1%' : `${Math.round((share || 0) * 100)}%`);
const count = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const dayName = (text) => day(`${text}T12:00:00`);
const day = (at) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Folder and model names come from the logs, so they are kept to one line of a sensible length. */
const name = (text) => {
  const flat = String(text).replace(/\s+/g, ' ').trim() || '(unknown)';
  return flat.length > 48 ? `${flat.slice(0, 47)}…` : flat;
};

/** Keeps the filename intact when a path is long, trimming from the middle instead. */
const filePath = (text) => {
  const flat = String(text).replace(/\s+/g, ' ').trim() || '(unknown)';
  if (flat.length <= 48) return flat;
  const slash = flat.lastIndexOf('/');
  const tail = slash > 0 && flat.length - slash <= 38 ? flat.slice(slash) : flat.slice(-29);
  return `${flat.slice(0, 47 - tail.length)}…${tail}`;
};

/** Breaks a sentence into lines that fit the screen. */
function wrap(text, indent = '') {
  const rows = [];
  let row = '';
  for (const word of text.split(' ')) {
    if (row && indent.length + row.length + 1 + word.length > WIDTH) {
      rows.push(indent + row);
      row = word;
    } else row = row ? `${row} ${word}` : word;
  }
  return [...rows, indent + row];
}

const amountRow = (label, dollars, share) => `  ${label.padEnd(50)} ${money(dollars).padStart(11)}${share === undefined ? '' : `  ${percent(share).padStart(4)}`}`;

export function describeBill(bill, paint) {
  const heading = (text) => ['', paint.star(text)];
  const finding = (entry, amount) => [
    '',
    ...wrap(entry.title, '  '),
    `    ${amount}`,
    ...wrap(entry.why, '    ').map(paint.quiet),
    ...wrap(`Fix: ${entry.fix}`, '    '),
  ];
  const rows = [
    paint.star(`Your Claude Code bill: ${money(bill.dollars)} at API list prices`),
    `Last ${bill.days === 1 ? 'day' : `${bill.days} days`}: ${count(bill.requests, 'request')} in ${count(bill.sessions, 'session')}, ${day(bill.from)} to ${day(bill.to)}.`,
    '',
    ...wrap("On a Pro, Max or Ultra plan this isn't what you paid, but the same waste uses up your limits."),
  ];

  rows.push(...heading('Where it went'));
  for (const [part, label] of PARTS) if (bill.parts[part] || part !== 'unlisted') rows.push(amountRow(label, bill.parts[part], bill.dollars ? bill.parts[part] / bill.dollars : 0));

  const measured = bill.waste.filter((entry) => entry.kind === 'measured');
  rows.push(...heading('Money spent redoing work (measured)'));
  if (!measured.length) rows.push(...wrap(bill.unpriced.requests ? 'I found none in the requests I could price.' : 'Good news: I found none in this period.', '  '));
  else {
    rows.push(amountRow('Total', bill.redone, bill.redoneShare));
    for (const entry of measured) rows.push(...finding(entry, `${money(entry.dollars)} (${percent(entry.share)} of the bill), ${count(entry.count, 'time')}`));
  }

  const ceilings = bill.waste.filter((entry) => entry.kind === 'ceiling');
  if (ceilings.length) {
    rows.push(...heading('Rough upper limits for each habit'));
    rows.push(...wrap("Each is the most that habit is likely to have cost, not a promised saving. They overlap, so don't add them up.", '  '));
    for (const entry of ceilings) rows.push(...finding(entry, `Up to ${money(entry.dollars)} (${percent(entry.share)} of the bill)`));
  }

  for (const [title, list, key] of [['Top projects', bill.projects, 'project'], ['Top models', bill.models, 'model']]) {
    if (!list.length) continue;
    rows.push(...heading(title), ...list.slice(0, 5).map((item) => amountRow(name(item[key]), item.dollars)));
  }

  if (bill.files?.length) {
    const manyProjects = new Set(bill.files.map((item) => item.project)).size > 1;
    rows.push(...heading('Most-read files (rough upper limits)'));
    for (const item of bill.files.slice(0, 8)) {
      const shown = manyProjects && item.project ? `${item.project}/${item.path}` : item.path;
      const amount = item.dollars > 0 || !bill.unpriced.requests ? amountRow(filePath(shown), item.dollars) : `  ${filePath(shown).padEnd(50)} ${'no price'.padStart(11)}`;
      rows.push(amount, ...wrap(`${count(item.reads, 'read')}, ~${count(item.tokens, 'token')}.`, '    ').map(paint.quiet));
    }
    rows.push(...wrap('Based on Read calls and single-file shell reads inside each project. Each amount is a rough upper limit (saving the file, then reading it again until a compaction), not a promised saving. Run compressly shrink in a project to tighten its most-read code files first.', '  '));
  }

  rows.push(...heading('Compared with the period before'));
  if (bill.before.enough) {
    const [perDay, redone] = [bill.before.dollarsPerActiveDay, bill.before.redoneShare];
    rows.push(
      `  Cost per day of AI work: ${money(perDay[0])} before, ${money(perDay[1])} now.`,
      `  Share spent redoing work: ${percent(redone[0])} before, ${percent(redone[1])} now.`,
      ...wrap('Your work differs from week to week, so this shows a change, not its cause.', '  '),
    );
  } else rows.push(...wrap(bill.before.reason, '  '));

  if (bill.unpriced.requests) {
    rows.push(...heading('Not priced'));
    rows.push(...wrap(`${count(bill.unpriced.requests, 'request')} had no list price I can use (fast mode, for one). Only Claude Code's own total, where there is one, may include ${bill.unpriced.requests === 1 ? 'it' : 'them'}.`, '  '));
    rows.push(...wrap(`Models involved: ${bill.unpriced.models.map(name).join(', ')}`, '  '));
  }

  if (bill.others?.tools.length) {
    rows.push(...heading('Your other AI tools, as counted by T3 Code'));
    for (const { tool, dollars, tokens, requests, unpriced } of bill.others.tools) {
      rows.push(unpriced === requests ? `  ${name(tool).padEnd(50)} ${'no price'.padStart(11)}` : amountRow(name(tool), dollars));
      rows.push(...wrap(`${count(requests, 'request')}, ${count(tokens, 'token')}.${unpriced && unpriced < requests ? ` ${count(unpriced, 'request')} had no price, so the real cost is higher.` : ''}`, '    ').map(paint.quiet));
    }
    rows.push(...wrap(`${dayName(bill.others.from)} to ${dayName(bill.others.to)}. This is not part of the total above, and I can't check it for waste. For more days, or newer numbers, open T3 Code's Usage page, choose the period, then run this again.`, '  '));
  }

  if (bill.skipped.files || bill.skipped.lines) rows.push('', ...wrap(`This bill is incomplete: ${count(bill.skipped.files, 'log file')} and ${count(bill.skipped.lines, 'line')} couldn't be read.`));
  rows.push('', paint.quiet(`List prices read on ${bill.pricesReadOn}. Your logs stay on this computer.`));
  return rows.join('\n');
}
