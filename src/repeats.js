// Counts what is written again and again across files. Counting is exact and instant here, so the model can spend
// its effort on the part that needs judgement: whether the copies really do the same job.
const NAMED = /^(\s*)(?:(?:export|default|async|pub|public|private|static|abstract|declare)\s+)*(?:function\*?|class|interface|type|enum|struct|trait|def|func|fn)\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/;
const CONSTANT = /^(\s*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_]\w*)\b[^=]*=/;
const FEWEST_FILES = 3;
const FEWEST_LINES = 3;
const LONGEST = 400;

/** Finds each named block in a file: its name, and its text from the first line to the line that closes it. */
export function blocks(text) {
  const lines = text.split('\n');
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    const match = NAMED.exec(lines[i]) || CONSTANT.exec(lines[i]);
    if (!match) continue;
    const indent = match[1];
    const python = /^\s*(async\s+)?(def|class)\b.*:\s*(#.*)?$/.test(lines[i]);
    let end = -1;
    for (let j = i + 1; j < lines.length && j < i + LONGEST; j++) {
      const line = lines[j];
      if (!line.trim()) continue;
      const depth = line.length - line.trimStart().length;
      if (depth > indent.length) { if (python) end = j; continue; }
      if (!python && /^[})\]]/.test(line.trimStart())) end = j;
      break;
    }
    if (end - i + 1 < FEWEST_LINES) continue;
    const inner = lines.slice(i + 1, end + 1).map((line) => line.trim()).filter(Boolean);
    found.push({ name: match[2], lines: end - i + 1, inner, body: inner.join(' ') });
    i = indent ? i : end; // top-level blocks don't need to be searched inside again
  }
  return found;
}

/** Groups blocks that share a name, or share their exact text under different names. Most repeated lines first. */
export function findRepeats(files) {
  const byName = new Map();
  const byBody = new Map();
  for (const file of files) {
    if (!file.code || file.test) continue;
    for (const block of blocks(file.text)) {
      const copy = { ...block, path: file.path };
      if (!byName.has(block.name)) byName.set(block.name, []);
      byName.get(block.name).push(copy);
      if (block.body.length < 60) continue;
      if (!byBody.has(block.body)) byBody.set(block.body, []);
      byBody.get(block.body).push(copy);
    }
  }
  const sum = (copies) => {
    const paths = new Set(copies.map((copy) => copy.path));
    const lines = copies.reduce((total, copy) => total + copy.lines, 0);
    const times = new Map();
    for (const { body } of copies) times.set(body, (times.get(body) || 0) + 1);
    const usual = copies.reduce((best, copy) => (times.get(copy.body) > times.get(best.body) ? copy : best));
    // Counts only lines a copy shares with the most common version. Two unrelated functions called "run" share almost none.
    const common = new Set(usual.inner.filter((line) => line.length > 3));
    const extra = copies.reduce((total, copy) => total + (copy === usual ? 0 : copy.inner.filter((line) => common.has(line)).length), 0);
    return { names: [...new Set(copies.map((copy) => copy.name))], files: paths.size, versions: times.size, lines: Math.round(lines / copies.length), extra, example: usual.path };
  };
  const groups = [...byName.values()].map(sum);
  // The same text under different names is easy to miss, so it gets its own entry.
  for (const copies of byBody.values()) { const group = sum(copies); if (group.names.length > 1) groups.push(group); }
  return groups.filter((group) => group.files >= FEWEST_FILES && group.extra >= 20).sort((a, b) => b.extra - a.extra);
}

const CLONE_LINES = 12; // a shorter block is often alike by chance
const WINDOW = 4; // lines compared together, so order matters and not only which lines appear
const ALIKE = 0.7;
const COMMON = 40; // a pattern found in more blocks than this says nothing about any two of them
const KEPT_WORDS = new Set('if else for while do switch case return throw try catch finally new await async yield function class const let var def elif except with lambda func defer go select range struct interface match fn impl pub use null nil None true false True False undefined this self super typeof instanceof in of not and or is'.split(' '));

/** What a line does, without the names and values in it: `total += item.price * 2` becomes `i += i.i * n`. */
const shape = (line) => line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, 's').replace(/\b\d[\w.]*/g, 'n').replace(/[A-Za-z_$][\w$]*/g, (word) => (KEPT_WORDS.has(word) ? word : word === 's' || word === 'n' ? word : 'i')).replace(/\s+/g, '');

/**
 * Finds long blocks in different files that do the same steps under different names, or with a few lines changed.
 * Compares each block only with blocks that share a pattern with it, so a big project still takes about a second.
 */
export function findClones(files) {
  const all = [];
  const seen = new Map(); // pattern -> the blocks that have it
  for (const file of files) {
    if (!file.code || file.test) continue;
    for (const block of blocks(file.text)) {
      if (block.lines < CLONE_LINES) continue;
      const steps = block.inner.map(shape).filter((line) => /[a-z]/.test(line));
      const patterns = new Set(steps.slice(WINDOW - 1).map((_, i) => steps.slice(i, i + WINDOW).join('\n')));
      if (patterns.size < CLONE_LINES - WINDOW - 2) continue;
      const entry = { ...block, path: file.path, patterns, id: all.length };
      all.push(entry);
      for (const pattern of patterns) seen.set(pattern, [...(seen.get(pattern) || []).slice(0, COMMON + 1), entry.id]);
    }
  }
  // Blocks that are alike end up in one family, led by the first of them.
  const lead = all.map((_, id) => id);
  const top = (id) => { while (lead[id] !== id) id = lead[id]; return id; };
  for (const block of all) {
    const shared = new Map();
    for (const pattern of block.patterns) {
      const others = seen.get(pattern);
      if (others.length > COMMON) continue;
      for (const id of others) if (id > block.id) shared.set(id, (shared.get(id) || 0) + 1);
    }
    for (const [id, count] of shared) if (count / Math.max(block.patterns.size, all[id].patterns.size) >= ALIKE) lead[top(id)] = top(block.id);
  }
  const families = new Map();
  for (const block of all) { const id = top(block.id); families.set(id, [...(families.get(id) || []), block]); }
  return [...families.values()].filter((family) => new Set(family.map((block) => block.path)).size > 1).map((family) => ({
    names: [...new Set(family.map((block) => block.name))], files: new Set(family.map((block) => block.path)).size,
    versions: new Set(family.map((block) => block.body)).size, lines: Math.round(family.reduce((sum, block) => sum + block.lines, 0) / family.length),
    extra: family.slice(1).reduce((sum, block) => sum + block.lines, 0), example: family[0].path,
    places: family.slice(0, 8).map((block) => `${block.name} in ${block.path}`),
  })).sort((a, b) => b.extra - a.extra);
}
