// Every plain-text screen Compressly prints: the AI bill, the simulator and the diet.
//
// They only arrange numbers that were measured on this computer, and they keep the same promises as the rest
// of Shrink: nothing here reads a file or spends money, no line claims Compressly saved someone money, and
// nothing tells anyone to change model. The amounts are API list prices, and rough upper limits stay labelled.
const WIDTH = 78;

const PARTS = [
  ['read', 'Reading the conversation again'],
  ['write', 'Saving new content to reuse later'],
  ['output', "The model's replies and thinking"],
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

/**
 * What every conversation starts with: one line per kind of thing that is sent again with every request.
 * Rules files and MCP servers are named, because their names are how a person finds and changes them.
 */
function startRows(start) {
  const rows = [];
  const parts = Array.isArray(start.parts) ? start.parts : [];
  const total = (kind) => parts.filter((part) => part.kind === kind).reduce((sum, part) => sum + part.tokens, 0);
  const add = (label, tokens) => { if (tokens > 0) rows.push(tokenRow(label, tokens)); };
  const named = (kind, label, limit = 5) => {
    const found = parts.filter((part) => part.kind === kind && part.tokens > 0).sort((a, b) => b.tokens - a.tokens);
    for (const part of found.slice(0, limit)) rows.push(tokenRow(`${label}${part.name ? name(part.name) : '(not named)'}`, part.tokens));
    if (found.length > limit) rows.push(`  and ${plain(found.length - limit)} more`);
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

  if (bill.start) {
    rows.push(...heading('What every conversation starts with'));
    rows.push(...wrap(`${count(bill.start.sessions, 'conversation')} start with a median of ${count(bill.start.tokens, 'token')}, from ${count(bill.start.smallest, 'token')} to ${count(bill.start.largest, 'token')}. That is ${money(bill.start.dollars)}, ${percent(bill.start.share)} of the bill, paid again on every request.`, '  '));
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
      rows.push(limitRow('Pictures', bill.pictures.dollars), ...wrap(`${count(bill.pictures.count, 'picture')}, ~${count(bill.pictures.tokens, 'token')}.`, '    ').map(paint.quiet));
    }
    rows.push(...wrap("Each is the most that tool's results could have cost: written once, then read again until a compaction. They overlap with the habits below, so don't add them up.", '  '));
  }

  if (bill.outputs) {
    rows.push(...heading('What the AI wrote'));
    const wrote = bill.parts?.output ?? 0;
    for (const [part, label] of WROTE) rows.push(amountRow(label, bill.outputs[part], wrote ? bill.outputs[part] / wrote : 0));
    rows.push(...wrap('Worked out from how long each kind of text was, so it is an estimate.', '  '));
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
  const rows = [
    paint.star(`What your own last ${days} would have cost with one change`),
    `${count(sim.requests, 'request')} in the logs, ${day(sim.from)} to ${day(sim.to)}, ${money(sim.dollars)} at API list prices, one request at a time.`,
    ...wrap("It is what the logs list request by request, so it can be a little under the bill: a call Claude Code only records as a whole conversation can't be replayed.", ''),
    '',
    ...wrap("Each row below changes one thing on your own logs and prices them again. They overlap, so don't add them up. Each is a rough upper limit, not a promised saving.", ''),
  ];

  const scenarios = Array.isArray(sim.scenarios) ? sim.scenarios : [];
  if (!scenarios.length) rows.push('', ...wrap('None of these changes applied to your logs, so there is nothing to show.', '  '));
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
  rows.push('', paint.quiet(`List prices read on ${sim.pricesReadOn}. Your logs and these numbers stay on this computer.`));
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
  const days = diet.days === 1 ? 'day' : `${diet.days} days`;
  const skills = diet.skills ?? { installed: 0, listed: 0, tokens: 0, unused: [], used: [], saves: { tokens: 0, dollars: 0 } };
  const unused = Array.isArray(skills.unused) ? skills.unused : [];
  const saves = skills.saves ?? { tokens: 0, dollars: 0 };
  const rules = Array.isArray(diet.rules) ? diet.rules : [];
  const servers = Array.isArray(diet.servers) ? diet.servers : [];
  const rows = [paint.star('The diet: what every Claude Code conversation starts with')];

  if (diet.start) {
    rows.push(...wrap(`A conversation starts with about ${count(diet.start.tokens, 'token')} before you type anything. The skills, rules files and MCP servers below are the part you can change; most of the rest is Claude Code's own.`, ''));
  } else rows.push(...wrap("Your logs don't show what a conversation starts with, so the sizes below are measured from the files on this computer.", ''));

  rows.push(...heading('Skills'));
  rows.push(`  ${plain(skills.installed)} installed, ${plain(skills.listed)} in Claude's list, about ${count(skills.tokens, 'token')} of descriptions.`);
  if (unused.length) {
    rows.push(...wrap(`${count(unused.length, 'skill')} never appear in the logs. The biggest of those:`, '  '));
    for (const skill of unused.slice(0, 10)) rows.push(tokenRow(name(skill.name), skill.tokens));
    if (unused.length > 10) rows.push(`  and ${plain(unused.length - 10)} more`);
    rows.push(...wrap(saves.tokens > 0
      ? `Hiding them would take about ${count(saves.tokens, 'token')} off every request${saves.dollars > 0 ? `, up to ${money(saves.dollars)} over the ${count(diet.activeDays, 'day')} of AI work in the logs` : ''}.`
      : saves.unknown ? "I can't tell what hiding them would take off: these logs don't say how long Claude's list was."
        : "Hiding them would take nothing off: Claude Code caps this list at about 1% of its context window, so the skills used more fill the room with their own descriptions.", '  '));
    if (diet.activeDays < 14) rows.push(...wrap(`The logs hold only ${count(diet.activeDays, 'day')} of AI work, so a skill you use once a month would look unused. To leave some alone, add --keep name,name.`, '  '));
  } else rows.push(...wrap('Every skill appears in the logs, so there is nothing to hide.', '  '));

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
      rows.push(`  ${name(server.name).padEnd(38)} ${`~${plain(server.tokens)} tokens`.padStart(16)}  ${calls}`);
    }
    if (servers.length > 10) rows.push(`  and ${plain(servers.length - 10)} more`);
    rows.push(...wrap('Turn one off with: claude mcp remove <name> (or type /mcp)', '  '));
  }

  rows.push('');
  if (mode === 'applied') {
    rows.push(...wrap(diet.hidden?.length
      ? `I hid ${count(diet.hidden.length, 'skill')} in ${diet.file}. No skill was moved or edited, and /name still works for every one of them.`
      : `Nothing changed: the skills the logs never use are already hidden in ${diet.file}.`, ''));
    rows.push(...wrap('To put them back: compressly shrink --diet --undo', ''));
  } else if (mode === 'undone') {
    rows.push(...wrap(diet.hidden?.length
      ? `${count(diet.hidden.length, 'skill')} ${diet.hidden.length === 1 ? 'is' : 'are'} listed again in ${diet.file}. Nothing else was touched.`
      : `Nothing changed: no skill in ${diet.file} was hidden by this command.`, ''));
    rows.push(...wrap('To hide them again: compressly shrink --diet --apply', ''));
  } else {
    rows.push(
      ...wrap('Nothing has changed. To hide the skills your logs never use:', ''),
      '  compressly shrink --diet --apply',
      ...wrap("That writes skillOverrides in Claude Code's own settings file. /name still works, and --diet --undo puts it back.", ''),
    );
  }
  return rows.join('\n');
}
