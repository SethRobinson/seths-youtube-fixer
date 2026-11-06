// Literal, case-insensitive matching shared by result filtering and highlighting.
// Unicode letters/marks/numbers and connectors belong to words; punctuation,
// whitespace and text edges are boundaries. Avoid ASCII-only RegExp \b.
const WORD_CHARS = String.raw`\p{L}\p{M}\p{N}\p{Pc}\u200c\u200d`;

function literalMatcher(term: string, wholeWords: boolean) {
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Capture the left boundary rather than using lookbehind. The right boundary
  // is not consumed, so adjacent occurrences such as "AI,AI" both match.
  const pattern = term
    ? new RegExp(wholeWords ? `(^|[^${WORD_CHARS}])(${literal})(?![${WORD_CHARS}])` : `()(${literal})`, 'giu')
    : null;
  return {
    test(text: string): boolean {
      // search() leaves lastIndex unchanged, unlike test() on a global regex.
      return !!pattern && text.search(pattern) !== -1;
    },
    *ranges(text: string): Generator<{ start: number; end: number }> {
      if (!pattern) return;
      for (const match of text.matchAll(pattern)) {
        const start = match.index! + match[1].length;
        yield { start, end: start + match[2].length };
      }
    },
  };
}

// Space-separated terms are ANDed. Double quotes keep a phrase together;
// a leading minus excludes a term/phrase. Apostrophes and internal hyphens
// stay literal. Escape a double quote or backslash with a backslash.
function parseQuery(query: string): { text: string; excluded: boolean }[] {
  const terms: { text: string; excluded: boolean }[] = [];
  let i = 0;
  while (i < query.length) {
    while (i < query.length && /\s/u.test(query[i])) i++;
    if (i === query.length) break;
    const excluded = query[i] === '-' && i + 1 < query.length && !/\s/u.test(query[i + 1]);
    if (excluded) i++;
    let text = '';
    let quoted = false;
    while (i < query.length && (quoted || !/\s/u.test(query[i]))) {
      const char = query[i++];
      if (char === '"') quoted = !quoted;
      else if (char === '\\' && (query[i] === '"' || query[i] === '\\')) text += query[i++];
      else text += char;
    }
    if (quoted) throw new Error('Close the double quote to finish your phrase.');
    text = text.trim();
    if (!text) throw new Error('Enter a word or phrase inside the quotes.');
    terms.push({ text, excluded });
  }
  return terms;
}

export function createCommentMatcher(query: string, wholeWords = false) {
  const terms = parseQuery(query).map(({ text, excluded }) => ({ matcher: literalMatcher(text, wholeWords), excluded }));
  const required = terms.filter((term) => !term.excluded).map((term) => term.matcher);
  const excluded = terms.filter((term) => term.excluded).map((term) => term.matcher);
  return {
    test(text: string): boolean {
      return terms.length > 0 && required.every((term) => term.test(text)) && !excluded.some((term) => term.test(text));
    },
    *ranges(text: string): Generator<{ start: number; end: number }> {
      // Highlight required terms only. Merge overlap (e.g. AI + "AI tools") so
      // rendering never duplicates text or nests marks.
      const hits = required.flatMap((term) => [...term.ranges(text)]).sort((a, b) => a.start - b.start || a.end - b.end);
      let current: { start: number; end: number } | undefined;
      for (const hit of hits) {
        if (current && hit.start < current.end) current.end = Math.max(current.end, hit.end);
        else {
          if (current) yield current;
          current = hit;
        }
      }
      if (current) yield current;
    },
  };
}
