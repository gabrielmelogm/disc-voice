/** Longest server or channel part of a `servidor#canal` shortcut. */
export const PART_MAX = 50;

export type SpotlightQuery =
  | { mode: "empty" }
  /** `/nome argumento`: a command. */
  | { mode: "command"; name: string; arg: string; hasArg: boolean }
  /** `servidor#canal`; `server` is null for `#canal` (the open server). */
  | { mode: "channel"; server: string | null; channel: string }
  | { mode: "search"; text: string };

/** What the text typed in the spotlight asks for. */
export function parseQuery(input: string): SpotlightQuery {
  const text = input.trim();
  if (!text) return { mode: "empty" };
  if (text.startsWith("/")) {
    const body = text.slice(1);
    const space = body.search(/\s/);
    if (space < 0) return { mode: "command", name: body.toLocaleLowerCase(), arg: "", hasArg: false };
    return { mode: "command", name: body.slice(0, space).toLocaleLowerCase(), arg: body.slice(space).trim(), hasArg: true };
  }
  const hash = text.indexOf("#");
  if (hash >= 0) {
    const server = text.slice(0, hash).trim().slice(0, PART_MAX);
    const channel = text.slice(hash + 1).trim().slice(0, PART_MAX);
    return { mode: "channel", server: server || null, channel };
  }
  return { mode: "search", text };
}

/** Lowercase and without accents, so "ção" matches "cao". */
export function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
}

/** How well a name matches: 3 exact, 2 starts with, 1 contains, 0 no match. An empty needle matches everything. */
export function matchScore(name: string, needle: string) {
  const n = normalize(needle.trim());
  if (!n) return 1;
  const h = normalize(name);
  if (h === n) return 3;
  if (h.startsWith(n)) return 2;
  return h.includes(n) ? 1 : 0;
}

/** The items whose name matches, best matches first (keeping the original order among equals). */
export function rankByName<T>(items: T[], needle: string, name: (item: T) => string, limit = Infinity): T[] {
  return items
    .map((item, index) => ({ item, index, score: matchScore(name(item), needle) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map(entry => entry.item);
}
