// An ordinary text search (BM25), the kind used to hand a model only the code that looks relevant.
import { estimateTokens } from '../src/repo.js';

const LINES = 60;

/** Cuts a file into pieces that fit, without losing its path. */
export function split(file, limit) {
  if (estimateTokens(file.text.length) <= limit) return [file];
  const pieces = [];
  let lines = [];
  let length = 0;
  for (const line of file.text.split('\n')) {
    if (estimateTokens(length + line.length) > limit && lines.length) { pieces.push(lines); lines = []; length = 0; }
    lines.push(line); length += line.length + 1;
  }
  pieces.push(lines);
  return pieces.map((some) => ({ ...file, text: some.join('\n') }));
}

/** Whole names and the words inside them, so "server.port", "serverPort" and "port" can all match. */
function words(text) {
  return (text.match(/[A-Za-z_$][\w$]*|\d+/g) || []).flatMap((name) => {
    const inner = name.split(/_|(?<=[a-z\d])(?=[A-Z])/).filter((part) => part.length > 1);
    return inner.length > 1 ? [name, ...inner] : [name];
  }).map((word) => word.toLowerCase());
}

/** Finds the pieces of code that best match each section of the documents, taking turns until the room is used. */
export function search(docs, code, room) {
  const pieces = code.flatMap((file) => {
    const lines = file.text.split('\n');
    return Array.from({ length: Math.ceil(lines.length / LINES) }, (_, i) => {
      const text = lines.slice(i * LINES, (i + 1) * LINES).join('\n');
      const counts = new Map();
      const all = words(`${file.path} ${text}`);
      for (const word of all) counts.set(word, (counts.get(word) || 0) + 1);
      return { file, at: i, text, counts, length: all.length };
    });
  });
  const average = pieces.reduce((sum, piece) => sum + piece.length, 0) / pieces.length;
  const spread = new Map();
  for (const piece of pieces) for (const word of piece.counts.keys()) spread.set(word, (spread.get(word) || 0) + 1);
  const score = (piece, query) => query.reduce((sum, word) => {
    const count = piece.counts.get(word);
    if (!count) return sum;
    const rare = Math.log(1 + (pieces.length - spread.get(word) + 0.5) / (spread.get(word) + 0.5));
    return sum + rare * (count * 2.2) / (count + 1.2 * (0.25 + 0.75 * piece.length / average));
  }, 0);
  const ranked = docs.flatMap((doc) => doc.text.split(/^(?=#{1,4} )/m)).filter((section) => section.trim()).map((section) => {
    const query = [...new Set(words(section))];
    return pieces.map((piece) => ({ piece, score: score(piece, query) })).sort((a, b) => b.score - a.score).slice(0, 40).map((entry) => entry.piece);
  });
  const chosen = new Set();
  let used = 0;
  for (let rank = 0; rank < 40; rank++) for (const list of ranked) {
    const piece = list[rank];
    if (!piece || chosen.has(piece)) continue;
    const cost = estimateTokens(piece.text.length + 60);
    if (used + cost > room) continue;
    chosen.add(piece); used += cost;
  }
  // Pieces of one file are shown together and in order, the way a person would read them.
  const byFile = new Map();
  for (const piece of chosen) byFile.set(piece.file, [...(byFile.get(piece.file) || []), piece]);
  return [...byFile].map(([file, some]) => ({ ...file, text: some.sort((a, b) => a.at - b.at).map((piece) => piece.text).join('\n[...]\n') }));
}
