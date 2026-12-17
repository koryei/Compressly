// Finds names that are defined once and never mentioned again anywhere: not in code, tests, settings or documents.
// Only counting every word of every file can show that. Whether it is safe to remove is still for the model to judge.
const DEFINED = /^[ \t]*(?:(?:export|default|async|pub|public|private|static|abstract)[ \t]+)*(?:function\*?|class|interface|type|enum|struct|trait|def|func|fn|const|let|var)[ \t]+(?:\([^)\n]*\)[ \t]*)?([A-Za-z_$][\w$]*)/gm;
const WORD = /[A-Za-z_$][\w$]*/g;
const SHORTEST = 4; // shorter names are used for too many different things
const MOST = 150;

export function findUnmentioned(files) {
  const times = new Map();
  for (const file of files) for (const [word] of file.text.matchAll(WORD)) times.set(word, (times.get(word) || 0) + 1);
  const found = [];
  for (const file of files) {
    if (!file.code || file.test) continue;
    for (const match of file.text.matchAll(DEFINED)) {
      if (match[1].length >= SHORTEST && times.get(match[1]) === 1) found.push({ name: match[1], path: file.path });
    }
  }
  return found.slice(0, MOST);
}
