// The "AI bill" tab under Shrink: where the money went in Claude Code, and what to change.
// It only draws what it is handed. Project and model names come from files, so every word is escaped.
import { fit, number } from './pixels.js';

export const CHOICES = [7, 30];
// Below this the total is written out in full. Whole dollars in big pixels would hide too much of a small bill.
const PIXELS_FROM = 10;
const DOLLAR_SIGN = ['00100', '01111', '10100', '01110', '00101', '11110', '00100'];
const PARTS = [
  ['read', 'Reading the conversation again'],
  ['write', 'Saving new content'],
  ['output', 'What the AI wrote', 'replies, thinking, commands and edits'],
  ['input', 'Text sent without saving'],
  ['unlisted', 'Calls Claude Code logs only as a total'],
];
// What a conversation starts with, by the kinds the logs itemise. `other` is the rest of it.
const START_KINDS = {
  skills: 'Skills list', rules: 'Rules files', mcp: "MCP servers' instructions", tools: 'Tool names',
  agents: 'Agents list', system: "Claude Code's own instructions", other: 'Not itemised in the logs',
};
const WRITTEN = [['replies', 'Answers'], ['thinking', 'Thinking'], ['calls', 'Commands and edits it wrote'], ['other', 'Not itemised']];
// How many squares make up the longest bar in "What if?".
const CELLS = 40;
// The compaction rows of "What if?". The number is the size in thousands of tokens.
const COMPACT = /^compact-(\d+)$/;

/** Anything above nothing never shows as $0.00. */
export function money(dollars) {
  const amount = Number.isFinite(dollars) ? dollars : 0;
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);
  if (abs > 0 && abs < 0.01) return `${sign}<$0.01`;
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function percent(share) {
  if (share > 0 && share < 0.01) return '<1%';
  return `${Math.round(share * 100)}%`;
}

const day = (at) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const times = (n) => `${n.toLocaleString('en-US')} request${n === 1 ? '' : 's'}`;
const reads = (n) => `${n.toLocaleString('en-US')} read${n === 1 ? '' : 's'}`;
const count = (n) => n.toLocaleString('en-US');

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
    : `<div class="big pixels" role="img" aria-label="${money(bill.dollars)}"><canvas data-sign aria-hidden="true"></canvas><canvas data-total aria-hidden="true"></canvas></div>`;
  return `<header class="sum">${amount}<p>for Claude Code at API list prices, last ${bill.days} days</p>
    <p class="note">${day(bill.from)} to ${day(bill.to)}</p>
    <p class="note">On a plan this isn't what you paid, but the same waste uses up your limits.</p></header>`;
}

