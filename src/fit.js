// Finds the code an edit means when only its spacing differs from the file, such as tabs copied as spaces.
// It never guesses: the words must match exactly, the place must be the only one, and the spacing must follow one rule.

const indentOf = (line) => /^[ \t]*/.exec(line)[0];

/** Returns the file with the edit made, or null when there isn't exactly one place it could mean. */
export function fitLoosely(text, find, replace) {
  const end = text.includes('\r\n') ? '\r\n' : '\n';
  if (end === '\r\n' && /(^|[^\r])\n/.test(text)) return null; // mixed line endings would all be rewritten
  const lines = text.split(/\r?\n/);
  const wanted = find.replace(/^(?:[ \t]*\r?\n)+|\s+$/g, '').split(/\r?\n/);
  if (!wanted.some((line) => line.trim())) return null;
  const places = [];
  for (let at = 0; at + wanted.length <= lines.length; at++) {
    if (wanted.every((line, i) => line.trim() === lines[at + i].trim())) places.push(at);
  }
  if (places.length !== 1) return null;

  // Learn how the edit's indentation maps to the file's. If one depth would mean two things, it isn't safe.
  const depths = new Map();
  for (const [i, line] of wanted.entries()) {
    if (!line.trim()) continue;
    const real = indentOf(lines[places[0] + i]);
    if (depths.has(indentOf(line)) && depths.get(indentOf(line)) !== real) return null;
    depths.set(indentOf(line), real);
  }
  const written = replace.replace(/^(?:[ \t]*\r?\n)+|\s+$/g, '');
  const ready = [];
  for (const line of written ? written.split(/\r?\n/) : []) {
    if (!line.trim()) { ready.push(''); continue; }
    const depth = indentOf(line);
    // A depth the edit didn't show before can only build on one it did, using the same kind of spacing.
    const base = [...depths.keys()].filter((known) => depth.startsWith(known)).sort((a, b) => b.length - a.length)[0];
    if (base === undefined) return null;
    const more = depth.slice(base.length);
    const real = depths.get(base);
    if (more && [...depths].some(([from, to]) => from.length !== to.length && from.length - to.length !== base.length - real.length)) return null;
    if (more && real && real[0] !== more[0]) return null;
    ready.push(real + more + line.trim());
  }
  lines.splice(places[0], wanted.length, ...ready);
  return lines.join(end);
}
