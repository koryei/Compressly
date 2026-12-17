// Turns a finished answer, problem or change into one plain text brief that a coding agent can be
// handed as is. Nothing here touches the page: each function takes data and returns a string, so the
// shape of the brief can be tested on its own.

const words = { duplicate: 'Repeated', unused: 'Unused', simplify: 'Simpler', slow: 'Faster' };
const levels = { high: 'High', medium: 'Medium', low: 'Low' };

/** The reading name for a kind of change. */
export const kindName = (kind) => words[kind] || 'Change';
/** The reading name for how serious a problem is. */
export const severityName = (severity) => levels[severity] || 'Problem';

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const MOST_DIFF_LINES = 160;

/** The project and the command that proves it works, so the receiving agent can check every step. */
function where(project = {}, command = '') {
  const name = oneLine(project.name) || 'This project';
  const branch = project.branch ? ` (branch ${oneLine(project.branch)})` : '';
  return [`Project: ${name}${branch}`, command ? `Check: \`${oneLine(command)}\`` : 'Check: none is set for this project'];
}

function verify(command = '') {
  return command
    ? ['## How to verify', '', `Run \`${oneLine(command)}\` after every step. Keep it passing.`, '']
    : ['## How to verify', '', 'No check command is set. Run the project\'s own tests after every step.', ''];
}

/** Every quote was already checked against the real file, so the brief only repeats what exists. */
function places(sources = []) {
  const rows = sources.filter((source) => source && source.path);
  if (!rows.length) return [];
  const list = rows.map((source, index) => {
    const quote = oneLine(source.quote).slice(0, 240);
    return [`${index + 1}. ${source.path}:${source.line}`, quote ? `   > ${quote}` : ''].filter(Boolean).join('\n');
  });
  return ['## Where this comes from', '', 'Each line below was found in your files as it is now.', '', ...list, ''];
}

function rules(files = []) {
  const named = files.map(oneLine).filter(Boolean).slice(0, 6);
  return named.length ? ['## House rules', '', `Read ${named.join(', ')} first and follow it.`, ''] : [];
}

/** An answer, ready to hand over: the question, the answer, its quotes, the rules and the check. */
export function askBrief({ project, wish, answer, sources = [], rules: files = [], command = '' } = {}) {
  return [
    `# ${oneLine(wish) || 'Question about this project'}`,
    '',
    ...where(project, command),
    '',
    '## The question',
    '',
    oneLine(wish) || 'Ask about this project.',
    '',
    '## What Compressly found',
    '',
    String(answer ?? '').replace(/ ?\[\[\d+\]\]/g, '').trim() || 'The answer was empty.',
    '',
    ...places(sources),
    ...rules(files),
    ...verify(command),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** One problem, ready to hand over: how serious it is, why it matters, and exactly where it is. */
export function findingBrief({ project, finding = {}, command = '' } = {}) {
  return [
    `# Fix: ${oneLine(finding.title) || 'a problem in this project'}`,
    '',
    ...where(project, command),
    `Severity: ${severityName(finding.severity)}`,
    '',
    '## Why it matters',
    '',
    oneLine(finding.why) || 'This was flagged as a problem.',
    '',
    ...places(finding.sources),
    ...(finding.reason ? ['## What Compressly saw', '', oneLine(finding.reason), ''] : []),
    ...verify(command),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** One change, ready to hand over: what it does, why, the files, the diff, and how to check it. */
export function changeBrief({ project, change = {}, diff = '', command = '' } = {}) {
  const paths = (change.paths || []).map(oneLine).filter(Boolean);
  const rows = String(diff ?? '').split('\n');
  const shown = rows.slice(0, MOST_DIFF_LINES).join('\n').trim();
  const rest = rows.length - MOST_DIFF_LINES;
  return [
    `# Finish this change: ${oneLine(change.title) || 'a cleanup'}`,
    '',
    ...where(project, command),
    `Kind: ${kindName(change.kind)}`,
    ...(paths.length ? [`Files: ${paths.join(', ')}`] : []),
    ...(change.delta ? [`Lines: ${change.delta > 0 ? '+' : '−'}${Math.abs(change.delta)}`] : []),
    '',
    '## Why',
    '',
    oneLine(change.why) || 'This cleanup was found by Compressly.',
    '',
    ...(change.reason ? ['## Why it was blocked', '', oneLine(change.reason), ''] : []),
    ...(shown ? ['## The change so far', '', '```diff', shown, ...(rest > 0 ? [`... ${rest} more lines. Read the branch for the rest.`] : []), '```', ''] : []),
    ...(paths.length ? ['## Files this touches', '', ...paths.map((path) => `- ${path}`), ''] : []),
    ...verify(command),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