/** The one switch, straight under the total: what it does, and what changed since it was turned on. */
function helpers({ helpers: state, flipping, flipError }, esc) {
  if (!state && !flipping && !flipError) return '';
  const waiting = flipping ? 'aria-busy="true" aria-disabled="true"' : '';
  const button = (mode, look, label) => `<button class="${look}" data-act="flip" data-mode="${mode}" data-keep="flip" ${waiting}>${flipping ? 'One moment' : label}</button>`;
  const error = flipError ? `<p class="warnline">${esc(flipError)}</p>` : '';
  if (!state) return `<section><h2>Send less, automatically</h2>${flipping ? '<p class="note">Checking your settings.</p>' : ''}${error}</section>`;
  if (!state.on) {
    return `<section><h2>Send less, automatically</h2>
      <p>One switch makes Claude Code shorten very large results, look after long conversations you leave idle, and stop listing skills you never use.</p>
      <p class="note">It changes Claude Code's settings, never your files or your model. You can turn it off again here.</p>
      <div class="row">${button('on', 'main', 'Turn it on')}</div>${error}</section>`;
  }
  const { hidden } = state.skills;
  return `<section><h2>Send less, automatically: on</h2>
    <p>Very large results are shortened, with the full copy kept. You get a warning before a costly return to an old conversation.${hidden ? ` ${count(hidden)} unused skill${hidden === 1 ? ' is' : 's are'} left out of Claude's list.` : ''}</p>
    ${state.broken ? '<p class="warnline">It isn\'t working right now: Node or Compressly has moved since you turned it on. Turn it off and on again to repair it.</p>' : ''}
    ${state.progress ? sinceThen(state, esc) : ''}
    <div class="row">${button('off', 'second', 'Turn it off')}</div>${error}</section>`;
}

function sinceThen({ since, progress: { enough, daysNeeded, chatsNeeded, before, after, models = [] } }, esc) {
  if (!enough) {
    return `<p class="note">${before.days < daysNeeded
      ? `The logs hold too little from before ${day(since)} to compare with.`
      : `A before and after appears once there are ${daysNeeded} days of AI work since ${day(since)}. So far: ${after.days}.`}</p>`;
  }
  const table = ({ model, before: old, after: recent }) => {
    const row = (label, key, how) => `<li><span>${label}</span><data>${[old, recent].map((side) => (side[key] === null ? 'no data' : how(side[key]))).join(' before, ')} since</data></li>`;
    return `<h3>${esc(model)}</h3><ul class="top5">${row('Tokens a conversation starts with', 'startTokens', count)}${row('Cost of 100 requests, list prices', 'per100', money)}${row('Share spent redoing work', 'redoneShare', percent)}</ul>`;
  };
  return `${models.map(table).join('')}
    <p class="note">${models.length ? 'Each model is set beside itself, because their prices differ.' : `No model has ${chatsNeeded} conversations both before and since, so there is nothing fair to compare yet.`} Turned on ${day(since)}. This shows what changed, not why: your work differs from week to week.</p>`;
}

/** What to do first, for someone who reads nothing else on this page. */
function firstSteps({ steps }, esc) {
  if (!steps?.length) return '';
  const rows = steps.map((step) => `<li><p class="amount">${step.measured ? '' : '<small>up to</small> '}${money(step.dollars)}</p><div><p>${esc(step.text)}</p></div></li>`);
  return `<section><h2>Do this first</h2><ul class="findings">${rows.join('')}</ul>
    <p class="note">These amounts overlap, so don't add them up. They are not promised savings.</p></section>`;
}

function split(bill) {
  const parts = PARTS.map(([id, name, hint]) => ({ id, name, hint, dollars: bill.parts[id] })).filter((part) => part.dollars > 0);
  return `<section><h2>Where it went</h2>
    <div class="stack" aria-hidden="true">${parts.map((part) => `<i class="${part.id}" data-grow="${(part.dollars / bill.dollars) * 100}"></i>`).join('')}</div>
    <ul class="legend">${parts.map((part) => `<li><i class="${part.id}" aria-hidden="true"></i><span>${part.name}${part.hint ? ` <small>${part.hint}</small>` : ''}</span><data>${money(part.dollars)}</data><data>${percent(part.dollars / bill.dollars)}</data></li>`).join('')}</ul></section>`;
}

/** The biggest rules files and MCP servers by name. A server's instructions and its tool names count together. */
function biggest(parts) {
  const rules = parts.filter((part) => part.kind === 'rules' && part.name).map(({ name, tokens }) => ({ name, tokens, what: 'rules file' }));
  const servers = new Map();
  for (const { kind, name, tokens } of parts) {
    if ((kind === 'mcp' || kind === 'tools') && name) servers.set(name, (servers.get(name) || 0) + tokens);
  }
  const named = [...rules, ...[...servers].map(([name, tokens]) => ({ name, tokens, what: 'MCP server' }))];
  return named.sort((a, b) => b.tokens - a.tokens).slice(0, 5);
}

/** What is already in a conversation before the work begins: instructions, rules, skills and tool names. */
function startsWith({ start, dollars }, esc) {
  if (!start) return '';
  const items = start.parts || [];
  const parts = Object.entries(START_KINDS)
    .map(([id, name]) => ({ id, name, tokens: id === 'other' ? start.other || 0 : items.filter((part) => part.kind === id).reduce((sum, part) => sum + part.tokens, 0) }))
    .filter((part) => part.tokens > 0);
  const all = parts.reduce((sum, part) => sum + part.tokens, 0);
  const named = biggest(items);
  const cost = dollars && start.dollars ? ` It cost about ${money(start.dollars)}, ${percent(start.share)} of the bill.` : '';
  return `<section><h2>What every conversation starts with</h2>
    <p class="startsize">~${count(start.tokens)} <small>tokens in a typical conversation</small></p>
    <p class="note">It is read again on every request.${cost} From ${count(start.smallest)} to ${count(start.largest)} tokens over ${count(start.sessions)} conversation${start.sessions === 1 ? '' : 's'}. Sizes are estimates.</p>
    ${all ? `<div class="stack" aria-hidden="true">${parts.map((part) => `<i class="start-${part.id}" data-grow="${(part.tokens / all) * 100}"></i>`).join('')}</div>
    <ul class="legend">${parts.map((part) => `<li><i class="start-${part.id}" aria-hidden="true"></i><span>${part.name}</span><data>~${count(part.tokens)}</data><data>${percent(part.tokens / all)}</data></li>`).join('')}</ul>
    <p class="note">The parts are those of your newest conversation.</p>` : ''}
    ${named.length ? `<h3>Biggest single items</h3><ul class="top5">${named.map((item) => `<li><span>${esc(item.name)}, ${item.what}</span><data>~${count(item.tokens)} tokens</data></li>`).join('')}</ul>` : ''}
    <p class="note"><strong>What to do:</strong> run <code>compressly shrink --diet</code> to see what can go. It changes nothing by itself.</p></section>`;
}

