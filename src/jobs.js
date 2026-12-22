// Runs the three jobs: Shrink, Protect and Ask.
import { git } from './shell.js';
import { Workshop } from './workshop.js';
import { pack, packSince, buildMessages, sortMessages, planLooks } from './prompts.js';
import { stream, jsonLines, costOf } from './model.js';
import { redact } from './guard.js';
import { readProject } from './repo.js';
import { filesAt, lastBase, rememberBase } from './base.js';
import { secondOpinion, excerpt } from './second.js';

export const JOBS = ['shrink', 'protect', 'ask'];
const KINDS = new Set(['duplicate', 'unused', 'simplify', 'slow']);
const SEVERITY = ['high', 'medium', 'low'];
const plain = (value, limit) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);
// The code a pass could still shrink. Tests are never edited, so they don't count.
const sourceLines = (files) => files.reduce((sum, file) => sum + (file.code && !file.test ? file.lines : 0), 0);
const SMALLEST_GAIN = 20; // a pass that removes less than this, and less than 0.2% of the code, ends Shrink
const LAST_PASS = 3;
const MOST_EARLIER = 6; // how many earlier questions a follow-up remembers
const MOST_LOOKS = 8; // looks read at the same time, if the project is small enough
const TRIED_TITLES = 40; // how many changes already undone are named at the end of a request

export class Run {
  constructor({ project, provider, job, wish, check, deep = false, earlier = [], hot = [], onChange }) {
    // earlier holds the questions and answers before this one, so a follow-up can build on them.
    Object.assign(this, { project, provider, job, wish: plain(wish, 4000), command: check, deep: job === 'ask' && deep, earlier: earlier.slice(-MOST_EARLIER), hot: Array.isArray(hot) ? hot : [], notify: onChange });
    this.stopper = new AbortController();
    // looks, looked and missed count every look of every pass: how many were planned, how many ran to their end
    // (whether or not an answer arrived), and how many of those were lost. They only grow, so the numbers stay
    // true when Shrink reads the project again.
    this.state = { job, wish: this.wish, phase: 'packing', pass: 1, tokens: 0, leftOut: [], changedSince: 0, changes: [], findings: [], answer: '', sources: [], cited: 0, verified: 0, judged: 0, proved: 0, deep: this.deep, earlier: this.earlier, sizes: {}, unreadable: 0, missed: 0, looks: 0, looked: 0, board: [], shaky: false, error: '', branch: '', usage: null, cost: null, startedAt: Date.now(), endedAt: 0 };
    this.queue = [];
    this.seen = new Set(); // edits already tried, so no pass offers the same change twice
    this.lock = Promise.resolve(); // only one thing may touch the copy at a time
  }

