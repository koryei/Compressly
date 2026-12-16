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
