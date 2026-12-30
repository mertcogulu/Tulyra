/**
 * Comparing people's text without regard to letter case, the same in every browser and language setting. English pairs
 * I with i, Turkish I with ı and İ with i, and `toLowerCase` makes two characters of "İ".
 */

/** What a letter may stand for besides its own upper and lower case. */
const ALSO: Record<string, string> = { i: "Iİ", ı: "I", I: "iı", İ: "i", σ: "ς", ς: "σ", Σ: "ς", ß: "ẞ" };

/**
 * A regular expression source (for the `u` flag, without `i`) that finds a text in any letter case. "istanbul" finds
 * İSTANBUL and ISTANBUL, "ığdır" finds IĞDIR; "ısı" doesn't find "isi".
 */
export function anyCase(text: string): string {
  let out = "";
  for (const c of text) {
    const forms = new Set([c, ...(ALSO[c] ?? "")]);
    for (const other of [c.toLowerCase(), c.toUpperCase()]) if (c !== "ı" && c !== "İ" && [...other].length === 1) forms.add(other);
    out += forms.size > 1 ? `[${[...forms].join("")}]` : c.replace(/[.*+?^${}()|[\]\\/]/, "\\$&");
  }
  return out;
}

/** Whether a text holds another, in any letter case; an empty one is in every text. */
export function finder(text: string): (within: string) => boolean {
  const re = new RegExp(anyCase(text), "u");
  return (within) => re.test(within);
}

/**
 * Lower case for telling whether whole texts are equal: with Turkish rules when the texts have a letter only Turkish
 * uses (ı or İ), so that KAPI equals "kapı", and with the usual ones otherwise.
 */
export function lowerCaseFor(texts: Iterable<string>): (s: string) => string {
  for (const t of texts) if (/[ıİ]/.test(t)) return (s) => s.toLocaleLowerCase("tr");
  return (s) => s.toLowerCase();
}

/** For names that should meet however they were typed: SATIŞ, Satış and satış alike, all forms of i as one. */
export const looseKey = (s: string): string => s.trim().normalize("NFC").replace(/[İIı]/g, "i").toLowerCase();

/** A letter only Turkish uses; ş alone counts too, as Romanian writes ș. */
const TURKISH = /[ığşİĞŞ]/;

/** A name in small letters, word by word: İSTANBUL and IĞDIR as Turkish, IMG as English whatever the browser's language. */
export const lowerName = (s: string): string => s.replace(/[\p{L}\p{M}]+/gu, (w) => (TURKISH.test(w) ? w.toLocaleLowerCase("tr") : w.toLowerCase()));

/** Capitals for a part of a name; one with Turkish letters anywhere is Turkish: "izmir ağaç" gives İZMİR AĞAÇ. */
export const upperName = (s: string, name = s): string => (TURKISH.test(name) ? s.toLocaleUpperCase("tr") : s.toUpperCase());