  set(patch) { Object.assign(this.state, patch); this.notify(); }
  count(usage) {
    const sum = this.state.usage || { prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } };
    sum.prompt_tokens += usage.prompt_tokens || 0;
    sum.completion_tokens += usage.completion_tokens || 0;
    sum.prompt_tokens_details.cached_tokens += usage.prompt_tokens_details?.cached_tokens || 0;
    this.set({ usage: sum, cost: costOf(sum, this.provider.price) });
  }
  stop() { this.stopper.abort(new Error('Stopped.')); }
  alone(work) { const next = this.lock.then(work); this.lock = next.catch(() => {}); return next; }

  async start() {
    try {
      if (this.job === 'shrink') {
        await this.prepare();
        await this.shrink();
      } else {
        const { open, tokens } = await this.opener(this.project.files, 1);
        const looks = this.beginPass(planLooks(this.project.files, this.job, this.deep), 1);
        if (this.job === 'protect') await this.protect(looks, open, tokens);
        else if (this.deep) await this.askDeep(looks, open, tokens);
        else await this.ask(looks[0], open);
        if (this.job === 'ask') await this.doubt();
      }
      // Stopping only ends Shrink quietly, and a stopped run must not report itself as finished.
      this.set({ phase: this.stopper.signal.aborted ? 'stopped' : 'done' });
    } catch (error) {
      const stopped = this.stopper.signal.aborted;
      this.set({ phase: stopped ? 'stopped' : 'failed', error: stopped ? '' : error.message });
    }
    this.set({ endedAt: Date.now() });
  }

  /**
   * Packs one reading of the project and builds the request for each of its looks. Every request in a pass starts
   * with the same text, so the provider reads the project once and the rest of the pass is nearly free.
   */
  async opener(files, pass) {
    const packed = await this.packWarm(files, pass > 1 ? this.shop.dir : this.project.root);
    this.set({ tokens: packed.tokens, leftOut: packed.leftOut, changedSince: packed.changed?.length || 0 });
    const open = (look) => stream(this.provider, buildMessages(packed, this.deep ? 'deep' : this.job, this.wish, this.focusFor(look, pass), this.earlier), {
      signal: this.stopper.signal, cacheKey: packed.cacheKey, tokens: packed.tokens, onUsage: (usage) => this.count(usage),
      onSent: () => { if (look.card.status === 'waiting') { Object.assign(look.card, { status: 'reading', startedAt: Date.now() }); this.set({}); } },
      onThinking: () => { look.loaded?.(); if (look.card.status === 'reading') { look.card.status = 'thinking'; this.set({}); } },
    });
    return { open, tokens: packed.tokens };
  }

  /**
   * Starts from the project as Savant last read it, when that still makes sense, so it doesn't have to read it again.
   * Otherwise from the latest commit, and if too much changed since then, from the files as they are.
   */
  async packWarm(files, folder) {
    const { root, head } = this.project;
    for (const commit of new Set([this.base || await lastBase(root), head])) {
      const before = commit && await filesAt(folder, files, commit);
      const packed = before && packSince(before, files, this.provider.contextTokens);
      if (!packed) continue;
      this.base = commit;
      await rememberBase(root, commit).catch(() => {}); // only a shortcut, so a full disk must not stop the job
      return packed;
    }
    return pack(files, this.provider.contextTokens);
  }

  /** Gives a pass's looks their cards. The board only ever shows the pass that is running now. */
  beginPass(looks, pass) {
    for (const look of looks) look.card = { name: look.name, status: 'waiting', found: 0, startedAt: 0 };
    this.set({ pass, phase: 'reading', looks: this.state.looks + looks.length, board: looks.map((look) => look.card) });
    return looks;
  }

  /**
   * What one look is told to concentrate on. From the second pass the end of the request also says what was already
   * tried, so it isn't offered again. It stays at the end: putting it before the project would change the shared
   * start of every request and throw away what the provider already read.
   */
  focusFor(look, pass) {
    const tried = pass > 1 ? this.triedTitles() : '';
    return [look.focus, tried].filter(Boolean).join('\n\n');
  }

  /** One short line each for the changes that were undone or blocked, newest last. Titles come from a model. */
  triedTitles() {
    const gone = this.state.changes.filter((change) => change.status === 'undone' || change.status === 'rejected');
    if (!gone.length) return '';
    const list = gone.slice(-TRIED_TITLES).map((change) => `- ${plain(change.title, 90)}`);
    return `I already tried these and they were undone or blocked. Don't offer them again unless your edit is different:\n${list.join('\n')}`;
  }

  /** How many lines the kept changes have taken away so far. */
  keptLines() {
    return this.state.changes.filter((change) => change.status === 'kept').reduce((sum, change) => sum - change.delta, 0);
  }

  /** Opens the separate copy and proves the check passes before anything is touched. */
  async prepare() {
    if (this.shop) return;
    if (!this.command) throw new Error('Compressly needs a command that proves your project works, such as npm test. Add one at the top, then try again.');
    this.set({ phase: 'checking' });
    const shop = await Workshop.open(this.project, this.job);
    const result = await shop.check(this.command, this.stopper.signal);
    if (!result.ok) {
      await shop.close();
      if (result.reason === 'stopped') throw new Error('Stopped.');
      const why = result.reason === 'timeout' ? 'took longer than 10 minutes' : "doesn't pass yet, even before any change";
      throw Object.assign(new Error(`${this.command} ${why}. Fix that first, so a passing check means something.\n\n${redact(result.output).clean.slice(-1500)}`));
    }
    this.shop = shop;
    this.set({ branch: shop.branch, shaky: Boolean(result.shaky) });
  }

  /** Runs every look, a few at a time, and puts what they find in one line to be tested. */
  async readLooks(looks, open, tokens, found) {
    const atOnce = Math.min(MOST_LOOKS, Math.max(1, Math.floor(4_400_000 / tokens))); // src/pace.js keeps them under the limits
    const problems = [];
    const rest = [...looks];
    const read = async (look) => {
      try {
        for await (const raw of jsonLines(open(look), () => this.set({ unreadable: this.state.unreadable + 1 }))) {
          look.card.status = 'writing';
          if (found(raw)) look.card.found++;
        }
        look.card.status = 'done';
      } catch (error) {
        if (this.stopper.signal.aborted) throw error;
        // A dropped connection often works the second time, so the look goes to the back of the line once.
        if (error.passing && !look.again) { look.again = true; look.card.status = 'waiting'; rest.push(look); return this.set({}); }
        Object.assign(look.card, { status: 'missed', reason: error.message });
        problems.push(error);
      }
      this.set({ looked: this.state.looked + 1 });
    };
    const worker = async () => { while (rest.length && !this.stopper.signal.aborted) await read(rest.shift()); };
    // The first look loads the project. Once Savant starts thinking it has read everything, and the others can reuse
    // that: measured on 863,401 tokens, the next request took all but 41 of them from memory. The timer is for
    // providers that never say they are thinking.
    const opening = rest.shift();
    const loaded = new Promise((resolve) => { opening.loaded = resolve; });
    const first = read(opening);
    let timer;
    await Promise.race([first, loaded, new Promise((resolve) => { timer = setTimeout(resolve, 15_000 + tokens / 50); })]);
    clearTimeout(timer);
    await Promise.all([first.then(worker), ...Array.from({ length: atOnce - 1 }, worker)]);
    if (problems.length) this.set({ missed: this.state.missed + problems.length });
    if (problems.length === looks.length) throw problems[0];
  }

  /**
   * Shrink works in passes. Once a pass has ended (every look read, every change tested) the copy is read again as
   * it now is, the repeated code is counted again, and another pass plans fresh looks. It stops when a pass barely
   * helped, after the third pass, when the person stops, or when a whole pass was lost.
   */
  async shrink() {
    let pass = 1;
    let files = this.project.files;
    while (true) {
      const before = this.keptLines();
      const { open, tokens } = await this.opener(files, pass);
      const looks = this.beginPass(planLooks(files, 'shrink', false, pass === 1 ? this.hot : []), pass);
      let lost = false;
      try {
        await this.runPass(looks, open, tokens);
      } catch (error) {
        if (pass === 1) throw error; // nothing is saved yet, so the person is shown why it failed
        lost = true; // a lost pass 2 or 3 must never lose or hide what the passes before it kept
      }
      // The limit is 0.2% of the code, but never less than 20 lines: a tiny project would stop after one change.
      const kept = this.keptLines() - before;
      const limit = Math.max(SMALLEST_GAIN, Math.round(sourceLines(files) * 0.002));
      if (lost || this.stopper.signal.aborted || pass >= LAST_PASS || kept < limit) break;
      pass++;
      // Read the copy again as it now is, by the same rules as the first reading: secret files and generated files
      // are skipped, and keys are hidden before anything is sent. The person's own folder is never read here.
      files = (await this.alone(() => readProject(this.shop.dir))).files;
    }
  }

  /** Reads every look of one pass and tests the changes they find as they arrive. */
  async runPass(looks, open, tokens) {
    let finished = false;
    let wake = () => {};
    const reader = (async () => {
      try {
        await this.readLooks(looks, open, tokens, (raw) => {
          // An idea without any edits can't be tried, so it's counted as unreadable and not listed.
          if (!Array.isArray(raw.edits) || !raw.edits.length) { this.set({ unreadable: this.state.unreadable + 1 }); return false; }
          // Looks overlap, and later passes see the same code, so the same change can come back more than once.
          // Only the first one counts.
          const same = JSON.stringify(raw.edits);
          if (this.seen.has(same)) return false;
          this.seen.add(same);
          const change = {
            id: `c${this.state.changes.length + 1}`, status: 'waiting', reason: '', delta: 0, paths: [],
            kind: KINDS.has(raw.kind) ? raw.kind : 'simplify', title: plain(raw.title, 90) || 'Untitled change', why: plain(raw.why, 400),
          };
          this.queue.push({ change, raw });
          this.state.changes.push(change);
          this.set({ phase: 'working' });
          wake();
          return true;
        });
      } finally { finished = true; wake(); }
    })();
    reader.catch(() => {}); // reported below, after finished work is safely saved
    while (!finished || this.queue.length) {
      if (this.stopper.signal.aborted) break;
      // Savant writes faster than most checks run, so waiting changes are checked together.
      const batch = this.queue.splice(0, 8);
      if (batch.length) await this.alone(() => this.tryBatch(batch));
      else await new Promise((resolve) => { wake = resolve; if (finished || this.queue.length) resolve(); });
    }
    for (const { change } of this.queue) Object.assign(change, { status: 'undone', reason: 'You stopped before it was checked.' });
    await reader;
  }

  /**
   * Applies a group and checks it once. If the check fails, splits the group to find the change that broke it.
   * Checks are slow, so none is run when its answer is already known.
   */
  async tryBatch(batch, knownToFail = false) {
    const start = await this.shop.head();
    const applied = [];
    for (const item of batch) {
      try {
        Object.assign(item.change, await this.shop.apply(item.raw, { mustShrink: this.job === 'shrink' }), { status: 'checking', reason: '' });
        applied.push(item);
      } catch (error) {
        await this.shop.backTo('HEAD');
        Object.assign(item.change, { status: 'rejected', reason: error.message });
      }
    }
    if (!applied.length) return this.set({});
    const alone = applied.length === 1;
    this.set({ sizes: await this.shop.sizes() });
    // A group that fails is split and checked again anyway, so only a single change needs the second opinion.
    const result = knownToFail && !alone ? { ok: false } : await this.shop.check(this.command, this.stopper.signal, alone || this.state.shaky);
    if (result.shaky) this.state.shaky = true;
    if (result.ok) {
      for (const { change } of applied) change.status = 'kept';
      return this.set({});
    }
    await this.shop.backTo(start);
    this.set({ sizes: await this.shop.sizes() });
    if (result.reason === 'stopped' || alone) {
      const reason = result.reason === 'stopped' ? 'You stopped before it was checked.' : result.reason === 'timeout' ? 'The check took too long with it.' : 'The check failed with it, so it was undone.';
      for (const { change } of applied) Object.assign(change, { status: 'undone', reason, output: redact(result.output).clean.slice(-3000) });
      return this.set({});
    }
    const middle = Math.ceil(applied.length / 2);
    const [first, second] = [applied.slice(0, middle), applied.slice(middle)];
    await this.tryBatch(first);
    // If the whole first half was kept, adding the second half gives exactly what just failed.
    await this.tryBatch(second, first.every(({ change }) => change.status === 'kept'));
  }

  /**
   * Keeps only sources whose quote really is in the file, and finds the true line number itself. A quote can hold
   * the lines just above it, which tells two equal lines apart. The last line is the one that is shown.
   */
  verify(source) {
    const file = this.project.files.find((item) => item.path === source?.path);
    const squeeze = (text) => text.replace(/\s+/g, ' ').trim();
    const wanted = String(source?.quote || '').split('\n').map(squeeze).filter(Boolean);
    const last = wanted.at(-1);
    if (!file || !last || last.length < 3) return null;
    const lines = redact(file.text).clean.split('\n');
    const short = lines.map(squeeze);
    const written = short.flatMap((line, i) => (line ? [i] : [])); // empty lines never count
    const follows = (n) => wanted.slice(0, -1).every((line, i) => short[written[n - wanted.length + 1 + i]]?.includes(line));
    // A whole line is a better match than a piece of one.
    const places = (fits) => written.filter((at, n) => fits(short[at]) && follows(n));
    const whole = places((line) => line === last);
    const found = whole.length ? whole : places((line) => line.includes(last));
    if (!found.length) return null;
    return { path: file.path, line: found[0] + 1, quote: lines[found[0]].trim().slice(0, 240), ...(found.length > 1 && { places: found.length }) };
  }

  async protect(looks, open, tokens) {
    // Leaked keys are found here on this computer, and the key itself is never shown or sent.
    for (const file of this.project.files) {
      if (file.test) continue;
      for (const { kind, line } of redact(file.text).found) {
        this.state.findings.push({ id: `f${this.state.findings.length + 1}`, severity: 'high', title: `${/^[AEIOU]/.test(kind) ? 'An' : 'A'} ${kind} is saved in your code`, why: 'Anyone who can see this repository can use it. Cancel the key where you made it, then load the new one from your environment. Deleting the line is not enough, because git remembers it.', sources: [{ path: file.path, line, quote: `${kind}, hidden` }], fixable: false, status: 'open', reason: '', paths: [] });
      }
    }
    this.set({});
    const seen = new Set();
    await this.readLooks(looks, open, tokens, (raw) => {
      const given = Array.isArray(raw.sources) ? raw.sources : [];
      const sources = given.map((source) => this.verify(source)).filter(Boolean);
      // A finding that can't be pointed to is not shown as fact.
      if (!sources.length || sources.length < given.length) { this.set({ unreadable: this.state.unreadable + 1 }); return false; }
      const same = sources.map((source) => `${source.path}:${source.line}`).sort().join(' ');
      if (seen.has(same)) return false; // two looks can find the same problem
      seen.add(same);
      this.state.findings.push({
        id: `f${this.state.findings.length + 1}`, severity: SEVERITY.includes(raw.severity) ? raw.severity : 'medium', title: plain(raw.title, 100), why: plain(raw.why, 700),
        sources, fixable: Array.isArray(raw.edits) && raw.edits.length > 0, status: 'open', reason: '', paths: [], raw,
      });
      this.state.findings.sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity));
      this.set({ phase: 'working' });
      return true;
    });
  }

  async fix(id) {
    const finding = this.state.findings.find((item) => item.id === id);
    if (!finding?.fixable || !['open', 'rejected', 'undone'].includes(finding.status)) throw new Error("That one can't be fixed automatically.");
    if (this.state.phase === 'opened') throw new Error('The result is already open in your folder. Run Protect again to fix more.');
    if (this.stopper.signal.aborted) this.stopper = new AbortController();
    finding.status = 'checking';
    this.set({});
    const phase = this.state.phase;
    try {
      await this.alone(async () => { await this.prepare(); await this.tryBatch([{ change: finding, raw: finding.raw }]); });
    } catch (error) {
      Object.assign(finding, { status: 'open', reason: error.message });
      throw error;
    } finally { this.set({ phase }); }
  }

  async ask(look, open) {
    const answerOnce = async () => { for await (const piece of open(look)) this.set({ phase: 'working', answer: this.state.answer + piece }); };
    await answerOnce().catch((error) => {
      if (!error.passing || this.stopper.signal.aborted) throw error;
      // A dropped connection often works the second time. The half answer goes, so nothing is said twice.
      look.card.status = 'waiting';
      this.set({ phase: 'reading', answer: '' });
      return answerOnce();
    });
    look.card.status = 'done';
    this.cite();
  }

  /** Answers one big question in parts, side by side. Each point arrives on its own and has to bring its proof. */
  async askDeep(looks, open, tokens) {
    const seen = new Set();
    await this.readLooks(looks, open, tokens, (raw) => {
      const point = String(raw.point || '').replace(/\[\[|\]\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 1200);
      const sources = Array.isArray(raw.sources) ? raw.sources : [];
      const real = sources.map((source) => this.verify(source));
      // A point is only shown if everything it quotes is really there.
      if (!point || !real.length || real.includes(null)) { this.set({ unreadable: this.state.unreadable + 1 }); return false; }
      const same = real.map((source) => `${source.path}:${source.line}`).sort().join(' ');
      if (seen.has(same)) return false; // two parts can notice the same thing
      seen.add(same);
      const numbers = real.map((source) => {
        const at = this.state.sources.findIndex((item) => item.path === source.path && item.line === source.line);
        return `[[${at < 0 ? this.state.sources.push(source) : at + 1}]]`;
      });
      this.state.cited += real.length;
      this.state.verified += real.length;
      this.set({ phase: 'working', answer: `${this.state.answer}${this.state.answer && '\n'}- ${point} ${[...new Set(numbers)].join(' ')}` });
      return true;
    });
    if (!this.state.answer) this.set({ answer: "I read every part of the project and found nothing that answers this." });
    else await this.sort();
  }

  /**
   * Looks at different parts often notice the same thing, and they can't know which one matters most. So the points
   * are put in order once all of them are in. Only numbers come back, so nothing can be added or reworded here, and
   * a point that wasn't mentioned keeps its place at the end.
   */
  async sort() {
    const rows = this.state.answer.split('\n');
    if (rows.length < 3) return;
    const card = { name: 'putting what matters first', status: 'thinking', found: 0, startedAt: Date.now() };
    this.set({ board: [...this.state.board, card] });
    const points = rows.map((row) => ({
      text: row.slice(2).replace(/ ?\[\[\d+\]\]/g, ''),
      places: [...row.matchAll(/\[\[(\d+)\]\]/g)].map((match) => this.state.sources[match[1] - 1]).map(({ path, line }) => `${path}:${line}`),
    }));
    const left = new Set(rows.keys());
    const take = (number) => Number.isInteger(number) && left.delete(number - 1);
    const main = [];
    const small = [];
    try {
      for await (const { keep, same, small: minor } of jsonLines(stream(this.provider, sortMessages(this.wish, points), { signal: this.stopper.signal, onUsage: (usage) => this.count(usage) }))) {
        if (!take(keep)) continue;
        for (const number of Array.isArray(same) ? same : []) take(number);
        (minor === true ? small : main).push(rows[keep - 1]);
      }
    } catch (error) {
      if (this.stopper.signal.aborted) throw error; // otherwise the order is only a bonus, and the answer is complete without it
    }
    card.status = 'done';
    main.push(...[...left].map((at) => rows[at]));
    const answer = [main.join('\n'), small.length && main.length ? `### Smaller things\n\n${small.join('\n')}` : small.join('\n')].filter(Boolean).join('\n\n');
    // The numbers follow the new order, and sources that only a repeat used are gone.
    const used = [];
    let cited = 0;
    const numbered = answer.replace(/\[\[(\d+)\]\]/g, (_, number) => {
      cited++;
      const source = this.state.sources[number - 1];
      return `[[${used.includes(source) ? used.indexOf(source) + 1 : used.push(source)}]]`;
    });
    this.set({ answer: numbered, sources: used, cited, verified: cited });
  }

  /** Swaps every quote in the answer for a number, after checking that the quote is really in that file. */
  cite() {
    const sources = [];
    let cited = 0;
    let verified = 0;
    // Numbers are only given out here, so any the model wrote itself are dropped. A quoted line may itself end with ].
    const answer = this.state.answer.replace(/\[\[\d+\]\]/g, '').replace(/\[\[([^\]]+?)::([\s\S]+?)\]\](?!\])/g, (_, path, quote) => {
      cited++;
      const found = this.verify({ path: path.trim(), quote });
      if (!found) { this.state.unreadable++; return ' [source not found]'; }
      verified++;
      const at = sources.findIndex((item) => item.path === found.path && item.line === found.line);
      return `[[${at < 0 ? sources.push(found) : at + 1}]]`;
    }).replace(/[ \t]*\n[ \t]*(?=\[\[\d+\]\])/g, ' '); // numbers stay on the line of the claim they prove
    this.set({ answer, sources, cited, verified });
  }

  /** Asks for a second opinion on every point that has quotes, and says so next to the ones that aren't proved. */
  async doubt() {
    const rows = this.state.answer.split('\n');
    const texts = new Map();
    const textOf = (path) => { if (!texts.has(path)) texts.set(path, redact(this.project.files.find((file) => file.path === path).text).clean); return texts.get(path); };
    const points = rows.flatMap((row, at) => {
      const numbers = [...new Set([...row.matchAll(/\[\[(\d+)\]\]/g)].map((match) => Number(match[1])))];
      if (!numbers.length) return [];
      return [{ at, statement: row.replace(/ ?\[\[\d+\]\]/g, '').replace(/^\s*([-*]|\d+\.)\s+/, ''), excerpts: numbers.map((n) => this.state.sources[n - 1]).map(({ path, line }) => excerpt(path, textOf(path), line)) }];
    });
    const chances = await secondOpinion(this.provider, points, this.stopper.signal);
    if (this.stopper.signal.aborted) return;
    chances.forEach((chance, i) => { if (chance !== null && chance < 0.5) rows[points[i].at] += " (Check this one yourself: its quotes don't prove it alone.)"; });
    const judged = chances.filter((chance) => chance !== null);
    this.set({ answer: rows.join('\n'), judged: judged.length, proved: judged.filter((chance) => chance >= 0.5).length });
  }

  item(id) { return [...this.state.changes, ...this.state.findings].find((entry) => entry.id === id); }

  async diff(id) {
    const item = this.item(id);
    if (!item?.commit || !['kept', 'checking'].includes(item.status)) return '';
    // Read from the project itself, because the separate copy is gone once the result is opened.
    const text = await git(this.project.root, ['show', '--format=', '--no-color', '--no-ext-diff', '-U3', item.commit]).catch(() => '');
    return redact(text).clean;
  }

  async undo(id) {
    const item = this.item(id);
    if (!this.shop) throw new Error('The result is already open in your folder. Use git revert to undo one change.');
    if (item?.status !== 'kept' || this.state.phase === 'working' && this.job === 'shrink') throw new Error('Wait for the current run to finish, then undo it.');
    await this.alone(async () => {
      const start = await this.shop.head();
      await this.shop.undo(item.commit);
      const result = await this.shop.check(this.command);
      if (!result.ok) { await this.shop.backTo(start); throw new Error('Other changes depend on this one, so it stays.'); }
      Object.assign(item, { status: 'undone', reason: 'You undid it.' });
      this.set({ sizes: await this.shop.sizes() });
    });
  }

  /** Puts the person on the new branch. It never changes their main branch and never uploads anything. */
  async finish() {
    const { root } = this.project;
    const kept = [...this.state.changes, ...this.state.findings].some((item) => item.status === 'kept');
    if (!kept || !this.shop) throw new Error('There are no kept changes to open.');
    if ((await git(root, ['status', '--porcelain', '--untracked-files=no'])).trim()) throw new Error('Your folder has unsaved changes. Commit them first, then try again.');
    await this.alone(async () => { await this.shop.close(); await git(root, ['switch', '-q', this.state.branch]); });
    this.shop = null;
    this.set({ phase: 'opened' });
  }

  async close() {
    this.stop();
    await this.lock;
    const kept = this.shop ? await this.shop.close() : false;
    this.shop = null;
    return kept ? this.state.branch : ''; // where any kept work still lives
  }

  /** What the screen needs, without the raw edits. */
  view() {
    const trim = ({ raw, output, ...rest }) => ({ ...rest, output: rest.status === 'undone' ? output : undefined });
    return { ...this.state, changes: this.state.changes.map(trim), findings: this.state.findings.map(trim) };
  }
}
