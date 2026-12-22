// The "AI bill" tab under Shrink: where the money went in Claude Code, and what to change.
// It only draws what it is handed. Project and model names come from files, so every word is escaped.
import { number } from './pixels.js';

export const CHOICES = [7, 30];
// Below this the total is written out in full. Whole dollars in big pixels would hide too much of a small bill.
const PIXELS_FROM = 10;
const DOLLAR_SIGN = ['00100', '01111', '10100', '01110', '00101', '11110', '00100'];
const PARTS = [
  ['read', 'Reading the conversation again'],
  ['write', 'Saving new content'],
  ['output', 'The answers the AI wrote'],
  ['input', 'Text sent without saving'],
  ['unlisted', 'Calls Claude Code logs only as a total'],
];

/** Anything above nothing never shows as $0.00. */
export function money(dollars) {
  if (dollars > 0 && dollars < 0.01) return '<$0.01';
  return `$${dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function percent(share) {
  if (share > 0 && share < 0.01) return '<1%';
  return `${Math.round(share * 100)}%`;
}

const day = (at) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const times = (n) => `${n.toLocaleString('en-US')} request${n === 1 ? '' : 's'}`;
const reads = (n) => `${n.toLocaleString('en-US')} read${n === 1 ? '' : 's'}`;

function chooser({ days, reading }, label) {
  const choice = (value) => `<label><input type="radio" name="billdays" value="${value}" data-keep="days-${value}" ${days === value ? 'checked' : ''}>Last ${value} days</label>`;
  // The button stays focusable while reading, so the keyboard doesn't lose its place.
  return `<div class="row"><fieldset class="days"><legend class="sr">How far back</legend>${CHOICES.map(choice).join('')}</fieldset>
    <button class="main" data-act="readbill" data-keep="readbill" ${reading ? 'aria-busy="true" aria-disabled="true"' : ''}>${reading ? 'Reading your logs' : label}</button></div>`;
}

function intro(view, esc) {
  return `<h1>AI bill</h1>
    <p class="lead">See where your AI coding money went, and what you can change.</p>
    <p class="lead">It reads this computer's Claude Code logs, and T3 Code's usage summary if you have one. It keeps numbers and never the text, and sends nothing anywhere.</p>
    ${chooser(view, 'Read my bill')}
    ${view.error ? `<p class="warnline">${esc(view.error)}</p>` : ''}`;
}

function total(bill) {
  const amount = !bill.dollars || bill.dollars < PIXELS_FROM
    ? `<p class="big">${money(bill.dollars)}</p>`
    : `<div class="big pixels" role="img" aria-label="${money(bill.dollars)}"><canvas data-sign></canvas><canvas data-total></canvas></div>`;
  return `<header class="sum">${amount}<p>for Claude Code at API list prices, last ${bill.days} days</p>
    <p class="note">${day(bill.from)} to ${day(bill.to)}</p>
    <p class="note">On a plan this isn't what you paid, but the same waste uses up your limits.</p></header>`;
}

function split(bill) {
  const parts = PARTS.map(([id, name]) => ({ id, name, dollars: bill.parts[id] })).filter((part) => part.dollars > 0);
  return `<section><h2>Where it went</h2>
    <div class="stack" aria-hidden="true">${parts.map((part) => `<i class="${part.id}" data-grow="${(part.dollars / bill.dollars) * 100}"></i>`).join('')}</div>
    <ul class="legend">${parts.map((part) => `<li><i class="${part.id}" aria-hidden="true"></i><span>${part.name}</span><data>${money(part.dollars)}</data><data>${percent(part.dollars / bill.dollars)}</data></li>`).join('')}</ul></section>`;
}

const finding = (entry, esc, upTo) => `<li><p class="amount">${upTo ? '<small>up to</small> ' : ''}${money(entry.dollars)}</p>
  <div><h3>${esc(entry.title)}</h3><p>${esc(entry.why)}</p><p class="fix"><strong>What to do:</strong> ${esc(entry.fix)}</p></div></li>`;

