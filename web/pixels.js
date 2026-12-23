// Everything Compressly draws with pixels: its star, its big numbers and the map of your code.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function fit(canvas, width, height) {
  const scale = devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const paint = canvas.getContext('2d');
  paint.setTransform(scale, 0, 0, scale, 0, 0);
  return paint;
}

const STAR = ['....#....', '....#....', '...###...', '..#####..', '#########', '..#####..', '...###...', '....#....', '....#....'];

/** The star. While Compressly works, its points squeeze in and out, like something being pressed. */
export function star(canvas, { size = 4, color = css('--ink'), busy = false } = {}) {
  cancelAnimationFrame(canvas.frame);
  const paint = fit(canvas, 9 * size, 9 * size);
  const cells = STAR.flatMap((row, y) => [...row].flatMap((dot, x) => (dot === '#' ? [[x - 4, y - 4]] : [])));
  const draw = (press) => {
    paint.clearRect(0, 0, 9 * size, 9 * size);
    paint.fillStyle = color;
    for (const [x, y] of cells) {
      const far = Math.max(Math.abs(x), Math.abs(y));
      const pull = far > 1 ? 1 - press * (far / 4) * 0.5 : 1;
      paint.fillRect(Math.round((x * pull + 4) * size), Math.round((y * pull + 4) * size), size, size);
    }
  };
  if (!busy || calm.matches) return draw(0);
  const tick = (time) => {
    if (!canvas.isConnected) return;
    draw((1 - Math.cos(time / 420)) / 2);
    canvas.frame = requestAnimationFrame(tick);
  };
  canvas.frame = requestAnimationFrame(tick);
}

const DIGITS = {
  0: '01110 10001 10001 10001 10001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110', 2: '01110 10001 00001 00110 01000 10000 11111',
  3: '11110 00001 00001 01110 00001 00001 11110', 4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '00110 01000 10000 11110 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000', 8: '01110 10001 10001 01110 10001 10001 01110',
  9: '01110 10001 10001 01111 00001 00010 01100', ',': '00 00 00 00 00 01 10', '-': '000 000 000 111 000 000 000',
};

/** A number made of the same pixels as the map. It counts to its new value instead of jumping. */
export function number(canvas, value, { size = 6, color = css('--ink'), decorative = false } = {}) {
  const gap = Math.max(1, Math.round(size / 6));
  const show = (amount) => {
    const glyphs = [...Math.round(amount).toLocaleString('en-US')].map((letter) => DIGITS[letter].split(' '));
    const width = glyphs.reduce((sum, glyph) => sum + (glyph[0].length + 1) * size, 0) - size;
    const paint = fit(canvas, width, 7 * size);
    paint.fillStyle = color;
    let left = 0;
    for (const glyph of glyphs) {
      glyph.forEach((row, y) => [...row].forEach((dot, x) => { if (dot === '1') paint.fillRect(left + x * size, y * size, size - gap, size - gap); }));
      left += (glyph[0].length + 1) * size;
    }
  };
  if (decorative) {
    canvas.removeAttribute('role');
    canvas.removeAttribute('aria-label');
    canvas.setAttribute('aria-hidden', 'true');
  } else {
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', value.toLocaleString('en-US'));
  }
  const from = canvas.value ?? value;
  canvas.value = value;
  cancelAnimationFrame(canvas.frame);
  if (from === value || calm.matches) return show(value);
  const began = performance.now();
  const tick = (now) => {
    const part = Math.min(1, (now - began) / 700);
    show(from + (value - from) * (1 - (1 - part) ** 4));
    if (part < 1 && canvas.isConnected) canvas.frame = requestAnimationFrame(tick);
  };
  canvas.frame = requestAnimationFrame(tick);
}