/** A rough upper limit. When some requests had no price, zero means unknown, not free. */
const ceiling = (dollars, bill) => (dollars > 0 || !bill.unpriced.requests ? `<small>up to</small> ${money(dollars)}` : 'no price');

/** Which tools' results take up the room. */
function fills(bill, esc) {
  if (!bill.tools?.length) return '';
  const rows = bill.tools.slice(0, 8).map((entry) => `<li><span>${esc(entry.tool)}<small>${count(entry.results)} result${entry.results === 1 ? '' : 's'}, ~${count(entry.tokens)} tokens</small></span><data>${ceiling(entry.dollars, bill)}</data></li>`);
  const rest = bill.tools.length - rows.length;
  const pictures = bill.pictures?.count
    ? `<p class="note">Pictures are counted inside these: ${count(bill.pictures.count)}, ~${count(bill.pictures.tokens)} tokens, ${ceiling(bill.pictures.dollars, bill)}.</p>`
    : '';
  return `<section><h2>What fills the conversation</h2><ul class="hotfiles">${rows.join('')}</ul>${rest > 0 ? `<p class="note">And ${rest} more.</p>` : ''}${pictures}
    <p class="note">Each is a rough upper limit, so don't add them up.</p></section>`;
}

/** What the money for the AI's own words went on. */
function wrote({ outputs }) {
  // Tokens are counted whole, so adding up can leave a few over. Under a cent, "Not itemised" is only that rounding.
  const rows = WRITTEN.map(([id, name]) => ({ id, name, dollars: outputs?.[id] || 0 })).filter((row) => row.dollars >= (row.id === 'other' ? 0.01 : 1e-9));
  if (!rows.length) return '';
  const all = rows.reduce((sum, row) => sum + row.dollars, 0);
  return `<section><h2>What the AI wrote</h2><ul class="top5">${rows.map((row) => `<li><span>${row.name}</span><data>${money(row.dollars)}, ${percent(row.dollars / all)}</data></li>`).join('')}</ul>
    <p class="note">Thinking is Claude Code's own count where the logs have it. The rest is split between answers and commands by length, so it is an estimate.</p></section>`;
}

/**
 * A bar of squares for one replayed change. Plain squares are money spent either way, hollow blue ones would
 * not have been spent, and red ones are extra. `top` is the longest bar on the page, so rows can be compared.
 */
function squares(after, dollars, top) {
  const safeAfter = Math.max(0, Number.isFinite(after) ? after : 0);
  const safeDollars = Math.max(0, Number.isFinite(dollars) ? dollars : 0);
  const safeTop = Math.max(0, Number.isFinite(top) ? top : 0);
  const cells = (amount) => (safeTop ? Math.min(CELLS, Math.max(0, Math.round((amount / safeTop) * CELLS))) : 0);
  // A change that costs more always shows at least one red square, however small the difference.
  const extra = safeAfter - safeDollars >= 0.005 ? Math.max(1, cells(safeAfter) - cells(safeDollars)) : 0;
  const kept = extra ? Math.max(0, Math.min(cells(safeDollars), CELLS - extra)) : cells(Math.min(safeAfter, safeDollars));
  const gone = extra ? 0 : Math.max(0, cells(safeDollars) - kept);
  const draw = (kind, n) => `<i class="${kind}"></i>`.repeat(Math.max(0, n));
  return `<div class="squares" aria-hidden="true">${draw('kept', kept)}${draw('gone', gone)}${draw('extra', extra)}</div>`;
}

