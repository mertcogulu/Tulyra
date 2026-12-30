/**
 * JSON.parse rounds numbers of more than about 16 digits, such as order and account numbers, and puts keys like "2024" first.
 * Here such numbers travel as marked text, and come out as they were written (unit-tested).
 */

// Characters for private use, which no text has by itself; a text with one is read the ordinary way.
const NUMBER = "\ue000";
const KEY = "\ue001";

const TOKEN = /"([^"\\]*(?:\\[\s\S][^"\\]*)*)"(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g;

/** Like JSON.parse. `keepOrder` also marks keys that are whole numbers, so that objects keep their order. */
export function parseExact(text: string, keepOrder = false): unknown {
  const source = text.replace(/^\ufeff/, "");
  if (/[\ue000\ue001]|\\ue00[01]/i.test(source)) return JSON.parse(source);
  // The text itself is what must be valid JSON.
  const plain: unknown = JSON.parse(source);
  let marked = false;
  const out = source.replace(TOKEN, (token, inner: string | undefined, colon: string | undefined) => {
    if (inner === undefined) {
      if (String(Number(token)) === token) return token;
      marked = true;
      return `"${NUMBER}${token}"`;
    }
    if (!keepOrder || !colon || !/^\d+$/.test(inner)) return token;
    marked = true;
    return `"${KEY}${inner}"${colon}`;
  });
  return marked ? JSON.parse(out) : plain;
}

/** A value read by parseExact as text: a marked number as it was written. */
export const exactText = (s: string): string => (s[0] === NUMBER || s[0] === KEY ? s.slice(1) : s);

/** Like JSON.stringify, with the marked numbers and keys as they were. */
export const stringifyExact = (value: unknown, indent?: number): string =>
  JSON.stringify(value, null, indent)
    .replace(/"\ue000(-?\d[\d.eE+-]*)"(?!:)/g, "$1")
    .replace(/"\ue001(\d+)":/g, '"$1":');

/** Keys for objects that are to keep their order: whole numbers marked for stringifyExact. */
export const orderedKey = (key: string): string => (/^\d+$/.test(key) ? KEY + key : key);

/** Whether a decimal number has more digits than a number in JavaScript keeps. */
export const tooLong = (s: string): boolean => s.replace(/e.*$/i, "").replace(/\D/g, "").replace(/^0+/, "").length > 15;
