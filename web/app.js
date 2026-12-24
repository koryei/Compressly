import { star, number, press, CodeMap } from './pixels.js';
import { askBrief, findingBrief, changeBrief, kindName, severityName } from './brief.js';
import { billScreen, billStatus, dressBill } from './bill.js';

const key = document.querySelector('meta[name=compressly-key]').content;
const app = document.querySelector('#app');
const notice = document.querySelector('#notice');
const $ = (selector, from = document) => from.querySelector(selector);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);
const count = (value) => Number(value).toLocaleString('en-US');
const plural = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
const size = (tokens) => (tokens >= 1e6 ? `${(tokens / 1e6).toFixed(2)}M` : tokens >= 1000 ? `${Math.round(tokens / 1000)}K` : count(tokens));

let state = null;
let view = 'home';
let step = '';        // which welcome question is showing
let later = false;    // the person chose to pick a folder later
let picked = '';      // the change or finding open on the right
let opened = null;    // the file open in the viewer
let diffs = {};
let map = null;
let point = -1;       // which part of the answer is traced on the map
let keyless = false;  // the person asked for the AI bill before connecting a model
let tab = 'code';     // which half of Shrink is showing: 'code' or 'bill'
const bill = { days: 30, bill: null, reading: false, error: '', sim: null, simulating: false, simError: '', helpers: null, flipping: false, flipError: '' };
let replay = 0;       // which "What if?" replay is wanted. An older one that answers late is ignored