/** Your code as pixels. Each one stands for a few lines. Removed lines light up, leave, and the rest closes the gap. */
export class CodeMap {
  constructor(canvas, { onHover, onPick } = {}) {
    this.canvas = canvas;
    this.cells = [];
    this.files = [];
    const at = (event) => {
      const box = canvas.getBoundingClientRect();
      const column = Math.floor((event.clientX - box.left) / this.step);
      const row = Math.floor((event.clientY - box.top) / this.step);
      return this.cells.find((cell) => !cell.gone && cell.place === column * this.rows + row)?.file;
    };
    canvas.addEventListener('pointermove', (event) => { const file = at(event); if (file !== this.hot) { this.hot = file; onHover?.(file); this.draw(1); } });
    canvas.addEventListener('pointerleave', () => { this.hot = undefined; onHover?.(); this.draw(1); });
    canvas.addEventListener('click', (event) => { const file = at(event); if (file) onPick?.(file); });
    new ResizeObserver(() => this.layout()).observe(canvas.parentElement);
  }

  /**
   * `sizes` holds the new line count of every file that changed. `lit` holds the files to light up, and `trail`
   * the places to connect in order, such as the files a problem passes through.
   */
  set(files, sizes = {}, { touched = '', lit = [], trail = [] } = {}) {
    Object.assign(this, { touched, lit: new Set(lit), trail });
    const stamp = files.map((file) => `${file.path}:${file.lines}`).join();
    if (stamp !== this.stamp) {
      this.stamp = stamp;
      this.files = files;
      this.sizes = {};
      const total = files.reduce((sum, file) => sum + file.lines, 0);
      this.unit = Math.max(1, Math.ceil(total / 5200));
      this.cells = files.flatMap((file, order) => Array.from({ length: Math.max(1, Math.round(file.lines / this.unit)) }, (_, nth) => ({ file, order, nth, gone: false })));
      this.layout();
    }
    const key = JSON.stringify(sizes);
    if (key !== this.key) {
      this.key = key;
      for (const cell of this.cells) {
        const lines = sizes[cell.file.path];
        const keep = lines === undefined ? Infinity : lines === 0 ? 0 : Math.max(1, Math.round(lines / this.unit));
        const gone = cell.nth >= keep;
        if (gone !== cell.gone) cell.changed = true;
        cell.gone = gone;
      }
      this.settle();
    } else this.draw(1);
  }

  layout() {
    const box = this.canvas.parentElement.getBoundingClientRect();
    if (!box.width || !box.height || !this.cells.length) return;
    // The largest pixel that still lets the whole project fit.
    let step = 22;
    while (step > 3 && Math.floor(box.width / step) * Math.floor(box.height / step) < this.cells.length) step--;
    this.step = step;
    this.rows = Math.floor(box.height / step);
    this.paint = fit(this.canvas, box.width, this.rows * step);
    this.place();
    for (const cell of this.cells) cell.from = cell.place;
    this.draw(1);
  }

  place() { let next = 0; for (const cell of this.cells) if (!cell.gone) cell.place = next++; }