/** The difference in words, and how it should look. Costing more never looks like a win. */
function verdict({ difference }) {
  if (Math.abs(difference) < 0.005) return { tone: 'same', change: 'About the same' };
  return difference > 0 ? { tone: 'less', change: `${money(difference)} less` } : { tone: 'dearer', change: `${money(-difference)} more` };
}

const insteadOf = ({ after, dollars }) => `Would have cost ${money(after)} instead of ${money(dollars)}.`;

function scenario(entry, top, esc) {
  const { tone, change } = verdict(entry);
  return `<li class="${tone}"><div class="scenariohead"><h3>${esc(entry.title)}</h3><p class="amount">${change}</p></div>
    <p>${esc(entry.what)}</p>${squares(entry.after, entry.dollars, top)}
    <p>${insteadOf(entry)}</p>
    <p class="catch">${esc(entry.catch)}</p></li>`;
}

/** The compaction sizes are one idea at different settings, so they share a card and say its explanation once. */
function compactCard(entries, top, esc) {
  const size = (entry) => `${count(Number(COMPACT.exec(entry.id)[1]) * 1000)} tokens`;
  const once = (texts) => [...new Set(texts)];
  const what = once(entries.map((entry) => String(entry.what).replace(size(entry), 'the size on each line below')));
  const catches = once(entries.map((entry) => entry.catch));
  const lines = entries.map((entry) => {
    const { tone, change } = verdict(entry);
    return `<li class="${tone}"><div class="scenariohead"><h4>At ${size(entry)}</h4><p class="amount">${change}</p></div>
      ${squares(entry.after, entry.dollars, top)}<p class="cost">${insteadOf(entry)}</p></li>`;
  });
  // The whole card is marked only when every size would have cost more. Otherwise each line says so for itself.
  const tone = entries.every((entry) => verdict(entry).tone === 'dearer') ? 'dearer' : '';
  return `<li class="${tone}"><h3>Compact earlier</h3>${what.map((text) => `<p>${esc(text)}</p>`).join('')}
    <ul>${lines.join('')}</ul>${catches.map((text) => `<p class="catch">${esc(text)}</p>`).join('')}</li>`;
}

/** One card for each change, with the compaction sizes together where the first of them stands. */
function cards(scenarios, top, esc) {
  const compact = scenarios.filter((entry) => COMPACT.test(entry.id));
  return scenarios.map((entry) => {
    if (!COMPACT.test(entry.id)) return scenario(entry, top, esc);
    return entry === compact[0] ? compactCard(compact, top, esc) : '';
  }).join('');
}

function replayed(sim, bill, esc) {
  const { scenarios = [], dollars, skipped, unpriced = 0 } = sim;
  const incomplete = skipped?.files || skipped?.lines ? `<p class="note">This replay is incomplete: ${skipped.files} log files and ${skipped.lines} lines couldn't be read.</p>` : '';
  if (!dollars && unpriced) {
    return `<p class="note">${times(unpriced)} from the last ${sim.days} days had no list price here, so ${unpriced === 1 ? "it can't" : "they can't"} be replayed in dollars.</p>${incomplete}`;
  }
  const left = unpriced ? ` ${times(unpriced)} had no list price here and ${unpriced === 1 ? 'is' : 'are'} left out.` : '';
  const none = `None of these changes would have applied to ${unpriced ? 'the requests that have a price here' : 'these logs'}.`;
  const top = Math.max(dollars, ...scenarios.map((entry) => entry.after));
  // Only the same period can be compared with the total above. Another one may be chosen before reading again.
  const gap = sim.days !== bill.days || money(dollars) === money(bill.dollars) ? '' : ` ${money(dollars)} is what the requests in your logs cost one by one, so it differs from the total above.`;
  return `<p class="note">Each row changes one thing and replays your own logs. They overlap, so don't add them up. These are estimates, not promised savings.</p>
    <p class="note">Last ${sim.days} days.${gap}${left}</p>
    ${scenarios.length ? `<ul class="scenarios">${cards(scenarios, top, esc)}</ul>` : `<p class="note">${none}</p>`}${incomplete}`;
}

