// Keeps requests under the provider's limits, so big projects aren't refused halfway through.
// Savant counts tokens two ways at once: how many arrive in each clock minute, and how many are still being worked on.

const MINUTE = 60_000;
const SLACK = 1500; // our clock and the provider's may differ a little, so a new minute starts slightly late

export class Pace {
  constructor({ perMinute, atOnce, requests }, now = Date.now) {
    Object.assign(this, { perMinute, atOnce, requests, now });
    this.minute = -1; // the clock minute being counted
    this.sent = 0; // tokens sent in that minute
    this.busy = 0; // tokens in requests that haven't finished
    this.open = 0; // requests that haven't finished
    this.blockedUntil = 0;
    this.line = []; // requests waiting for room, oldest first
  }

  /** Waits until there is room for this many tokens. Returns a function to call when the request has ended. */
  take(tokens, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const entry = { tokens, resolve };
      entry.leave = () => { this.line = this.line.filter((other) => other !== entry); reject(signal.reason); this.move(); };
      entry.done = () => signal?.removeEventListener('abort', entry.leave);
      signal?.addEventListener('abort', entry.leave, { once: true });
      this.line.push(entry);
      this.move();
    });
  }

  /** The provider says this minute is full, so nothing more is sent until the next one. */
  full() { this.blockedUntil = this.nextMinute(); }
  nextMinute() { return (Math.floor((this.now() - SLACK) / MINUTE) + 1) * MINUTE + SLACK; }

  fits(tokens) {
    // A request bigger than a limit can only go alone, and the provider decides whether it accepts it.
    const room = (used, limit) => used === 0 || used + tokens <= limit;
    return this.now() >= this.blockedUntil && this.open < this.requests && room(this.busy, this.atOnce) && room(this.sent, this.perMinute);
  }

  /** Lets waiting requests go, in order, as long as they fit. */
  move() {
    clearTimeout(this.timer);
    const minute = Math.floor((this.now() - SLACK) / MINUTE);
    if (minute !== this.minute) { this.minute = minute; this.sent = 0; }
    while (this.line.length && this.fits(this.line[0].tokens)) {
      const { tokens, resolve, done } = this.line.shift();
      done();
      this.sent += tokens; this.busy += tokens; this.open++;
      let ended = false;
      resolve(() => { if (ended) return; ended = true; this.busy -= tokens; this.open--; this.move(); });
    }
    if (this.line.length) this.timer = setTimeout(() => this.move(), Math.max(50, this.nextMinute() - this.now()));
  }
}
