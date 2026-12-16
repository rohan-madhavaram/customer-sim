/** Finds the judge's quotes in a message, ignoring markdown marks, curly quotes, case and spacing. */

export interface Segment {
  text: string;
  ids: string[]; // the quotes this part belongs to
}

/** Message text as shown: bold marks removed. */
export const shown = (text: string) => text.replace(/\*\*/g, "");

/** The comparable form of a text, with the position in the original of each character kept. */
function flatten(text: string) {
  let out = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if ('*_`"“”'.includes(c)) continue;
    if (c === "‘" || c === "’") c = "'";
    if (/\s/.test(c)) {
      if (out.endsWith(" ") || !out) continue;
      c = " ";
    }
    out += c.toLowerCase();
    at.push(i);
  }
  return { out, at };
}

/** [start, end) of each part of the quote found in the text. A quote may skip words with "...". */
export function findQuote(text: string, quote: string): [number, number][] {
  const hay = flatten(text);
  return quote.split(/\.{3}|…/).flatMap((part): [number, number][] => {
    const needle = flatten(part).out.trim();
    if (needle.length < 4) return [];
    const i = hay.out.indexOf(needle);
    return i < 0 ? [] : [[hay.at[i], hay.at[i + needle.length - 1] + 1]];
  });
}

export function highlight(text: string, quotes: { id: string; text: string }[]): Segment[] {
  const spans = quotes.flatMap((q) => findQuote(text, q.text).map(([from, to]) => ({ id: q.id, from, to })));
  const cuts = [...new Set([0, text.length, ...spans.flatMap((s) => [s.from, s.to])])].sort((a, b) => a - b);
  return cuts.slice(0, -1).map((from, i) => ({
    text: text.slice(from, cuts[i + 1]),
    ids: [...new Set(spans.filter((s) => s.from <= from && s.to >= cuts[i + 1]).map((s) => s.id))],
  }));
}
