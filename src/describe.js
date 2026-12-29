// Every plain-text screen Compressly prints: the AI bill, the simulator and the diet.
//
// They only arrange numbers that were measured on this computer, and they keep the same promises as the rest
// of Shrink: nothing here reads a file or spends money, no line claims Compressly saved someone money, and
// nothing tells anyone to change model. The amounts are API list prices, and rough upper limits stay labelled.
const WIDTH = 78;

const PARTS = [
  ['read', 'Reading the conversation again'],
  ['write', 'Saving new content to reuse later'],
  // Output is not only words: most of it is the commands and edits the model writes.
  ['output', 'What the model wrote: replies, thinking, commands'],
  ['input', 'Other text sent to the model'],
  ['unlisted', 'Calls Claude Code logs only as a total'],
];

// What the AI wrote, by kind. The last one is output the logs don't itemise.
const WROTE = [
  ['replies', 'Answers'],
  ['thinking', 'Thinking'],
  ['calls', 'Commands and edits'],
  ['other', 'Not itemised'],
];

/** Something above zero is never shown as nothing. */
const money = (dollars) => {
  const amount = Number.isFinite(dollars) ? dollars : 0;
  return amount > 0 && amount < 0.01 ? '<$0.01' : `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const percent = (share) => (share > 0 && share < 0.01 ? '<1%' : `${Math.round((share || 0) * 100)}%`);
const count = (n, word) => `${(n || 0).toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const plain = (n) => (n || 0).toLocaleString('en-US');
const dayName = (text) => day(`${text}T12:00:00`);
const day = (at) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Folder and model names come from the logs, so they are kept to one line of a sensible length. */
const clip = (text, max) => {
  const flat = String(text).replace(/\s+/g, ' ').trim() || '(unknown)';
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const name = (text) => clip(text, 48);

/** Keeps the filename intact when a path is long, trimming from the middle instead. */
const filePath = (text) => {
  const flat = String(text).replace(/\s+/g, ' ').trim() || '(unknown)';
  if (flat.length <= 48) return flat;
  const slash = flat.lastIndexOf('/');
  const tail = slash > 0 && flat.length - slash <= 38 ? flat.slice(slash) : flat.slice(-29);
  return `${flat.slice(0, 47 - tail.length)}…${tail}`;
};

// Why no skill was hidden, for the one switch. Each is a normal outcome, not a fault.
const NO_HIDING = {
  'few-days': 'Unused skills: not judged yet. That needs 3 days of AI work in the logs.',
  none: 'Unused skills: there are none to hide.',
  'no-room': "Unused skills: left alone. Hiding them would free no room, once the ones your rules name are kept.",
};

/** The one switch: what is on, and the work before it beside the work since. */
export function describeSwitch(state, asked, paint) {
  const partly = !state.on && (state.guard || state.compress);
  const word = state.on ? 'on' : partly ? 'partly on' : 'off';
  const already = asked !== 'status' && !state.changed ? 'already ' : asked === 'status' ? '' : 'now ';
  const rows = [paint.star(`Compressly is ${already}${word}${state.on && state.since ? `, since ${day(state.since)}` : ''}.`)];
  if (!state.on && !partly) {
    rows.push(...wrap(asked === 'off' ? "Everything it added to Claude Code's settings is gone." : 'It can make Claude Code send less, without changing your model or your files.'));
    return [...rows, '', 'To turn it on: compressly on'].join('\n');
  }
  if (state.broken) rows.push('', ...wrap("It isn't working right now: Node or Compressly has moved since you turned it on. To repair it, run: compressly on"));
  const item = (on, text) => { const [first, ...more] = wrap(text, '      '); rows.push(`  ${on ? 'on ' : 'off'} ${first.trimStart()}`, ...more); };
  rows.push('');
  item(state.compress, 'Very large results are shortened before Claude reads them. The full copy is kept.');
  item(state.guard, state.idle.turnedOff
    ? 'A warning before a costly return to an old conversation. Shortening idle ones is turned off in your settings, so that was left alone.'
    : 'Long conversations left idle are replaced by a summary, where the app supports it, and you get a warning before a costly return to an old one.');
  item(state.skills.hidden > 0, state.skills.hidden
    ? `${count(state.skills.hidden, 'unused skill')} left out of Claude's list. Typing /name still works.`
    : NO_HIDING[state.skills.why] ?? "Unused skills are not hidden. See them with: compressly shrink --diet");
  if (asked === 'on') rows.push('', 'It works in conversations you start from now on.');
  if (partly) rows.push('', 'To turn on the rest: compressly on');
  if (state.progress) rows.push(...beforeAndAfter(state.progress));
  rows.push('', asked === 'on' ? 'See how it is going: compressly status' : 'Where the money goes: compressly bill', 'Turn it all off:     compressly off');
  return rows.join('\n');
}

function beforeAndAfter({ enough, daysNeeded, chatsNeeded, before, after, models }) {
  const rows = ['', 'Before and after'];
  if (!enough) {
    const short = before.days < daysNeeded
      ? `There were only ${count(before.days, 'day')} of AI work in the logs before you turned it on, and a comparison needs ${daysNeeded}.`
      : `Too early to say. This needs ${daysNeeded} days of AI work since you turned it on, and there ${after.days === 1 ? 'has' : 'have'} been ${after.days}.`;
    return [...rows, ...wrap(short, '  ')];
  }
  const row = (label, left, right) => `  ${label.padEnd(38)}${left.padStart(12)}${right.padStart(12)}`;
  const show = (value, how) => (value === null ? 'no data' : how(value));
  for (const model of models) {
    rows.push(row(model.model.slice(0, 36), 'before', 'since'),
      row('Tokens a conversation starts with', show(model.before.startTokens, plain), show(model.after.startTokens, plain)),
      row('Cost of 100 requests, list prices', show(model.before.per100, money), show(model.after.per100, money)),
      row('Share spent redoing work', show(model.before.redoneShare, percent), show(model.after.redoneShare, percent)), '');
  }
  const said = models.length
    ? `Each model is set beside itself, because their prices differ. A model is left out until it has ${chatsNeeded} conversations on each side.`
    : `No model has ${chatsNeeded} conversations both before and since, so there is nothing fair to compare yet. Models differ too much in price to mix them.`;
  return [...rows, ...wrap(`${said} From ${count(before.days, 'day')} of AI work before and ${after.days} since. It shows what changed, not why: your work differs from week to week.`, '  ')];
}

/** Breaks a sentence into lines that fit the screen. */
function wrap(text, indent = '') {
  const rows = [];
  let row = '';
  for (const word of String(text).split(' ')) {
    if (row && indent.length + row.length + 1 + word.length > WIDTH) {
      rows.push(indent + row);
      row = word;
    } else row = row ? `${row} ${word}` : word;
  }
  return [...rows, indent + row];
}

const amountRow = (label, dollars, share) => `  ${label.padEnd(50)} ${money(dollars).padStart(11)}${share === undefined ? '' : `  ${percent(share).padStart(4)}`}`;
const tokenRow = (label, tokens) => `  ${label.padEnd(50)} ${`~${plain(tokens)}`.padStart(11)}`;
/** The same row for an amount that is a rough upper limit, said so where the money is. */
const limitRow = (label, dollars) => `  ${label.padEnd(50)} ${`up to ${money(dollars)}`.padStart(13)}`;

// Text sizes depend on how many characters these models spend on a token. The log reader measures that from the
// person's own conversations when there are enough of them, and otherwise falls back to four.
const SIZE_LOW = 'Token sizes are likely low: these logs hold too little to measure them, so every text size here assumes 4 characters per token.';

/**
 * The one line about how sure the text sizes are, or nothing when an older report doesn't say. The bill also says
 * so when they were measured, because that is the better case and worth naming.
 */
function sizeLine(source, paint, { measured = false } = {}) {
  const ratio = Number(source.charsPerToken);
  let text = '';
  if (source.ratioMeasured === false) text = SIZE_LOW;
  else if (measured && source.ratioMeasured === true) {
    text = `Token sizes are measured from how your own conversations grew${Number.isFinite(ratio) && ratio > 0 ? `: ${ratio.toFixed(1)} characters per token here` : ''}.`;
  }
  return text ? wrap(text, '  ').map(paint.quiet) : [];
}

// Enough named rules files and servers to be useful on one screen, and no more.
const NAMED_LIMIT = 5;

/**
 * What every conversation starts with: one line per kind of thing that is sent again with every request.
 * Rules files and MCP servers are named, because their names are how a person finds and changes them.
 */
function startRows(start) {
  const rows = [];
  const parts = Array.isArray(start.parts) ? start.parts : [];
  const total = (kind) => parts.filter((part) => part.kind === kind).reduce((sum, part) => sum + part.tokens, 0);
  const add = (label, tokens) => { if (tokens > 0) rows.push(tokenRow(label, tokens)); };
  const named = (kind, label) => {
    const found = parts.filter((part) => part.kind === kind && part.tokens > 0).sort((a, b) => b.tokens - a.tokens);
    for (const part of found.slice(0, NAMED_LIMIT)) rows.push(tokenRow(`${label}${part.name ? clip(part.name, 50 - label.length) : '(not named)'}`, part.tokens));
    if (found.length > NAMED_LIMIT) rows.push(`  and ${plain(found.length - NAMED_LIMIT)} more`);
  };
  add('Skills list', total('skills'));
  named('rules', 'Rules file: ');
  named('mcp', 'MCP server: ');
  add('Tool names', total('tools'));
  add('Agents list', total('agents'));
  add("Claude Code's own instructions", total('system'));
  add('Not itemised in the logs', start.other);
  return rows;
}

/**
 * The bill in words. Every section says what it measures and how sure it is; a report from an older version,
 * which has no start, tools or outputs, still prints.
 */
/** What to do first, for someone who reads nothing else on this screen. */
function stepRows({ steps = [], helpersOn }, heading) {
  if (helpersOn === undefined && !steps.length) return [];
  const rows = heading('Do this first');
  const say = (text, amount) => { const [first, ...more] = wrap(text, '    '); rows.push(`  - ${first.trimStart()}`, ...more); if (amount) rows.push(`    ${amount}`); };
  if (helpersOn === false) say('Turn on the switch that makes Claude Code send less: compressly on');
  for (const step of steps) say(step.text, step.measured ? `This cost ${money(step.dollars)}.` : `Up to ${money(step.dollars)}.`);
  if (helpersOn && !steps.length) say('Nothing. The switch is on, and nothing else here stands out.');
  if (steps.length > 1) rows.push(...wrap("The amounts overlap, so don't add them up. They are not promised savings.", '  '));
  return rows;
}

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
    ...wrap(`Last ${bill.days === 1 ? 'day' : `${bill.days} days`}: ${count(bill.requests, 'request')} in ${count(bill.sessions, 'session')}, ${day(bill.from)} to ${day(bill.to)}.`, ''),
    '',
    ...wrap("On a Pro, Max or Ultra plan this isn't what you paid, but the same waste uses up your limits."),
    ...sizeLine(bill, paint, { measured: true }),
  ];

  rows.push(...stepRows(bill, heading));

  rows.push(...heading('Where it went'));
  for (const [part, label] of PARTS) if (bill.parts[part] || part !== 'unlisted') rows.push(amountRow(label, bill.parts[part], bill.dollars ? bill.parts[part] / bill.dollars : 0));

  if (bill.start) {
    rows.push(...heading('What every conversation starts with'));
    const started = `${count(bill.start.sessions, 'conversation')} ${bill.start.sessions === 1 ? 'starts' : 'start'}`;
    rows.push(...wrap(`${started} with a median of ${count(bill.start.tokens, 'token')}:`, '  '));
    rows.push(...wrap(`from ${count(bill.start.smallest, 'token')} to ${count(bill.start.largest, 'token')}, which is ${money(bill.start.dollars)}, ${percent(bill.start.share)} of the bill.`, '  '));
    rows.push(...wrap('That start is sent again with every request, so it is paid for many times.', '  '));
    rows.push(...wrap('What your newest conversation started with (sizes are estimates, and what the logs leave out varies a lot):', '  '));
    rows.push(...startRows(bill.start));
    rows.push(...wrap('See what can go with: compressly shrink --diet (it changes nothing by itself).', '  '));
  }

  if (bill.tools?.length) {
    rows.push(...heading('What fills the conversation (rough upper limits)'));
    for (const item of bill.tools.slice(0, 8)) {
      rows.push(limitRow(name(item.tool), item.dollars));
      rows.push(...wrap(`${count(item.results, 'result')}, ~${count(item.tokens, 'token')}.`, '    ').map(paint.quiet));
    }
    if (bill.pictures?.count) {
      rows.push(...wrap(`Pictures are part of the rows above: ${plain(bill.pictures.count)} of them, ~${count(bill.pictures.tokens, 'token')}, up to ${money(bill.pictures.dollars)}.`, '  '));
    }
    rows.push(...wrap("Each is the most that tool's results could have cost: written once, then read again until a compaction. They overlap with the habits below, so don't add them up.", '  '));
  }

  if (bill.outputs) {
    rows.push(...heading('What the AI wrote'));
    const wrote = bill.parts?.output ?? 0;
    for (const [part, label] of WROTE) {
      const dollars = bill.outputs[part] ?? 0;
      if (part === 'other' && !(dollars > 0)) continue; // the logs accounted for all of it
      rows.push(amountRow(label, dollars, wrote ? dollars / wrote : 0));
    }
    rows.push(...wrap('The split between answers and commands is worked out from how long each was. Thinking is Claude Code\'s own count.', '  '));
  }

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

/**
 * The simulator in words. Each row is one change made to the person's own logs and priced again, so the rows
 * overlap and are never added up; a change that would have cost more says MORE rather than being hidden.
 */
export function describeSimulation(sim, paint) {
  const days = sim.days === 1 ? 'day' : `${sim.days} days`;
  // A request with no list price here can't be replayed in dollars. It counts as nothing, so the screen says how
  // many there were, and says plainly when they were all of them.
  const unpriced = sim.unpriced ?? 0;
  const priced = sim.dollars > 0;
  const rows = [
    paint.star(`What your own last ${days} would have cost with one change`),
    ...wrap(`${count(sim.requests, 'request')} in the logs, ${day(sim.from)} to ${day(sim.to)}${priced ? `, ${money(sim.dollars)} at API list prices, one request at a time.` : ', none of them with a list price here.'}`, ''),
    ...wrap("It is what the logs list request by request, so it can be a little under the bill: a call Claude Code only records as a whole conversation can't be replayed.", ''),
    ...sizeLine(sim, paint),
  ];
  if (unpriced && priced) rows.push(...wrap(`${count(unpriced, 'request')} had no list price here, so they count as nothing in these figures.`, '  ').map(paint.quiet));
  rows.push('', ...wrap("Each row below changes one thing on your own logs and prices them again. They overlap, so don't add them up. These are estimates from your logs, not promised savings.", ''));

  const scenarios = Array.isArray(sim.scenarios) ? sim.scenarios : [];
  if (!scenarios.length) {
    rows.push('', ...wrap(priced
      ? 'None of these changes applied to your logs, so there is nothing to show.'
      : `None of the ${count(unpriced, 'request')} in this period has a list price here, so they can't be replayed in dollars.`, '  '));
  }
  for (const scenario of scenarios) {
    const less = scenario.difference >= 0;
    rows.push(
      '',
      paint.star(scenario.title),
      ...wrap(scenario.what, '  ').map(paint.quiet),
      ...wrap(`Would have cost ${money(scenario.after)} instead of ${money(scenario.dollars)}: ${money(Math.abs(scenario.difference))} ${less ? 'less' : 'MORE'} (${percent(Math.abs(scenario.share))}).`, '  '),
    );
    if (scenario.catch) rows.push(...wrap(scenario.catch, '  ').map(paint.quiet));
  }

  if (sim.skipped?.files || sim.skipped?.lines) rows.push('', ...wrap(`This is incomplete: ${count(sim.skipped.files, 'log file')} and ${count(sim.skipped.lines, 'line')} couldn't be read.`, '  '));
  rows.push('', ...wrap(`List prices read on ${sim.pricesReadOn}. Your logs and these numbers stay on this computer.`, '').map(paint.quiet));
  return rows.join('\n');
}

/**
 * The diet in words: what a conversation starts with, which skills, rules files and MCP servers fill it, and
 * the one command that would change anything. Without --apply nothing has been touched, and the text says so.
 */
export function describeDiet(diet, paint) {
  const heading = (text) => ['', paint.star(text)];
  // The plan says how things are now; applying it, or taking it back, only changes the last lines.
  const mode = ['apply', 'applied'].includes(diet.mode) ? 'applied' : ['undo', 'undone'].includes(diet.mode) ? 'undone' : 'plan';
  const skills = diet.skills ?? { installed: 0, listed: 0, tokens: 0, unused: [], used: [], saves: { tokens: 0, dollars: 0 } };
  const unused = Array.isArray(skills.unused) ? skills.unused : [];
  const saves = skills.saves ?? { tokens: 0, dollars: 0 };
  const tooNew = skills.tooNew?.length ?? 0;
  const rules = Array.isArray(diet.rules) ? diet.rules : [];
  const servers = Array.isArray(diet.servers) ? diet.servers : [];
  const rows = [paint.star('The diet: what every Claude Code conversation starts with')];

  if (diet.start) {
    rows.push(...wrap(`A conversation starts with about ${count(diet.start.tokens, 'token')} before you type anything. The skills, rules files and MCP servers below are the part you can change; most of the rest is Claude Code's own.`, ''));
  } else rows.push(...wrap("Your logs don't show what a conversation starts with, so the sizes below are measured from the files on this computer.", ''));
  rows.push(...sizeLine(diet, paint));

  rows.push(...heading('Skills'));
  rows.push(...wrap(`${plain(skills.installed)} installed, ${plain(skills.listed)} of them for Claude to pick from. The whole list, with Claude Code's own skills, is about ${count(skills.tokens, 'token')}.`, '  '));
  if (unused.length) {
    rows.push(...wrap(`${count(unused.length, 'skill')} never appear in the logs. The biggest of those:`, '  '));
    for (const skill of unused.slice(0, 10)) rows.push(tokenRow(name(skill.name), skill.tokens));
    if (unused.length > 10) rows.push(`  and ${plain(unused.length - 10)} more`);
    rows.push(...wrap(saves.tokens > 0
      ? `Hiding them would take about ${count(saves.tokens, 'token')} off every request${saves.dollars > 0 ? `, up to ${money(saves.dollars)} over the ${count(diet.activeDays, 'day')} of AI work in the logs` : ''}. That assumes the skills I can't see, such as Claude Code's own, have descriptions as long as yours. If theirs are much longer, it takes off less, or nothing.`
      : saves.unknown ? "I can't tell what hiding them would take off: these logs don't say how long Claude's list was."
        : "Hiding them would take nothing off: Claude Code caps this list at about 1% of its context window, so the skills used more fill the room with their own descriptions.", '  '));
    if (diet.activeDays < 14) rows.push(...wrap(`The logs hold only ${count(diet.activeDays, 'day')} of AI work, so a skill you use once a month would look unused. To leave some alone, add --keep name,name.`, '  '));
  } else {
    const hidden = diet.applied ?? 0;
    const kept = Array.isArray(diet.kept) ? diet.kept : [];
    rows.push(...wrap(
      !skills.installed ? 'No skills are installed here, so there is nothing to hide.'
        : tooNew ? 'No skill is ready to hide yet.'
          : kept.length ? `Every skill these logs never show in use is one you asked to keep (--keep ${kept.map(name).join(', ')}), so there is nothing to hide.`
            : hidden ? `${count(hidden, 'skill')} ${hidden === 1 ? 'is' : 'are'} already hidden, and every other skill appears in the logs, so there is nothing to hide.`
              : !skills.listed ? "None of your skills is in Claude's list, so there is nothing to hide."
                : "Every skill in Claude's list appears in the logs, so there is nothing to hide.", '  '));
  }
  if (tooNew) {
    rows.push(...wrap(Number.isFinite(diet.activeDays) && diet.activeDays < 3
      ? `The logs in this period hold fewer than 3 days of AI work, so ${count(tooNew, 'skill')} can't be judged yet. Left alone.`
      : `${count(tooNew, 'skill')} ${tooNew === 1 ? 'was' : 'were'} added too recently to judge: fewer than 3 days of AI work since. Left alone.`, '  '));
  }

  rows.push(...heading('Rules files'));
  if (!rules.length) rows.push(...wrap('None were found.', '  '));
  else {
    rows.push(...wrap('Every line in these is read on every request, even the parts with nothing to do with what you asked.', '  '));
    for (const rule of rules.slice(0, 10)) rows.push(tokenRow(name(rule.name), rule.tokens));
    if (rules.length > 10) rows.push(`  and ${plain(rules.length - 10)} more`);
  }

  rows.push(...heading('MCP servers'));
  if (!servers.length) rows.push(...wrap('None were found.', '  '));
  else {
    rows.push(...wrap('Their instructions and tool names go with every request. A result only joins the conversation when you use one.', '  '));
    for (const server of servers.slice(0, 10)) {
      const calls = server.calls ? count(server.calls, 'call') : 'no calls';
      rows.push(`  ${clip(server.name, 38).padEnd(38)} ${`~${plain(server.tokens)} tokens`.padStart(16)}  ${calls}`);
    }
    if (servers.length > 10) rows.push(`  and ${plain(servers.length - 10)} more`);
    rows.push(...wrap('Turn one off with: claude mcp remove <name> (or type /mcp)', '  '));
  }

  rows.push('');
  if (mode === 'applied') {
    rows.push(...wrap(diet.hidden?.length
      ? `I hid ${count(diet.hidden.length, 'skill')} in ${diet.file}. No skill was moved or edited, and /name still works for every one of them.`
      : `Nothing changed: ${diet.applied
        ? `${count(diet.applied, 'skill')} the logs never show in use ${diet.applied === 1 ? 'is' : 'are'} already hidden in ${diet.file}`
        : 'no skill is both unused and here long enough to judge'}.`, ''));
    if (diet.hidden?.length || diet.applied) rows.push(...wrap('To put them back: compressly shrink --diet --undo', ''));
  } else if (mode === 'undone') {
    rows.push(...wrap(diet.hidden?.length
      ? `${count(diet.hidden.length, 'skill')} ${diet.hidden.length === 1 ? 'is' : 'are'} listed again in ${diet.file}. Nothing else was touched.`
      : `Nothing changed: no skill in ${diet.file} was hidden by this command.`, ''));
    if (diet.hidden?.length) rows.push(...wrap('To hide them again: compressly shrink --diet --apply', ''));
  } else {
    rows.push(...wrap(unused.length
      ? 'Nothing has changed. To hide the skills your logs never use:'
      : 'Nothing has changed, and there is nothing here to hide.', ''));
    // With nothing to hide, the command that would change the settings is not suggested at all.
    if (unused.length) {
      rows.push(
        '  compressly shrink --diet --apply',
        ...wrap("That writes skillOverrides in Claude Code's own settings file. /name still works, and --diet --undo puts it back.", ''),
      );
    }
  }
  return rows.join('\n');
}

/** The kinds of task that did one thing, as "3 of 4 bug fixes". */
function byKind(result, i, wanted) {
  const kinds = [...new Set(result.tasks.map((row) => row.kind))];
  return kinds.map((kind) => {
    const all = result.tasks.filter((row) => row.kind === kind);
    return [all.filter((row) => row.verdicts[i] === wanted).length, all.length, kind];
  }).filter(([hits]) => hits).map(([hits, all, kind]) => `${kind} (${hits} of ${all})`).join(', ');
}

/** How sure one cheaper setting's result is, in words. It never says more than these tasks can show. */
function sureness({ setting, beside }, dearest) {
  const { worse, better, same, chance } = beside;
  const tasks = worse + better + same;
  if (!tasks) return `${setting}: not tried yet.`;
  if (!worse && !better) {
    // If a setting truly did worse on this share of tasks, seeing none among so few would still happen 1 time in 20.
    const missed = percent(1 - 0.05 ** (1 / tasks));
    return `${setting}: no difference from ${dearest} on ${count(tasks, 'task')}. With so few tasks, it could still do worse on up to ${missed} of tasks like these without it showing here.`;
  }
  const split = `${setting}: worse than ${dearest} on ${worse} of ${count(tasks, 'task')}, better on ${better}, the same on ${same}.`;
  return chance > 0.05
    ? `${split} Can't tell: a split like this turns up by chance about ${percent(chance)} of the time when two settings are equally good.`
    : `${split} Chance alone would do this only about ${percent(chance)} of the time.`;
}

const thousands = (n) => (n === null ? '-' : n < 1000 ? plain(Math.round(n)) : `${plain(Math.round(n / 1000))}k`);

/** What the person's own past tasks did with each setting. It gives counts, and never names a setting to use. */
export function describeRerun(result, paint) {
  const { settings, sides, tasks, used } = result;
  if (!used.runs) return `No task has been done again yet. ${count(tasks.length, 'task')} ready.\n\nSee the plan: compressly shrink --rerun run`;
  const dearest = settings.at(-1);
  const rows = [paint.star(`${count(tasks.length, 'past task')} done again with ${result.model}`), ''];
  const cells = [['setting', 'tasks passed', 'written', 'sent', 'turns', 'time', 'list price'], ...sides.map((side) => [
    side.setting, `${side.tasksPassed} of ${side.tasks}`, thousands(side.written), thousands(side.sent),
    side.turns === null ? '-' : String(Math.round(side.turns)), side.seconds === null ? '-' : `${Math.round(side.seconds)} s`, side.listPrice === null ? '-' : money(side.listPrice),
  ])];
  const table = (lines) => {
    const wide = lines[0].map((_, i) => Math.max(...lines.map((line) => line[i].length)));
    return lines.map((line) => `  ${line.map((cell, i) => (i ? cell.padStart(wide[i]) : cell.padEnd(wide[i]))).join('  ')}`);
  };
  rows.push(...table(cells), ...wrap('Tokens, turns, time and price are for a typical task. "Sent" counts text again each time it is read. List prices only add the kinds of token up in one number: on a plan you are not charged them.', '  ').map(paint.quiet));
  rows.push('', 'Each task, and how many of its tries passed');
  rows.push(...table([['task', 'kind', ...settings], ...tasks.map((row) => [clip(row.task, 30), row.kind, ...row.sides.map((side) => (side ? `${side.passed}/${side.tries}` : '-'))])]));
  for (const [i, setting] of settings.slice(0, -1).entries()) {
    const lines = [['held up', 'Held up'], ['did not hold up', 'Did not hold up'], ["can't tell", "Can't tell"], ['failed on both', `Failed on ${dearest} too`], ['did better', `Passed only on ${setting}`]]
      .map(([wanted, label]) => [label, byKind(result, i, wanted)]).filter(([, kinds]) => kinds);
    rows.push('', `${setting} beside ${dearest}`, ...lines.flatMap(([label, kinds]) => wrap(`${label}: ${kinds}`, '  ')));
  }
  rows.push('', 'How sure this is', ...sides.slice(0, -1).flatMap((side) => wrap(sureness(side, dearest), '  ')));
  rows.push(...wrap('It says something about these tasks and their checks. A check can miss work that is worse in ways no test looks at.', '  '));
  rows.push('', ...wrap(`Used so far: ${count(used.runs, 'run')}, ${thousands(used.written)} tokens written, ${thousands(used.sent)} sent, ${plain(used.minutes)} minutes.${used.notCounted ? ` ${count(used.notCounted, 'run')} did not finish and ${used.notCounted === 1 ? 'is' : 'are'} not counted as a try.` : ''}${used.unknown ? ` ${count(used.unknown, 'run')} ended without saying what ${used.unknown === 1 ? 'it' : 'they'} used.` : ''}`));
  if (result.status === 'limit') rows.push('', ...wrap("Your plan's limit was reached, so it stopped. What was finished is saved. Run the same command later to go on."));
  else if (result.status === 'busy') rows.push('', ...wrap('This computer stayed too busy, so it stopped. Run the same command later to go on.'));
  else if (result.status === 'broke') rows.push('', ...wrap(`Claude Code itself failed twice in a row, so it stopped. The details are in ${result.folder}/details.`));
  else if (result.toDo) rows.push('', `${count(result.toDo, 'run')} still to do. To go on: compressly shrink --rerun run`);
  rows.push('', ...wrap(`The requests, the checks and what was written are kept in ${result.folder}. To delete all of it: compressly shrink --rerun forget`).map(paint.quiet));
  return rows.join('\n');
}