function waste(bill, esc) {
  const of = (kind) => bill.waste.filter((entry) => entry.kind === kind);
  const measured = of('measured');
  const ceilings = of('ceiling');
  return `<section><h2>Money spent redoing work</h2>
    ${measured.length ? `<p class="note">${money(bill.redone)} in total, ${percent(bill.redoneShare)} of the bill. This paid for work you had already paid for once.</p>
    <ul class="findings measured">${measured.map((entry) => finding(entry, esc, false)).join('')}</ul>` : `<p class="note">None found${bill.unpriced.requests ? ' in the requests that have a price here' : ' in these logs'}.</p>`}</section>
    ${ceilings.length ? `<section><h2>Rough upper limits for each habit</h2>
    <p class="note">Each is the most that habit is likely to have cost, not a promised saving. They overlap, so don't add them up.</p>
    <ul class="findings ceilings">${ceilings.map((entry) => finding(entry, esc, true)).join('')}</ul></section>` : ''}`;
}

function top(title, entries, name, esc) {
  if (!entries.length) return '';
  const rows = entries.slice(0, 5).map((entry) => `<li><span>${esc(name(entry) || 'Unknown folder')}</span><data>${money(entry.dollars)}</data></li>`);
  const rest = entries.length - rows.length;
  return `<section><h2>${title}</h2><ul class="top5">${rows.join('')}</ul>${rest > 0 ? `<p class="note">And ${rest} more.</p>` : ''}</section>`;
}

function change(bill, esc) {
  const { enough, reason, dollarsPerActiveDay: cost, redoneShare: redone } = bill.before;
  const body = enough
    ? `<ul class="top5"><li><span>Cost per day of AI work</span><data>${money(cost[0])} before, ${money(cost[1])} now</data></li>
      <li><span>Share spent redoing work</span><data>${percent(redone[0])} before, ${percent(redone[1])} now</data></li></ul>
      <p class="note">This shows what changed. It doesn't show why, and your work differs from one period to the next.</p>`
    : `<p class="note">${esc(reason)}</p>`;
  return `<section><h2>Compared with the ${bill.days} days before</h2>${body}</section>`;
}

/** Tools other than Claude Code. T3 Code counted these, over its own days, so they stay out of the total. */
function otherTools({ others }, esc) {
  if (!others?.tools.length) return '';
  const rows = others.tools.map(({ tool, dollars, tokens, requests, unpriced }) => `<li><span>${esc(tool)}, ${times(requests)}, ${tokens.toLocaleString('en-US')} tokens${unpriced && unpriced < requests ? `. ${times(unpriced)} had no price, so the real cost is higher` : ''}</span><data>${unpriced === requests ? 'no price' : money(dollars)}</data></li>`);
  const date = (text) => day(`${text}T12:00:00`);
  return `<section><h2>Your other AI tools</h2><ul class="top5">${rows.join('')}</ul>
    <p class="note">Counted by T3 Code, ${date(others.from)} to ${date(others.to)}. This is not part of the total above, and it isn't checked for waste. For more days, or newer numbers, open T3 Code's Usage page, choose the period, then read again.</p></section>`;
}