const JOBS = {
  ask: { name: 'Ask', line: 'Ask about the code and the documents together. Answers point to the exact line.', go: 'Ask' },
  protect: { name: 'Protect', line: 'Follow data through every file to find security holes and leaked keys, then fix the ones you pick.', go: 'Check this project' },
  shrink: { name: 'Shrink', line: 'Remove repeated, unused and slow code. Every change has to pass your check or it gets undone.', go: 'Shrink this project' },
};
const ICONS = {
  folder: 'M2 4h4l1.5 2H14v7H2z', home: 'M2 7.5 8 2.5l6 5V13H2z', shrink: 'M2 2l4 4M6 2.5V6H2.5M14 14l-4-4M10 13.5V10h3.5', protect: 'M8 2l5 2v4c0 3-2 5-5 6-3-1-5-3-5-6V4z',
  ask: 'M2 3h12v8H7l-3 3v-3H2z', gear: 'M2 5h7M12 5h2M2 11h2M7 11h7M10.5 3.5v3M5.5 9.5v3', close: 'M4 4l8 8M12 4l-8 8', arrow: 'M3 8h10M9 4l4 4-4 4', undo: 'M6 3 3 6l3 3M3 6h7a3 3 0 0 1 0 7H6', stop: 'M4 4h8v8H4z',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

async function call(name, body = {}) {
  const response = await fetch(`/api/${name}`, { method: 'POST', headers: { 'x-compressly': key }, body: JSON.stringify(body) }).catch(() => { throw new Error('Compressly was closed. Start it again from your terminal.'); });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

let hide;
function tell(message) {
  clearTimeout(hide);
  notice.innerHTML = `<p>${esc(message)}</p><button class="plain" data-act="hush" aria-label="Close message">${icon('close')}</button>`;
  notice.classList.add('on');
  hide = setTimeout(() => notice.classList.remove('on'), 12_000);
}

/** Puts text on the clipboard. A browser that refuses gets a plain text box instead, so the button always does something. */
async function putClipboard(text) {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* this page isn't allowed to use the clipboard, so fall through */ }
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.style.position = 'fixed';
  box.style.top = '-2000px';
  document.body.append(box);
  box.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { copied = false; }
  box.remove();
  return copied;
}

/** The brief for whatever is open, ready to paste into a coding agent. */
function briefNow(what, id) {
  const run = state.run;
  if (!run) return '';
  const command = state.command;
  if (what === 'ask') return askBrief({ project: state.project, wish: run.wish, answer: run.answer, sources: run.sources, rules: state.project?.rules || [], command });
  if (what === 'finding') {
    const finding = run.findings.find((item) => item.id === id);
    return finding ? findingBrief({ project: state.project, finding, command }) : '';
  }
  const change = run.changes.find((item) => item.id === id);
  return change ? changeBrief({ project: state.project, change, diff: diffs[id] || '', command }) : '';
}

/** Redraws a region only when its content really changed, so nothing flickers and focus is kept. */
function paint(target, html) {
  if (!target || target.drawn === html) return false;
  const focus = target.contains(document.activeElement) ? document.activeElement.dataset.keep : '';
  target.innerHTML = html;
  target.drawn = html;
  if (focus) $(`[data-keep="${CSS.escape(focus)}"]`, target)?.focus();
  return true;
}

// ---------- Welcome ----------

function welcomeStep() {
  if (step) return step;
  if (!state.name) return 'name';
  // The bill needs no model, so it can come first. Going anywhere else brings the question back.
  if (!state.provider && !(keyless && view === 'shrink' && tab === 'bill')) return 'connect';
  if (!state.project && !later && !keyless) return 'folder';
  return '';
}

const field = (id, label, attrs = '', hint = '') => `<label class="field" for="${id}"><span>${label}</span><input id="${id}" name="${id}" autocomplete="off" spellcheck="false" ${attrs}>${hint ? `<small>${hint}</small>` : ''}</label>`;

const customFields = `${field('baseUrl', 'Address', 'placeholder="https://provider.com/v1" inputmode="url"')}${field('model', 'Model name', 'placeholder="The name your provider uses"')}${field('contextTokens', 'How many tokens it can read', 'inputmode="numeric" value="200000"')}${field('customKey', 'Key', 'type="password" autocomplete="new-password"', 'Leave empty if it runs on your own computer.')}`;

const connectForm = (button) => `<form data-form="connect" data-kind="savant">
  <div class="kind-savant">${field('key', 'SubQ key', 'type="password" autocomplete="new-password" placeholder="Paste it here"', 'Saved only on this computer. Your code goes to SubQ when you start a job.')}</div>
  <div class="kind-custom" hidden>${customFields}</div>
  <div class="row"><button class="main">${button}</button><button type="button" class="link" data-act="kind">Use another model instead (optional)</button></div>
</form>`;

function found(project) {
  const r = project.remote;
  const github = r.host === 'github.com' ? 'GitHub' : r.host;
  const copy = {
    none: ['off', 'No GitHub copy', 'This project only lives on this computer. That works too.'],
    same: ['on', `In step with ${github}`, `${r.name}, branch ${project.branch}`],
    different: ['warn', `Different from ${github}`, `Your copy of ${project.branch} and the one online don't match. Compressly uses yours.`],
    unpushed: ['off', `Not on ${github} yet`, `${project.branch} hasn't been uploaded to ${r.name}.`],
    unreachable: ['warn', `Couldn't check ${github}`, `${r.name} didn't answer. You can keep going.`],
  }[r.state];
  const fits = project.tokens < state.provider.contextTokens;
  return [
    copy,
    project.changed ? ['warn', plural(project.changed, 'unsaved change'), 'Compressly works from your last commit, so commit these first if you want them included.'] : ['on', 'Everything is committed', `${plural(project.lines, 'line')} of code in ${plural(project.files.length, 'file')}`],
    project.rules.length ? ['on', 'House rules found', project.rules.slice(0, 4).join(', ')] : ['off', 'No house rules found', 'Compressly will match the style of your code.'],
    state.command ? ['on', 'Check command found', state.command] : ['warn', 'No check command found', 'Shrink needs one. You can add it at the top of the next screen.'],
    fits ? ['on', 'Fits in one read', `About ${size(project.tokens)} of ${size(state.provider.contextTokens)} tokens`] : ['warn', 'Bigger than one read', `About ${size(project.tokens)} tokens. The largest documents will be left out first.`],
  ];
}

function drawWelcome(now) {
  const screens = {
    name: () => `<h1>What should I call you?</h1><form data-form="name">${field('name', 'Name', 'maxlength="40"')}<button class="main">Continue</button></form>`,
    connect: () => `<h1>Hi ${esc(state.name)}. Connect Savant.</h1><p>It reads your whole project in one go, so it sees what no single file shows.</p>${connectForm('Connect')}<button class="link" data-act="billfirst">See my AI bill first. It needs no key.</button>`,
    folder: () => `<h1>Where's your project?</h1><p>Pick the folder of a git repository. I won't edit it: I work in a separate copy.</p><div class="row"><button class="main" data-act="pick">${icon('folder')}Choose folder</button><button class="link" data-act="later">Do this later</button></div>${sampleLink}<form data-form="open" class="thin">${field('path', 'Or paste its path', 'placeholder="/Users/you/project"')}<button class="second">Open</button></form>`,
    found: () => `<h1>I found ${esc(state.project.name)}.</h1><ul class="facts">${found(state.project).map(([tone, title, text]) => `<li class="${tone}"><strong>${esc(title)}</strong><span>${esc(text)}</span></li>`).join('')}</ul><div class="row"><button class="main" data-act="enter">Looks right</button><button class="link" data-act="pick">Choose another folder</button></div>`,
  };
  if (app.dataset.mode !== `welcome-${now}`) {
    app.dataset.mode = `welcome-${now}`;
    document.body.className = 'welcome';
    const loose = $('.loose');
    app.innerHTML = '<main class="hello"><canvas class="star"></canvas><div id="step"></div></main>';
    app.prepend(loose || Object.assign(document.createElement('canvas'), { className: 'loose' }));
    press($('.loose'), ['name', 'connect', 'folder', 'found'].indexOf(now) / 3);
    app.drawn = '';
    star($('.star'), { size: 8, color: '#fff' });
  }
  if (paint($('#step'), screens[now]())) $('#step input, #step .main')?.focus({ preventScroll: true });
}

// ---------- The app ----------

const busy = () => state.run && ['packing', 'checking', 'reading', 'working'].includes(state.run.phase);

function drawTop() {
  const p = state.project;
  if (!p) return `<button class="nofolder" data-act="pick">${icon('folder')}<strong>No project folder</strong><span>Choose a folder to start</span></button>`;
  const s = state.status;
  const more = s.state === 'broken' ? '<button class="link why" data-act="why" data-keep="why">See why</button>' : '';
  const word = { unknown: 'Not checked yet', checking: 'Checking', working: 'Working', broken: 'Broken' }[s.state];
  const status = state.command
    ? `<button class="status ${s.state}" data-act="check" data-keep="check" title="Run ${esc(state.command)}" ${s.state === 'checking' ? 'aria-busy="true"' : ''}><i></i>${word}<span>${s.state === 'unknown' ? 'Check now' : s.state === 'checking' ? esc(state.command) : 'Check again'}</span></button>`
    : '<span class="status unknown"><i></i>Nothing to check with</span>';
  return `<button class="project" data-act="pick" data-keep="project" title="${esc(p.root)}">${icon('folder')}<strong>${esc(p.name)}</strong><span>${esc(p.branch || 'no branch')}</span></button>
    <form class="command" data-form="command"><label for="command">Check with</label><input id="command" name="command" data-keep="command" value="${esc(state.command)}" placeholder="npm test" autocomplete="off" spellcheck="false"></form>${more}${status}`;
}

function drawSide() {
  const item = (id, name) => `<button data-act="go" data-view="${id}" data-keep="${id}" ${view === id ? 'aria-current="page"' : ''}>${icon(id)}${name}${busy() && state.run.job === id ? '<em>Running</em>' : ''}</button>`;
  return item('home', 'Home') + Object.entries(JOBS).map(([id, job]) => item(id, job.name)).join('');
}

function drawFoot() {
  const u = state.update;
  const pill = { checking: ['', 'Checking'], latest: ['ok', 'Latest'], update: ['new', `Update to ${u.latest}`], offline: ['', "Couldn't check"] }[u.state];
  return `<button data-act="go" data-view="settings" data-keep="settings" ${view === 'settings' ? 'aria-current="page"' : ''}>${icon('gear')}Settings</button><span class="version ${pill[0]}" title="Version ${esc(u.version)}">${esc(pill[1])}</span>`;
}

function drawFiles() {
  const query = ($('#find')?.value || '').toLowerCase();
  const files = (state.project?.files || []).filter((file) => file.path.toLowerCase().includes(query));
  const sizes = state.run?.sizes || {};
  const rows = files.slice(0, 400).map((file) => {
    const slash = file.path.lastIndexOf('/') + 1;
    const lines = sizes[file.path] ?? file.lines;
    return `<button data-act="file" data-path="${esc(file.path)}" data-keep="file-${esc(file.path)}" title="${esc(file.path)}" ${opened?.path === file.path ? 'aria-current="true"' : ''}><span><b>${esc(file.path.slice(slash))}</b><small>${esc(file.path.slice(0, slash))}</small></span><data class="${lines < file.lines ? 'less' : ''}">${count(lines)}</data></button>`;
  });
  return rows.join('') + (files.length > 400 ? `<p>${count(files.length - 400)} more. Type to narrow it down.</p>` : '') || '<p>No files match.</p>';
}

const hour = new Date().getHours();
const hello = hour < 5 ? 'Still up' : hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening';

const sampleLink = '<button class="link" data-act="sample">No project handy? Try Fastify, a well-known web server</button>';

function homeScreen() {
  const p = state.project;
  return `<section class="home ${p ? '' : 'bare'}">
    <header><canvas class="star" data-star="4"></canvas><h1>${hello}, ${esc(state.name)}.</h1><p>${p ? 'This is your whole project. What should I do with it?' : 'Choose a project folder and I\'ll draw it here.'}</p></header>
    ${p ? `<div class="total"><canvas data-number></canvas><span>lines of code</span><output id="hover">Each square is ${unitText()}</output></div>` : ''}
    ${p ? '<div class="map"><canvas data-map aria-label="Map of the code. The same files are listed in the sidebar."></canvas></div>' : `<button class="drop" data-act="pick">${icon('folder')}<strong>Choose a project folder</strong><span>Any git repository with at least one commit</span></button><p class="quiet">${sampleLink}</p>`}
    <div class="jobs">${Object.entries(JOBS).map(([id, job]) => `<button data-act="go" data-view="${id}" ${p || id === 'shrink' ? '' : 'disabled'}>${icon(id)}<strong>${job.name}</strong><span>${job.line}</span></button>`).join('')}</div>
  </section>`;
}
const unitText = () => { const unit = Math.max(1, Math.ceil(codeFiles().reduce((sum, file) => sum + file.lines, 0) / 5200)); return unit === 1 ? 'one line' : `about ${unit} lines`; };
const codeFiles = () => (state.project?.files || []).filter((file) => file.code);
const linesNow = () => { const sizes = state.run?.sizes || {}; const known = new Set(state.project.files.map((file) => file.path)); return codeFiles().reduce((sum, file) => sum + (sizes[file.path] ?? file.lines), 0) + Object.entries(sizes).reduce((sum, [path, lines]) => sum + (known.has(path) ? 0 : lines), 0); };

/** What the map shows: every file for questions and problems, only code when lines are being removed. */
const mapFiles = () => (['ask', 'protect'].includes(view) && state.run ? state.project.files : codeFiles());

// One click each. The two that look everywhere ask for every part, because one quick look misses too much.
const IDEAS = [
  { text: 'Where do the documents and the code disagree?', deep: true },
  { text: 'Map this codebase into clean black-box modules with small public interfaces. List every circular dependency, god file and cross-file tangle with exact lines, then write an ordered untangling plan where each step passes your tests on its own.', deep: true },
  { text: 'What breaks first if this gets 100 times more users?', deep: false },
  { text: 'Explain this project to someone new.', deep: false },
];

function startScreen(job) {
  const p = state.project;
  if (!p) return `<section class="start"><h1>${JOBS[job].name}</h1><p>Choose a project folder first.</p><button class="main" data-act="pick">${icon('folder')}Choose folder</button></section>`;
  const need = job === 'shrink' && !state.command;
  const label = job === 'ask' ? 'Your question' : 'Anything to focus on? (optional)';
  return `<section class="start"><h1>${JOBS[job].name}</h1><p>${JOBS[job].line}</p>
    <form data-form="run" data-job="${job}">
      <label class="field" for="wish"><span>${label}</span><textarea id="wish" name="wish" rows="3" ${job === 'ask' ? 'required' : ''}></textarea></label>
      ${job === 'ask' ? `<div class="ideas">${IDEAS.map((idea) => `<button type="button" class="second" data-act="idea">${esc(idea.text)}</button>`).join('')}</div>` : ''}
      ${job === 'ask' ? '<label class="tick"><input type="checkbox" name="deep"><span>Go through every part<small>A separate look at each part, so it finds much more. It can take most of an hour on a big project. Without it, you get one quick look.</small></span></label>' : ''}
      ${need ? '<p class="warnline">Shrink needs a command that proves your project works. Type one next to "Check with" at the top, then press Enter.</p>' : ''}
      <div class="row"><button class="main" ${need ? 'disabled' : ''}>${JOBS[job].go}</button><span class="cost">Sends about ${size(p.tokens)} tokens to ${esc(state.provider?.label)}${state.provider?.id === 'savant' ? `, $${Math.max(0.01, p.tokens * 1e-7).toFixed(2)} or less to read` : ''}</span></div>
    </form></section>`;
}

/** What Compressly says about the run. Every number comes from the run itself. */
function say(run) {
  const files = plural(state.project.files.length - run.leftOut.length, 'file');
  const all = [...run.changes, ...run.findings];
  const of = (status) => all.filter((item) => item.status === status).length;
  const saved = run.job === 'shrink' ? -run.changes.filter((c) => c.status === 'kept').reduce((sum, c) => sum + c.delta, 0) : 0;
  if (run.phase === 'packing') return 'Getting your project ready.';
  if (run.phase === 'checking') return 'First I make sure your check passes.';
  if (run.phase === 'reading') return `I'm reading all ${files} at once.`;
  if (run.phase === 'opened') return "It's in your folder, on its own branch.";
  if (run.phase === 'failed') return saved ? `I stopped early, but kept ${plural(saved, 'line')} of savings.` : "I couldn't finish this one.";
  if (run.phase === 'stopped') return saved ? `Stopped. I'd already removed ${plural(saved, 'line')}.` : 'Stopped.';
  if (run.job === 'ask') return run.phase === 'done' ? "Here's what I found." : "I'm writing your answer.";
  if (run.job === 'protect') {
    if (run.phase === 'working') return `I've found ${plural(all.length, 'problem')} so far.`;
    return all.length ? `I found ${plural(all.length, 'problem')}${of('kept') ? ` and fixed ${of('kept')}` : ''}.` : "I didn't find a problem I can prove.";
  }
  if (run.phase === 'working') return run.looked === run.looks && !of('checking') && !of('waiting') ? 'Wrapping up.' : of('checking') ? `I'm testing ${plural(of('checking'), 'change')} now.` : `I'm looking for more. ${of('kept')} kept so far.`;
  if (saved) return `I removed ${plural(saved, 'line')}${of('undone') ? ` and undid what broke` : ''}.`;
  return all.length ? 'Nothing I tried passed your check.' : 'Your code is already tight.';
}
const STATUS = { waiting: 'Waiting', checking: 'Checking', kept: 'Kept', undone: 'Undone', rejected: 'Blocked', open: '' };

function runScreen(job) {
  return `<section class="run ${job}"><div class="runhead"></div><div class="map"><canvas data-map aria-label="${job === 'shrink' ? 'Map of the code, updated as lines are removed' : 'Map of the project. The files that matter are lit. The same files are listed below.'}"></canvas></div><div class="work">${job === 'ask' ? '<article class="answer"></article><div class="detail"></div>' : '<div class="list"></div><div class="detail"></div>'}</div></section>`;
}

/** How much of everything sent was still remembered from an earlier look or question. */
const memory = (run) => (run.usage?.prompt_tokens ? Math.floor((1000 * run.usage.prompt_tokens_details.cached_tokens) / run.usage.prompt_tokens) / 10 : 0);
/** How short the answer is next to what was read for it. Both are counted the same way, so the comparison is fair. */
const shorter = (run) => { const answer = Math.ceil(run.answer.length / 3.5); return `, answered in ${size(answer)} (${count(Math.round(run.tokens / answer))} to 1)`; };

function runHead(run) {
  const kept = [...run.changes, ...run.findings].filter((item) => item.status === 'kept').length;
  const seconds = Math.round(((run.endedAt || Date.now()) - run.startedAt) / 1000);
  const time = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  const facts = [`${size(run.tokens)} tokens in one read${run.job === 'ask' && run.phase === 'done' && run.answer ? shorter(run) : ''}`, run.changedSince ? `${plural(run.changedSince, 'changed file')} added to what it remembered` : '', time, memory(run) ? `${memory(run)}% from memory` : '', run.cost === null ? '' : `$${run.cost.toFixed(2)} at list price`, run.cited && !busy() ? `${run.verified} of ${plural(run.cited, 'quote')} found in your files` : '', run.judged ? `${run.proved} of ${plural(run.judged, 'point')} proved by them` : '', run.pass > 1 ? `pass ${run.pass} of 3` : '', run.looks > 1 ? (busy() ? `${run.looked} of ${run.looks} looks done` : plural(run.looks, 'look')) : '', run.missed ? `${plural(run.missed, 'look')} didn't finish` : '', run.shaky ? 'your check fails at random sometimes, so failures are run twice' : '', run.leftOut.length ? `${plural(run.leftOut.length, 'large document')} left out` : '', run.unreadable && run.job !== 'ask' ? `${plural(run.unreadable, 'answer')} dropped because ${run.unreadable === 1 ? "it couldn't" : "they couldn't"} be confirmed` : ''].filter(Boolean);
  const buttons = busy() ? `<button class="second" data-act="stop" data-keep="stop">${icon('stop')}Stop</button>` : `${kept && run.phase !== 'opened' ? '<button class="main" data-act="finish" data-keep="finish">Open the result</button>' : ''}<button class="second" data-act="again" data-keep="again">${run.job === 'ask' ? 'Start over' : 'Run again'}</button>`;
  const before = codeFiles().reduce((sum, file) => sum + file.lines, 0);
  // Tests are never touched, so savings are measured against the code that could shrink.
  const source = codeFiles().reduce((sum, file) => sum + (file.test ? 0 : file.lines), 0);
  const saved = run.job === 'shrink' ? before - linesNow() : 0;
  return `<div><canvas class="star" data-star="3"></canvas><div><h1 aria-live="polite">${esc(say(run))}</h1><p>${facts.map(esc).join('<span class="dot"></span>')}</p></div></div>
    ${run.job === 'shrink' ? `<div class="total"><canvas data-number></canvas><span>${saved > 0 ? `lines, ${count(saved)} fewer (${((saved / Math.max(1, source)) * 100).toFixed(1)}% of code outside tests)` : 'lines of code'}</span></div>` : ''}
    <div class="row">${buttons}</div>
    ${run.error ? `<pre class="error">${esc(run.error)}</pre>` : ''}
    ${run.phase === 'opened' ? `<p class="good">Your folder is now on ${esc(run.branch)}. Your other branches haven't changed, and nothing was uploaded.</p>` : ''}`;
}

const ago = (since) => { const s = Math.max(0, Math.round((Date.now() - since) / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

/** What each look is doing right now, so a long wait is never a blank screen. */
function drawBoard(run) {
  const said = { waiting: () => 'Waiting', reading: (l) => `Reading, ${ago(l.startedAt)}`, thinking: (l) => `Thinking, ${ago(l.startedAt)}`, writing: (l) => (l.found ? `${l.found} found so far` : 'Writing'), done: (l) => (l.found ? `${l.found} found` : 'Nothing found'), missed: () => "Didn't finish" };
  return `<h2>What I'm doing</h2><ul class="board">${run.board.map((look) => `<li class="${look.status}"><i></i><span>${esc(run.deep ? look.name : look.name[0].toUpperCase() + look.name.slice(1))}</span><em>${run.job === 'ask' && !run.deep && look.status === 'done' ? 'Answered' : said[look.status](look)}</em></li>`).join('')}</ul>`;
}

function drawList(run) {
  if (run.job === 'shrink') {
    if (!run.changes.length) return `<p class="quiet">${busy() ? `Changes appear here one by one as they are found. ${esc(state.provider.label)} thinks before it answers, so a big project can take a few minutes to show its first one.` : run.phase === 'done' ? 'Nothing worth removing. Your code is already tight.' : 'No changes were made.'}</p>`;
    // Once it's finished, what was kept comes first and what was blocked goes last.
    const order = ['kept', 'undone', 'rejected'];
    const shown = busy() ? run.changes : [...run.changes].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.delta - b.delta);
    return shown.map((c) => `<button class="item ${c.status}" data-act="item" data-id="${c.id}" data-keep="${c.id}" ${picked === c.id ? 'aria-current="true"' : ''}><strong>${esc(c.title)}</strong><data>${c.delta ? `${c.delta > 0 ? '+' : '−'}${Math.abs(c.delta)}` : ''}</data><span>${kindName(c.kind)}</span><em>${STATUS[c.status]}</em></button>`).join('');
  }
  if (!run.findings.length) return `<p class="quiet">${busy() ? 'Problems appear here as they are found.' : run.phase === 'done' ? "Nothing found that could be confirmed in your code. That isn't a promise that it's safe." : 'No problems were listed.'}</p>`;
  return run.findings.map((f) => `<button class="item ${f.status}" data-act="item" data-id="${f.id}" data-keep="${f.id}" ${picked === f.id ? 'aria-current="true"' : ''}><strong>${esc(f.title)}</strong><data></data><span class="level ${f.severity}">${severityName(f.severity)}</span><em>${f.status === 'kept' ? 'Fixed' : STATUS[f.status]}</em></button>`).join('');
}

const MOST_ROWS = 2000; // a change across hundreds of files would freeze the window
function drawDiff(text) {
  let line = 0;
  const rows = text.split('\n');
  const rest = rows.length - MOST_ROWS;
  return rows.slice(0, MOST_ROWS).map((row) => {
    if (row.startsWith('diff ')) return `<b>${esc(row.split(' b/').pop())}</b>`;
    if (/^(index|---|\+\+\+|new file|deleted file|similarity|\\)/.test(row)) return '';
    if (row.startsWith('@@')) { line = Number(/\+(\d+)/.exec(row)?.[1] || 1) - 1; return '<hr>'; }
    const tone = row[0] === '+' ? 'add' : row[0] === '-' ? 'cut' : '';
    if (tone !== 'cut') line++;
    return `<div class="${tone}"><i>${tone === 'cut' ? '' : line}</i><span>${esc(row) || ' '}</span></div>`;
  }).join('') + (rest > 0 ? `<b>${plural(rest, 'more line')}. Open the result to read them all.</b>` : '');
}

function drawFile() {
  return `<header><h2>${esc(opened.path)}</h2><button class="plain" data-act="closefile" aria-label="Close file">${icon('close')}</button></header><div class="code" tabindex="0">${opened.text.split('\n').map((row, i) => `<div class="${opened.line === i + 1 ? 'here' : ''}"><i>${i + 1}</i><span>${esc(row) || ' '}</span></div>`).join('')}</div>`;
}

const sourceButton = (s, label = '') => `<button class="source" data-act="file" data-path="${esc(s.path)}" data-line="${s.line}">${label}<b>${esc(s.path)}</b><small>line ${s.line}${s.places ? `, first of ${s.places} like it` : ''}</small><code>${esc(s.quote)}</code></button>`;

function drawDetail(run) {
  if (opened) return drawFile();
  if (busy() && run.board.length && !picked) return drawBoard(run);
  if (run.job === 'ask') return run.sources.length ? `<h2>Where this comes from</h2><div class="sources">${run.sources.map((s, i) => sourceButton(s, `<em>${i + 1}</em>`)).join('')}</div>` : '';
  const item = [...run.changes, ...run.findings].find((entry) => entry.id === picked);
  if (!item) return run.changes.length || run.findings.length ? '<p class="quiet">Choose one on the left to see it.</p>' : '';
  const idle = !busy();
  const canFix = item.fixable && idle && ['open', 'rejected', 'undone'].includes(item.status) && run.phase !== 'opened';
  return `<h2>${esc(item.title)}</h2><p>${esc(item.why)}</p>${item.reason ? `<p class="reason">${esc(item.reason)}</p>` : ''}${item.paths?.length > 1 ? `<p class="cost">Changes ${plural(item.paths.length, 'file')}${item.skipped ? `. ${plural(item.skipped, 'file')} didn't match and ${item.skipped === 1 ? 'was' : 'were'} left alone` : ''}.</p>` : ''}
    ${idle && run.phase !== 'opened' ? `<div class="row">${canFix ? `<button class="main" data-act="fix" data-id="${item.id}" ${state.command ? '' : 'disabled'}>Fix it</button>${state.command ? '' : '<span class="cost">Add a check command at the top first.</span>'}` : ''}${item.status === 'kept' ? `<button class="second" data-act="undo" data-id="${item.id}">${icon('undo')}Undo this</button>` : ''}${idle && run.phase !== 'opened' ? `<button class="second" data-act="copybrief" data-what="${run.job === 'protect' ? 'finding' : 'change'}" data-id="${item.id}" data-keep="copy-${item.id}">Copy for coding agent</button>` : ''}</div>` : ''}
    ${item.sources ? `<div class="sources">${item.sources.map((s) => sourceButton(s)).join('')}</div>` : ''}
    ${diffs[item.id] ? `<div class="code diff" tabindex="0">${drawDiff(diffs[item.id])}</div>` : ''}
    ${item.output ? `<h3>What the check said</h3><pre class="error" data-end>${esc(item.output)}</pre>` : ''}`;
}

/** Turns the answer into simple formatted text. Everything is escaped first, so it can never add its own page code. */
function drawAnswer(run) {
  const earlier = run.earlier.map((item) => `<details><summary>${esc(item.question)}</summary><p>${esc(item.answer).replace(/\n/g, '<br>')}</p></details>`).join('');
  if (!run.answer) return `${earlier}<p class="quiet">${busy() ? 'The answer appears here as it is written.' : ''}</p>`;
  const inline = (text) => text.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[\[(\d+)\]\]/g, (_, n) => `<button class="cite" data-act="cite" data-n="${n}" aria-label="Source ${n}">${n}</button>`).replace(/\[\[[^\]]*(\]\]|$)/g, '');
  const follow = run.phase === 'done' ? `<form data-form="follow"><label class="field" for="follow"><span>Ask a follow-up</span><textarea id="follow" name="wish" data-keep="follow" rows="2" required></textarea></label><button class="second">Ask</button></form>` : '';
  const deeper = run.phase === 'done' && !run.deep && !run.earlier.length ? '<div class="more"><p>This was one quick look, so it can miss things.</p><button class="second" data-act="deeper">Go through every part</button></div>' : '';
  const brief = run.answer && run.phase === 'done' ? `<div class="row"><button class="second" data-act="copybrief" data-what="ask" data-keep="copy-ask">Copy for coding agent</button></div>` : '';
  return `${earlier}<h2>${esc(run.wish)}</h2>${brief}` + esc(run.answer).replace(/&#96;/g, '`').split(/\n{2,}/).map((block) => {
    const rows = block.split('\n');
    if (rows.every((row) => /^\s*([-*]|\d+\.)\s/.test(row))) return `<ul>${rows.map((row) => `<li>${inline(row.replace(/^\s*([-*]|\d+\.)\s/, ''))}</li>`).join('')}</ul>`;
    const title = /^#{1,4}\s+(.*)/.exec(block);
    return title ? `<h3>${inline(title[1])}</h3>` : `<p>${inline(rows.join('<br>'))}</p>`;
  }).join('') + deeper + follow;
}

const brokenScreen = () => `<section class="start wide"><h1>${state.status.state === 'broken' ? 'Your check fails' : 'Your check passes'}</h1><p>${state.status.state === 'broken' ? 'This is the end of what it said, after failing twice in a row. Nothing here was caused by Compressly.' : 'Nothing to fix.'}</p>${state.status.output ? `<pre class="error" data-end>${esc(state.status.output)}</pre>` : ''}</section>`;

const settingsScreen = () => `<section class="start"><h1>Settings</h1><form data-form="name" class="thin">${field('name', 'What should I call you?', `maxlength="40" value="${esc(state.name)}"`)}<button class="second">Save</button></form>
  <h2>Model</h2><p>Connected to <strong>${esc(state.provider.label)}</strong>, which reads up to ${size(state.provider.contextTokens)} tokens at once.</p>${connectForm('Change')}</section>`;

const TABS = { code: 'Code', bill: 'AI bill' };

/** Shrink has two halves. Both stay on the page, so a run keeps updating while the bill is open. */
const shrinkScreen = (code) => `<section class="shrink"><div class="tabs" role="tablist" aria-label="What to shrink">${Object.entries(TABS).map(([id, name]) => `<button role="tab" id="tab-${id}" aria-controls="panel-${id}" data-act="tab" data-tab="${id}">${name}</button>`).join('')}</div>
  <div id="panel-code" role="tabpanel" aria-labelledby="tab-code">${code}</div>
  <div id="panel-bill" role="tabpanel" aria-labelledby="tab-bill"><div class="bill"></div><p class="sr" id="billstatus" role="status"></p></div></section>`;

function drawShrink(main) {
  for (const id of Object.keys(TABS)) {
    const button = $(`#tab-${id}`, main);
    button.setAttribute('aria-selected', String(tab === id));
    button.tabIndex = tab === id ? 0 : -1;
    $(`#panel-${id}`, main).hidden = tab !== id;
  }
  const box = $('.bill', main);
  if (paint(box, billScreen({ ...bill, project: state.project, hasProvider: Boolean(state.provider) }, esc))) dressBill(box, bill.bill);
  const status = $('#billstatus', main);
  const said = billStatus(bill);
  if (status.textContent !== said) status.textContent = said;
}

/** A replay belongs to one period and one read of the logs, so it is dropped when either changes. */
function forgetReplay() {
  replay++;
  Object.assign(bill, { sim: null, simulating: false, simError: '' });
}

async function simulate() {
  if (bill.simulating) return;
  forgetReplay();
  const mine = replay;
  bill.simulating = true;
  draw();
  try {
    const sim = await call('simulate', { days: bill.days });
    if (mine === replay) bill.sim = sim;
  } catch (error) {
    if (mine !== replay) return;
    bill.simError = error.message;
    throw error; // the notice says it too
  } finally {
    if (mine === replay) bill.simulating = false;
    draw();
  }
}

/** Reads or changes the one switch. Its own errors stay beside it, so a bill can still be read. */
async function flip(mode) {
  if (bill.flipping) return;
  Object.assign(bill, { flipping: true, flipError: '' });
  draw();
  try {
    bill.helpers = await call('switch', { mode });
  } catch (error) {
    bill.flipError = error.message;
  } finally {
    bill.flipping = false;
    draw();
  }
}

async function readBill() {
  if (bill.reading) return;
  forgetReplay();
  Object.assign(bill, { reading: true, error: '' });
  draw();
  try {
    bill.bill = await call('bill', { days: bill.days });
  } catch (error) {
    bill.error = error.message;
    throw error; // the notice says it too
  } finally {
    bill.reading = false;
    draw();
  }
}

/** Test results put the failures last, so start there. */
const toEnd = (from) => from.querySelectorAll('[data-end]').forEach((box) => { box.scrollTop = box.scrollHeight; });

function drawMain() {
  const run = state.run?.job === view ? state.run : null;
  const mode = opened && !run ? `file:${opened.path}:${opened.line || ''}` : view === 'home' ? `home:${state.project?.root || ''}` : view === 'settings' ? 'settings' : view === 'broken' ? `broken:${state.status.state}` : run ? `run:${view}:${run.startedAt}` : `start:${view}:${state.project?.root || ''}:${Boolean(state.command)}`;
  const written = $('main').dataset.mode?.startsWith(`start:${view}:`) && $('#wish')?.value; // adding a check command redraws this screen, so keep what was typed
  const main = $('main');
  if (main.dataset.mode !== mode) {
    main.dataset.mode = mode;
    map = null;
    const screen = opened && !run ? `<section class="reader">${drawFile()}</section>` : view === 'home' ? homeScreen() : view === 'settings' ? settingsScreen() : view === 'broken' ? brokenScreen() : run ? runScreen(view) : startScreen(view);
    main.innerHTML = view === 'shrink' ? shrinkScreen(screen) : screen;
    if (written && $('#wish', main)) $('#wish', main).value = written;
    main.scrollTop = 0;
    const canvas = $('[data-map]', main);
    if (canvas && state.project) map = new CodeMap(canvas, {
      onHover: (file) => { const out = $('#hover'); canvas.title = file ? `${file.path}, ${plural(file.lines, 'line')}` : ''; if (out) out.textContent = file ? `${file.path}, ${plural(file.lines, 'line')}` : `Each square is ${unitText()}`; },
      onPick: (file) => showFile(file.path),
    });
    $('.code .here', main)?.scrollIntoView({ block: 'center' });
    toEnd(main);
  }
  if (view === 'shrink') drawShrink(main);
  if (run) {
    const old = $('[data-number]', main)?.value;
    if (paint($('.runhead', main), runHead(run)) && old !== undefined) $('[data-number]', main).value = old;
    if (run.job === 'ask') paint($('.answer', main), drawAnswer(run)); else paint($('.list', main), drawList(run));
    if (paint($('.detail', main), drawDetail(run))) { $('.code .here', main)?.scrollIntoView({ block: 'center' }); toEnd(main); }
  }
  for (const canvas of main.querySelectorAll('[data-star]')) {
    const working = Boolean(run && busy());
    if (canvas.working !== working) { canvas.working = working; star(canvas, { size: Number(canvas.dataset.star), busy: working }); }
  }
  const total = $('[data-number]', main);
  if (total && state.project) number(total, run ? linesNow() : codeFiles().reduce((sum, file) => sum + file.lines, 0), { size: run ? 5 : 8 });
  const item = run?.changes.find((change) => change.id === picked);
  map?.set(run ? mapFiles() : codeFiles(), run?.sizes || {}, { touched: item?.paths[0], ...(run ? traced(run) : {}) });
}

/** The files to light up, and the route to draw through them. */
function traced(run) {
  if (run.job === 'shrink') return {};
  const finding = run.findings.find((entry) => entry.id === picked);
  if (run.job === 'protect') return finding ? { lit: finding.sources.map((source) => source.path), trail: finding.sources } : { lit: run.findings.flatMap((entry) => entry.sources.map((source) => source.path)) };
  // Each line of an answer is one point. The route goes through the sources of the point that was clicked.
  const numbers = [...(run.answer.split('\n')[point] || '').matchAll(/\[\[(\d+)\]\]/g)].map((match) => run.sources[match[1] - 1]).filter(Boolean);
  return numbers.length ? { lit: numbers.map((source) => source.path), trail: numbers } : { lit: run.sources.map((source) => source.path) };
}

function draw() {
  if (!state) return;
  const now = welcomeStep();
  if (now) return drawWelcome(now);
  if (app.dataset.mode !== 'app') {
    app.dataset.mode = 'app';
    document.body.className = '';
    app.innerHTML = `<header class="top"><button class="brand" data-act="go" data-view="home" aria-label="Compressly home"><canvas class="star"></canvas>Compressly</button><div class="bar"></div></header>
      <aside><nav aria-label="Jobs"></nav><label class="find"><span>Files</span><input id="find" placeholder="Find a file" autocomplete="off" spellcheck="false"></label><div class="files"></div><footer></footer></aside><main></main>`;
    star($('.brand .star'), { size: 2 });
  }
  const typing = document.activeElement?.id === 'command';
  if (!typing) paint($('.bar'), drawTop());
  paint($('nav'), drawSide());
  if (state.project) paint($('.files'), drawFiles()); else paint($('.files'), '<p>Your files will be listed here.</p>');
  paint($('aside footer'), drawFoot());
  drawMain();
}

// ---------- What the buttons do ----------

async function showFile(path, line) {
  const { text } = await call('file', { path });
  opened = { path, text, line: Number(line) || 0 };
  if (view === 'settings') view = 'home';
  tab = 'code'; // a file opened from the sidebar belongs to the code half
  draw();
}

async function choose(id) {
  picked = id;
  opened = null;
  draw();
  const { diff } = await call('diff', { id });
  diffs[id] = diff;
  draw();
}

const actions = {
  hush: () => notice.classList.remove('on'),
  billfirst: () => { keyless = true; view = 'shrink'; tab = 'bill'; draw(); },
  later: () => { later = true; step = ''; draw(); },
  enter: () => { step = ''; view = 'home'; draw(); },
  go: ({ view: next }) => { view = next; opened = null; draw(); },
  file: ({ path, line }) => showFile(path, line),
  why: () => { view = 'broken'; opened = null; draw(); },
  closefile: () => { opened = null; draw(); },
  tab: ({ tab: next }) => { tab = next; draw(); },
  readbill: async () => { await readBill(); if (!bill.helpers) await flip('status'); },
  flip: ({ mode }) => flip(mode),
  simulate: () => simulate(),
  shrinkhot() {
    const project = state.project;
    const files = bill.bill?.files || [];
    const code = new Set((project?.files || []).filter((file) => file.code && !file.test).map((file) => file.path));
    const hot = project ? files.filter((item) => item.project === project.name && code.has(item.path)).slice(0, 10).map((item) => item.path) : [];
    tab = 'code';
    opened = null;
    draw();
    const wish = $('#wish');
    if (wish && hot.length) {
      wish.value = `Start with the files Claude Code reads most: ${hot.join(', ')}`;
      wish.focus();
    } else if (!wish) {
      tell('Stop or leave the current Shrink run to start a new one on these files.');
    }
  },
  item: ({ id }) => choose(id),
  cite: ({ n }) => { const s = state.run.sources[n - 1]; point = state.run.answer.split('\n').findIndex((row) => row.includes(`[[${n}]]`)); return s && showFile(s.path, s.line); },
  sample: async () => { tell('Getting a copy of Fastify. This takes a few seconds.'); await call('sample'); await fresh(); entered(); },
  check: () => call('check'),
  stop: () => call('stop'),
  finish: () => call('finish'),
  again: async () => { picked = ''; diffs = {}; opened = null; const { branch } = await call('leave'); if (branch) tell(`Your kept changes are saved on the branch ${branch}.`); },
  undo: async ({ id }) => { await call('undo', { id }); delete diffs[id]; draw(); },
  fix: async ({ id }) => { await call('fix', { id }); await choose(id); },
  async pick() {
    const before = state.project;
    await call('pick');
    if (state.project && state.project !== before && state.project.root !== before?.root) entered();
  },
  kind(_, button) {
    const form = button.closest('form');
    const custom = form.dataset.kind === 'savant';
    form.dataset.kind = custom ? 'custom' : 'savant';
    $('.kind-savant', form).hidden = custom;
    $('.kind-custom', form).hidden = !custom;
    button.textContent = custom ? 'Use Savant' : 'Use another model instead (optional)';
    $(`.kind-${form.dataset.kind} input`, form).focus();
  },
  idea(_, button) {
    const idea = IDEAS.find((item) => item.text === button.textContent);
    if (!idea) return;
    $('#wish').value = idea.text;
    $('[name=deep]').checked = idea.deep;
    $('#wish').focus();
  },
  async copybrief(_, button) {
    const text = briefNow(button.dataset.what, button.dataset.id);
    if (!text) return tell('There is nothing to copy yet.');
    if (!await putClipboard(text)) return tell('This browser would not let me copy. Select the text and copy it by hand.');
    const was = button.textContent;
    button.textContent = 'Copied';
    setTimeout(() => { if (button.isConnected) button.textContent = was; }, 1800);
  },
  deeper: async () => { const { wish } = state.run; opened = null; point = -1; await call('run', { job: 'ask', wish, deep: true }); },
};

function entered() { step = 'found'; view = 'home'; picked = ''; opened = null; diffs = {}; draw(); }

const forms = {
  name: async (data) => { await call('name', data); },
  connect: (data, form) => (form.dataset.kind === 'custom' ? call('connect', { ...data, kind: 'custom', key: data.customKey }) : call('connect', { kind: 'savant', key: data.key })),
  open: async (data) => { await call('open', data); await fresh(); entered(); },
  command: async (data) => { document.activeElement.blur(); await call('command', data); },
  run: async (data, form) => { picked = ''; diffs = {}; opened = null; point = -1; await call('run', { job: form.dataset.job, wish: data.wish, deep: Boolean(data.deep) }); },
  follow: async (data) => { opened = null; point = -1; await call('run', { job: 'ask', wish: data.wish, follow: true }); },
};

/** Waits for the next picture of the state, so a new project is on screen before we talk about it. */
const fresh = () => new Promise((resolve) => waiting.push(resolve));
const waiting = [];

async function during(button, work) {
  button?.setAttribute('aria-busy', 'true');
  if (button) button.disabled = true;
  try { await work(); } catch (error) { tell(error.message); } finally { if (button) { button.disabled = false; button.removeAttribute('aria-busy'); } }
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-act]');
  if (!button) return;
  const slow = ['pick', 'sample', 'deeper', 'fix', 'undo', 'finish', 'again'].includes(button.dataset.act);
  during(slow ? button : null, async () => {
    await actions[button.dataset.act](button.dataset, button);
  });
});
document.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  during(form.querySelector('button:not([type=button])'), () => forms[form.dataset.form](Object.fromEntries(new FormData(form)), form));
});
document.addEventListener('input', (event) => { if (event.target.id === 'find') paint($('.files'), drawFiles()); });
document.addEventListener('change', (event) => { if (event.target.name === 'billdays') { bill.days = Number(event.target.value); forgetReplay(); draw(); } });
// Arrow keys move between the two Shrink tabs, as tabs do elsewhere.
document.addEventListener('keydown', (event) => {
  if (event.target.getAttribute?.('role') !== 'tab') return;
  const ids = Object.keys(TABS);
  const here = ids.indexOf(event.target.dataset.tab);
  const next = { ArrowLeft: here - 1, ArrowRight: here + 1, Home: 0, End: ids.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  tab = ids.at(next % ids.length);
  draw();
  $(`#tab-${tab}`)?.focus(); // gone when the Code tab first asks to connect a model
});
// Clicking away from the check command saves it too, so it never quietly disappears.
document.addEventListener('change', (event) => { if (event.target.id === 'command') event.target.form.requestSubmit(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && opened) { opened = null; draw(); } });

let lastRoot;
const events = new EventSource(`/api/events?key=${key}`);
events.onmessage = (event) => {
  state = JSON.parse(event.data);
  const root = state.project?.root;
  if (lastRoot !== undefined && root && root !== lastRoot && !step) { lastRoot = root; step = 'found'; view = 'home'; opened = null; picked = ''; diffs = {}; }
  lastRoot = root || '';
  draw();
  while (waiting.length) waiting.pop()();
};
events.onerror = () => { if (events.readyState === EventSource.CLOSED) tell('Compressly was closed. Start it again from your terminal.'); };
setInterval(() => { if (state && busy()) draw(); }, 1000); // keeps the clock moving
