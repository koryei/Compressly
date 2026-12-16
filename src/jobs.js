// Runs the three jobs: Shrink, Protect and Ask.
import { git } from './shell.js';
import { Workshop } from './workshop.js';
import { pack, buildMessages, planLooks } from './prompts.js';
import { stream, jsonLines, costOf } from './model.js';
import { redact } from './guard.js';

export const JOBS = ['shrink', 'protect', 'ask'];
const KINDS = new Set(['duplicate', 'unused', 'simplify', 'slow']);
const SEVERITY = ['high', 'medium', 'low'];
const plain = (value, limit) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, limit);

export class Run {
  constructor({ project, provider, job, wish, check, onChange }) {
    Object.assign(this, { project, provider, job, wish: plain(wish, 4000), command: check, notify: onChange });
    this.stopper = new AbortController();
    this.state = { job, wish: this.wish, phase: 'packing', tokens: 0, leftOut: [], changes: [], findings: [], answer: '', sources: [], sizes: {}, unreadable: 0, missed: 0, looks: 1, looked: 0, board: [], shaky: false, error: '', branch: '', usage: null, cost: null, startedAt: Date.now(), endedAt: 0 };
    this.queue = [];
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
      const packed = pack(this.project.files, this.provider.contextTokens);
      this.set({ tokens: packed.tokens, leftOut: packed.leftOut });
      if (this.job === 'shrink') await this.prepare();
      const looks = planLooks(this.project.files, this.job);
      for (const look of looks) look.card = { name: look.name, status: 'waiting', found: 0, startedAt: 0 };
      this.set({ phase: 'reading', looks: looks.length, looked: 0, board: looks.map((look) => look.card) });
      const open = (look) => stream(this.provider, buildMessages(packed, this.job, this.wish, look.focus), {
        signal: this.stopper.signal, cacheKey: packed.cacheKey, onUsage: (usage) => this.count(usage),
        onThinking: () => { if (look.card.status === 'reading') { look.card.status = 'thinking'; this.set({}); } },
      });
      if (this.job === 'shrink') await this.shrink(looks, open, packed.tokens);
      else if (this.job === 'protect') await this.protect(looks, open, packed.tokens);
      else await this.ask(looks[0], open);
      // Stopping only ends Shrink quietly, and a stopped run must not report itself as finished.
      this.set({ phase: this.stopper.signal.aborted ? 'stopped' : 'done' });
    } catch (error) {
      const stopped = this.stopper.signal.aborted;
      this.set({ phase: stopped ? 'stopped' : 'failed', error: stopped ? '' : error.message });
    }
    this.set({ endedAt: Date.now() });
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
    // Savant allows 5M tokens in flight. Staying under that leaves room for a count that was a little low.
    const atOnce = Math.min(5, Math.max(1, Math.floor(4_400_000 / tokens)));
    const problems = [];
    const read = async (look) => {
      Object.assign(look.card, { status: 'reading', startedAt: Date.now() });
      this.set({});
      try {
        for await (const raw of jsonLines(open(look), () => this.set({ unreadable: this.state.unreadable + 1 }))) {
          look.card.status = 'writing';
          if (found(raw)) look.card.found++;
        }
        look.card.status = 'done';
      } catch (error) {
        if (this.stopper.signal.aborted) throw error;
        look.card.status = 'missed';
        problems.push(error);
      }
      this.set({ looked: this.state.looked + 1 });
    };
    const rest = [...looks];
    const worker = async () => { while (rest.length && !this.stopper.signal.aborted) await read(rest.shift()); };
    const first = read(rest.shift());
    // The first look loads the project. Measured with Savant, others can reuse it a few seconds later, long before
    // the first one has finished thinking. A bigger project gets a longer head start.
    let timer;
    await Promise.race([first, new Promise((resolve) => { timer = setTimeout(resolve, 15_000 + tokens / 50); })]);
    clearTimeout(timer);
    await Promise.all([first.then(worker), ...Array.from({ length: atOnce - 1 }, worker)]);
    if (problems.length === looks.length) throw problems[0];
    if (problems.length) this.set({ missed: problems.length });
  }

  async shrink(looks, open, tokens) {
    let finished = false;
    let wake = () => {};
    const seen = new Set();
    const reader = (async () => {
      try {
        await this.readLooks(looks, open, tokens, (raw) => {
          // An idea without any edits can't be tried, so it's counted as unreadable and not listed.
          if (!Array.isArray(raw.edits) || !raw.edits.length) { this.set({ unreadable: this.state.unreadable + 1 }); return false; }
          // Looks overlap, so the same change can come back twice. Only the first one counts.
          const same = JSON.stringify(raw.edits);
          if (seen.has(same)) return false;
          seen.add(same);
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

  /** Applies a group and checks it once. If the check fails, splits the group to find the change that broke it. */
  async tryBatch(batch) {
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
    this.set({ sizes: await this.shop.sizes() });
    const result = await this.shop.check(this.command, this.stopper.signal);
    if (result.shaky) this.state.shaky = true;
    if (result.ok) {
      for (const { change } of applied) change.status = 'kept';
      return this.set({});
    }
    await this.shop.backTo(start);
    this.set({ sizes: await this.shop.sizes() });
    if (result.reason === 'stopped' || applied.length === 1) {
      const reason = result.reason === 'stopped' ? 'You stopped before it was checked.' : result.reason === 'timeout' ? 'The check took too long with it.' : 'The check failed with it, so it was undone.';
      for (const { change } of applied) Object.assign(change, { status: 'undone', reason, output: redact(result.output).clean.slice(-3000) });
      return this.set({});
    }
    const middle = Math.ceil(applied.length / 2);
    await this.tryBatch(applied.slice(0, middle));
    await this.tryBatch(applied.slice(middle));
  }

  /** Keeps only sources whose quote really is in the file, and finds the true line number itself. */
  verify(source) {
    const file = this.project.files.find((item) => item.path === source?.path);
    const quote = String(source?.quote || '').trim();
    if (!file || quote.length < 3) return null;
    const lines = redact(file.text).clean.split('\n');
    const at = lines.findIndex((line) => line.includes(quote));
    return at < 0 ? null : { path: file.path, line: at + 1, quote: lines[at].trim().slice(0, 240) };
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
    Object.assign(look.card, { status: 'reading', startedAt: Date.now() });
    for await (const piece of open(look)) this.set({ phase: 'working', answer: this.state.answer + piece });
    const sources = [];
    // Numbers are only given out here, so any the model wrote itself are dropped.
    const answer = this.state.answer.replace(/\[\[\d+\]\]/g, '').replace(/\[\[([^\]]+?)::([\s\S]+?)\]\]/g, (_, path, quote) => {
      const found = this.verify({ path: path.trim(), quote });
      if (!found) { this.state.unreadable++; return ' [source not found]'; }
      const at = sources.findIndex((item) => item.path === found.path && item.line === found.line);
      return `[[${at < 0 ? sources.push(found) : at + 1}]]`;
    });
    look.card.status = 'done';
    this.set({ answer, sources });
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