  settle() {
    if (!this.paint) return;
    for (const cell of this.cells) cell.from = cell.place;
    this.place();
    cancelAnimationFrame(this.frame);
    const finish = () => { for (const cell of this.cells) { cell.changed = false; cell.from = cell.place; } this.draw(1); };
    if (calm.matches) return finish();
    const began = performance.now();
    const tick = (now) => {
      const part = (now - began) / 1100;
      if (part >= 1 || !this.canvas.isConnected) return finish();
      this.draw(part);
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  draw(part) {
    if (!this.paint) return;
    const { paint, step, rows } = this;
    const tones = [css('--map-1'), css('--map-2'), css('--map-3')];
    const blue = css('--blue');
    const ink = css('--ink');
    const dot = step - Math.max(1, Math.round(step / 7));
    const slide = part < 0.45 ? 0 : 1 - (1 - (part - 0.45) / 0.55) ** 4;
    paint.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (const cell of this.cells) {
      if (cell.gone && (!cell.changed || part > 0.6)) continue;
      const size = cell.gone ? dot * Math.max(0, 1 - Math.max(0, part - 0.25) / 0.35) : dot;
      const a = cell.from ?? cell.place;
      const spot = (place) => [Math.floor(place / rows) * step, (place % rows) * step];
      const [ax, ay] = spot(a);
      const [bx, by] = spot(cell.place);
      const inset = (dot - size) / 2;
      const hot = cell.file === this.hot || cell.file.path === this.touched;
      paint.fillStyle = cell.gone || this.lit.has(cell.file.path) && !hot ? blue : hot ? ink : cell.file.test ? tones[2] : tones[cell.order % 2];
      paint.fillRect((cell.gone ? ax : ax + (bx - ax) * slide) + inset, (cell.gone ? ay : ay + (by - ay) * slide) + inset, size, size);
    }
    this.drawTrail();
  }

  /** Draws small squares from one place to the next, turning one corner, with a number at every stop. */
  drawTrail() {
    const { paint, step, rows } = this;
    const stops = this.trail.map(({ path, line }) => {
      const nth = Math.floor((line - 1) / this.unit);
      const cell = this.cells.findLast((item) => !item.gone && item.file.path === path && item.nth <= nth);
      return cell && { x: Math.floor(cell.place / rows), y: cell.place % rows };
    }).filter(Boolean);
    if (!stops.length) return;
    const dot = Math.max(2, Math.round(step / 2));
    const at = (cell) => cell * step + (step - dot) / 2;
    paint.fillStyle = css('--ink');
    for (let i = 1; i < stops.length; i++) {
      let { x, y } = stops[i - 1];
      const end = stops[i];
      while (x !== end.x || y !== end.y) {
        if (x !== end.x) x += Math.sign(end.x - x); else y += Math.sign(end.y - y);
        paint.fillRect(at(x), at(y), dot, dot);
      }
    }
    // Stops in nearly the same place share one label, so the numbers never cover each other.
    const labels = [];
    stops.forEach((stop, i) => {
      const near = labels.find((label) => Math.abs(label.x - stop.x) * step < 22 && Math.abs(label.y - stop.y) * step < 18);
      if (near) near.text.push(i + 1); else labels.push({ ...stop, text: [i + 1] });
    });
    paint.font = '600 12px Hanken, sans-serif';
    paint.textBaseline = 'middle';
    for (const { x, y, text } of labels) {
      const words = text.length > 2 ? `${text[0]}-${text.at(-1)}` : text.join(', ');
      const width = paint.measureText(words).width + 10;
      const left = Math.min(Math.max(0, x * step + step / 2 - width / 2), this.canvas.clientWidth - width);
      const top = Math.min(Math.max(0, y * step + step / 2 - 9), rows * step - 18);
      paint.fillStyle = css('--ink');
      paint.fillRect(left, top, width, 18);
      paint.fillStyle = css('--ground');
      paint.fillText(words, left + 5, top + 10);
    }
  }
}

/** Welcome: loose pixels that get pressed into a solid block, a little more with each answer. */
export function press(canvas, amount) {
  canvas.setAttribute('aria-hidden', 'true');
  const count = 18 * 18;
  const random = (n) => { const x = Math.sin(n * 127.1) * 43758.5; return x - Math.floor(x); };
  const from = canvas.amount ?? amount;
  canvas.amount = amount;
  const draw = (now) => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width) return;
    const paint = fit(canvas, width, height);
    canvas.style.width = canvas.style.height = '';
    const unit = 14;
    for (let i = 0; i < count; i++) {
      const home = [width / 2 + ((i % 18) - 9) * unit, height / 2 + (Math.floor(i / 18) - 9) * unit];
      const away = [random(i + 1) * width, random(i + 999) * height];
      const spot = (axis) => Math.round((away[axis] + (home[axis] - away[axis]) * now) / unit) * unit;
      paint.fillStyle = `rgb(255 255 255 / ${0.16 + random(i + 50) * 0.34 + now * 0.4})`;
      paint.fillRect(spot(0), spot(1), unit - 2, unit - 2);
    }
  };
  canvas.redraw = () => draw(canvas.amount);
  canvas.watch ||= new ResizeObserver(() => canvas.redraw());
  canvas.watch.observe(canvas);
  if (from === amount || calm.matches) return draw(amount);
  const began = performance.now();
  const tick = (time) => {
    const part = Math.min(1, (time - began) / 900);
    draw(from + (amount - from) * (1 - (1 - part) ** 4));
    if (part < 1 && canvas.isConnected) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