function whatIf({ bill, sim, simulating, simError }, esc) {
  // Like "Read again", the button stays focusable while it works.
  return `<section><h2>What if?</h2>
    ${sim ? '' : '<p class="note">Try one change at a time on your own logs. Nothing is sent anywhere.</p>'}
    <div class="row"><button class="second" data-act="simulate" data-keep="simulate" ${simulating ? 'aria-busy="true" aria-disabled="true"' : ''}>${simulating ? 'Replaying your logs' : 'Try changes on my logs'}</button></div>
    ${simError ? `<p class="warnline">${esc(simError)}</p>` : ''}
    ${sim ? replayed(sim, bill, esc) : ''}</section>`;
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

function mostRead(bill, project, esc, hasProvider = true) {
  if (!bill.files?.length) return '';
  const manyProjects = new Set(bill.files.map((item) => item.project)).size > 1;
  const openFiles = new Set((project?.files || []).map((file) => file.path));
  const openCode = new Set((project?.files || []).filter((file) => file.code && !file.test).map((file) => file.path));
  const matching = hasProvider && project ? bill.files.filter((item) => item.project === project.name && openCode.has(item.path)).slice(0, 10) : [];
  const rows = bill.files.slice(0, 8).map((item) => {
    const shown = manyProjects && item.project ? `${item.project}/${item.path}` : item.path;
    const label = hasProvider && project && item.project === project.name && openFiles.has(item.path)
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

/** Said once, above the first sizes. Without enough to measure, four characters a token is assumed, which runs low. */
function lowSizes({ ratioMeasured, start, tools, files }) {
  if (ratioMeasured !== false || !(start || tools?.length || files?.length)) return '';
  return '<p class="warnline lowsizes">Text sizes below are likely low, because these logs hold too little to measure them.</p>';
}

function receipt(view, esc) {
  const { bill } = view;
  const again = `${chooser(view, 'Read again')}${view.error ? `<p class="warnline">${esc(view.error)}</p>` : ''}`;
  return `<h1 class="sr">AI bill</h1>${total(bill)}${again}${helpers(view, esc)}${firstSteps(bill, esc)}
    ${bill.dollars ? split(bill) : ''}${lowSizes(bill)}${startsWith(bill, esc)}
    <div class="pair">${fills(bill, esc)}${wrote(bill)}</div>
    ${bill.dollars ? waste(bill, esc) : ''}${whatIf(view, esc)}
    <div class="pair">${top('Projects', bill.projects, (entry) => entry.project, esc)}${top('Models', bill.models, (entry) => entry.model, esc)}</div>
    ${mostRead(bill, view.project, esc, view.hasProvider !== false)}${otherTools(bill, esc)}${change(bill, esc)}${footnotes(bill, esc)}`;
}

/** The tab's content. `view` holds days, reading, error and bill (null until it has been read), and for "What if?" sim, simulating and simError. */
export const billScreen = (view, esc) => (view.bill ? receipt(view, esc) : intro(view, esc));

/** One line for screen readers when something changes. */
export function billStatus({ reading, bill, simulating, sim, flipping }) {
  if (flipping) return 'Checking the switch.';
  if (reading) return 'Reading your logs.';
  if (simulating) return 'Replaying your logs.';
  if (sim) {
    const tried = sim.scenarios?.length || 0;
    return tried ? `The replay is ready. ${tried} change${tried === 1 ? '' : 's'} tried.` : 'The replay is ready. There is nothing to compare.';
  }
  return bill ? `Your bill is ready. ${money(bill.dollars)} in the last ${bill.days} days.` : '';
}

/** The page forbids inline styles and pixels need a canvas, so both are filled in after the text is on screen. */
export function dressBill(box, bill) {
  for (const segment of box.querySelectorAll('[data-grow]')) segment.style.flexGrow = segment.dataset.grow;
  const total = box.querySelector('[data-total]');
  if (!total) return;
  const size = 8;
  const sign = box.querySelector('[data-sign]');
  const paint = fit(sign, 5 * size, 7 * size);
  paint.fillStyle = getComputedStyle(sign).color;
  DOLLAR_SIGN.forEach((row, y) => [...row].forEach((dot, x) => { if (dot === '1') paint.fillRect(x * size, y * size, size - 1, size - 1); }));
  number(total, Math.round(bill.dollars), { size, decorative: true });
}
