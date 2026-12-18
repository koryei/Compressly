// Puts the wrong facts into the documents, and decides which reports found one.

/** Changes the documents in memory. The project's folder is never touched. */
export function plant(files, facts) {
  for (const fact of facts) {
    const file = files.find((entry) => entry.path === fact.doc);
    if (file?.text.split(fact.find).length !== 2) throw new Error(`Fact ${fact.id} doesn't fit its document.`);
    file.text = file.text.replace(fact.find, () => fact.replace);
  }
}

// A model often drops the marks around a word, so `true` and true count as the same.
const plain = (text) => String(text ?? '').replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();

/** The line that was changed, and the changed words with a little of the text around them. */
function changed(files, fact) {
  let start = 0;
  while (fact.find[start] === fact.replace[start]) start++;
  let end = 0;
  while (end < Math.min(fact.find.length, fact.replace.length) - start && fact.find.at(-1 - end) === fact.replace.at(-1 - end)) end++;
  const { text } = files.find((file) => file.path === fact.doc);
  const from = text.indexOf(fact.replace) + start;
  const to = from + fact.replace.length - start - end;
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  const next = text.indexOf('\n', to);
  const lineEnd = next < 0 ? text.length : next;
  return { line: plain(text.slice(lineStart, lineEnd)), words: plain(text.slice(Math.max(lineStart, from - 8), Math.min(lineEnd, to + 8))) };
}

/** A report finds a fact when it quotes the changed words, from the changed line, in the right document. */
export function score(files, facts, reports) {
  const targets = facts.map((fact) => ({ fact, ...changed(files, fact) }));
  const finds = (row, { fact, line, words }) => {
    const quote = plain(row.says);
    return row.doc === fact.doc && quote.includes(words) && (line.includes(quote) || quote.includes(line));
  };
  return {
    scored: targets.map((target) => {
      const hits = reports.filter((row) => finds(row, target));
      return { id: target.fact.id, found: hits.length > 0, proved: hits.some((row) => row.code === target.fact.code) };
    }),
    others: reports.filter((row) => !targets.some((target) => finds(row, target))).length,
  };
}
