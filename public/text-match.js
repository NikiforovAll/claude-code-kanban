// The text matching of the command list, the session picker and the Inbox.
const textMatch = (() => {
  const splitWords = (query) => query.toLowerCase().split(/\s+/).filter(Boolean);

  function wordStartTest(text) {
    return (i) =>
      i === 0 ||
      /[\s\-_/.\\:(]/.test(text[i - 1]) ||
      (text[i - 1] === text[i - 1].toLowerCase() && text[i] !== text[i].toLowerCase());
  }

  // The first place of `s` at a word start, else its first place.
  function findPart(lower, isStart, s, from) {
    const first = lower.indexOf(s, from);
    for (let i = first; i !== -1; i = lower.indexOf(s, i + 1)) if (isStart(i)) return i;
    return first;
  }

  const range = (from, length) => Array.from({ length }, (_, k) => from + k);

  // Like VS Code's command palette: every query word must match, in any order, either as a
  // substring or as letters in order that start at a word start ("fswn" → "Fork Session With Name").
  // Returns null or { score, hits } where hits are the matched character indexes, for highlighting.
  function fuzzyScore(text, query) {
    const words = splitWords(query);
    if (!words.length) return { score: 0, hits: [] };
    if (!text) return null;
    const t = text.toLowerCase();
    const isStart = wordStartTest(text);
    const hits = new Set();
    let score = 0;
    for (const word of words) {
      const at = findPart(t, isStart, word, 0);
      if (at !== -1) {
        score += word.length * 4 + (at === 0 ? 30 : isStart(at) ? 20 : 0);
        for (const i of range(at, word.length)) hits.add(i);
        continue;
      }
      let prev = -1;
      for (const ch of word) {
        const j = findPart(t, isStart, ch, prev + 1);
        if (j === -1 || (prev === -1 && !isStart(j))) return null;
        score += isStart(j) ? 3 : prev !== -1 && j === prev + 1 ? 2 : 1;
        hits.add(j);
        prev = j;
      }
    }
    return { score, hits: [...hits].sort((a, b) => a - b) };
  }

  // Each letter starts a word or follows the letter before it ("cck" → "claude-code-kanban").
  // Stricter than fuzzyScore: session names are long enough to hold most letters in some order.
  function abbreviationHits(text, word) {
    const t = text.toLowerCase();
    const isStart = wordStartTest(text);
    const dead = new Set();
    const walk = (n, prev) => {
      if (n === word.length) return [];
      const key = n * t.length + prev;
      if (dead.has(key)) return null;
      for (let i = t.indexOf(word[n], prev + 1); i !== -1; i = t.indexOf(word[n], i + 1)) {
        if (!isStart(i) && (n === 0 || i !== prev + 1)) continue;
        const rest = walk(n + 1, i);
        if (rest) return [i, ...rest];
      }
      dead.add(key);
      return null;
    };
    return walk(0, -1);
  }

  // Every query word must match in some field, in any order. `fields` is { key: { text, weight, exact } }:
  // a match in a field of a higher weight always ranks first, and an `exact` field takes no abbreviation.
  // Returns null or { score, hits: { key: [character indexes] } }.
  function matchFields(fields, query) {
    const entries = Object.entries(fields).filter(([, f]) => f.text);
    const hits = {};
    let score = 0;
    for (const word of splitWords(query)) {
      const found = [];
      for (const [key, f] of entries) {
        const isStart = wordStartTest(f.text);
        const at = findPart(f.text.toLowerCase(), isStart, word, 0);
        if (at === -1) continue;
        const place = at === 0 ? 3 : isStart(at) ? 2 : 1;
        found.push({ key, exact: f.exact, score: f.weight * 10 + place, at: range(at, word.length) });
      }
      if (found.every((m) => m.exact)) {
        for (const [key, f] of entries) {
          const at = f.exact ? null : abbreviationHits(f.text, word);
          if (at) found.push({ key, score: f.weight * 10, at });
        }
      }
      if (!found.length) return null;
      score += Math.max(...found.map((m) => m.score));
      for (const m of found) hits[m.key] = [...new Set([...(hits[m.key] ?? []), ...m.at])].sort((a, b) => a - b);
    }
    return { score, hits };
  }

  return { fuzzyScore, matchFields };
})();

if (typeof module === 'object' && module.exports) module.exports = textMatch;