function footnotes(bill, esc) {
  const { requests, models } = bill.unpriced;
  return `<footer>${requests ? `<p>${times(requests)} had no price here. Some may be fast mode. Only Claude Code's own total, where there is one, may include them. Model${models.length === 1 ? '' : 's'}: ${models.map(esc).join(', ')}.</p>` : ''}
    ${bill.skipped.files || bill.skipped.lines ? `<p>This bill is incomplete: ${bill.skipped.files} log files and ${bill.skipped.lines} lines couldn't be read.</p>` : ''}
    <p>Prices were read on ${esc(bill.pricesReadOn)}.</p></footer>`;
}

function mostRead(bill, project, esc) {
  if (!bill.files?.length) return '';
  const manyProjects = new Set(bill.files.map((item) => item.project)).size > 1;
  const openFiles = new Set((project?.files || []).map((file) => file.path));
  const openCode = new Set((project?.files || []).filter((file) => file.code && !file.test).map((file) => file.path));
  const matching = project ? bill.files.filter((item) => item.project === project.name && openCode.has(item.path)).slice(0, 10) : [];
  const rows = bill.files.slice(0, 8).map((item) => {
    const shown = manyProjects && item.project ? `${item.project}/${item.path}` : item.path;
    const label = project && item.project === project.name && openFiles.has(item.path)
      ? `<button class="filelink" data-act="file" data-path="${esc(item.path)}"><code>${esc(shown)}</code></button>`
      : `<code>${esc(shown)}</code>`;
    const amount = item.dollars > 0 || !bill.unpriced.requests ? `<small>up to</small> ${money(item.dollars)}` : 'no price';
    return `<li><span>${label}<small>${reads(item.reads)}, ~${item.tokens.toLocaleString('en-US')} tokens</small></span><data>${amount}</data></li>`;
  });
  const rest = bill.files.length - rows.length;
  const action = matching.length
    ? `<div class="row"><button class="second" data-act="shrinkhot" data-keep="shrinkhot">Shrink these files first</button><span class="cost">Focuses Shrink on ${matching.length} most-read code file${matching.length === 1 ? '' : 's'} in ${esc(project.name)}.</span></div>`
    : '';
  return `<section><h2>Most-read files</h2><ul class="hotfiles">${rows.join('')}</ul>${rest > 0 ? `<p class="note">And ${rest} more.</p>` : ''}${action}
    <p class="note">Based on Read calls and single-file shell reads inside each project. Each amount is a rough upper limit (saving the file, then reading it again until a compaction), not a promised saving. Shrink starts with a project's most-read code files automatically.</p></section>`;
}

function receipt(view, esc) {
  const { bill } = view;
  const again = `${chooser(view, 'Read again')}${view.error ? `<p class="warnline">${esc(view.error)}</p>` : ''}`;
  return `<h1 class="sr">AI bill</h1>${total(bill)}${again}
    ${bill.dollars ? split(bill) + waste(bill, esc) : ''}
    <div class="pair">${top('Projects', bill.projects, (entry) => entry.project, esc)}${top('Models', bill.models, (entry) => entry.model, esc)}</div>
    ${mostRead(bill, view.project, esc)}${otherTools(bill, esc)}${change(bill, esc)}${footnotes(bill, esc)}`;
}

/** The tab's content. `view` holds days, reading, error and bill (null until it has been read). */
export const billScreen = (view, esc) => (view.bill ? receipt(view, esc) : intro(view, esc));

/** One line for screen readers when something changes. */
export function billStatus({ reading, bill }) {
  if (reading) return 'Reading your logs.';
  return bill ? `Your bill is ready. ${money(bill.dollars)} in the last ${bill.days} days.` : '';
}

/** The page forbids inline styles and pixels need a canvas, so both are filled in after the text is on screen. */
export function dressBill(box, bill) {
  for (const segment of box.querySelectorAll('[data-grow]')) segment.style.flexGrow = segment.dataset.grow;
  const total = box.querySelector('[data-total]');
  if (!total) return;
  const size = 8;
  const sign = box.querySelector('[data-sign]');
  sign.width = 5 * size;
  sign.height = 7 * size;
  const paint = sign.getContext('2d');
  paint.fillStyle = getComputedStyle(sign).color;
  DOLLAR_SIGN.forEach((row, y) => [...row].forEach((dot, x) => { if (dot === '1') paint.fillRect(x * size, y * size, size - 1, size - 1); }));
  number(total, Math.round(bill.dollars), { size });
}
