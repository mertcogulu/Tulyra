/**
 * The text of a file whose encoding isn't stated (unit-tested). UTF-8 and UTF-16 are recognised by their form. Anything
 * else is one of the older one-byte encodings that programs still write: a CSV file saved by Excel in Turkey is
 * Windows-1254, one from Russia Windows-1251, and subtitles are often the same.
 */

export type TextEncodingName = "utf-8" | "utf-16le" | "utf-16be" | "windows-1254" | "windows-1252" | "windows-1251" | "koi8-r" | "ibm866";

/** How many characters of several bytes are well formed in UTF-8, and how many bytes are not. */
function utf8Form(b: Uint8Array): { good: number; bad: number } {
  let good = 0;
  let bad = 0;
  for (let i = 0; i < b.length; ) {
    const x = b[i]!;
    if (x < 0x80) {
      i++;
      continue;
    }
    const more = x >= 0xc2 && x < 0xe0 ? 1 : x >= 0xe0 && x < 0xf0 ? 2 : x >= 0xf0 && x < 0xf5 ? 3 : 0;
    let n = 0;
    while (n < more && (b[i + 1 + n]! & 0xc0) === 0x80) n++;
    if (more && n === more) good++;
    else bad++;
    i += more && n === more ? more + 1 : 1;
  }
  return { good, bad };
}

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

/** How much a text looks like Russian: small and common letters, no capital after a small one, no signs from the upper half. */
const russian = (text: string) => count(text, /[а-яё]/g) + count(text, /[оеаинтсрвл]/g) - 3 * count(text, /[а-яё][А-ЯЁ]/g) - 2 * count(text, /[^\0-\x7fа-яё№«»—–…·]/gi);

function oldEncoding(b: Uint8Array): TextEncodingName {
  // Words of Latin text mix accented letters with plain ones ("çalış"); words in Cyrillic are high bytes from end to end.
  let mixed = 0;
  let pure = 0;
  for (let i = 0; i < b.length; ) {
    let plain = 0;
    let high = 0;
    for (; i < b.length && (b[i]! >= 0x80 || ((b[i]! | 32) >= 97 && (b[i]! | 32) <= 122)); i++) {
      if (b[i]! >= 0x80) high++;
      else plain++;
    }
    if (high && plain) mixed++;
    else if (high > 1) pure++; // one alone may be a sign, as in 3 × 4
    i++;
  }
  if (mixed >= pure) {
    // The two differ only in ð, þ and ý, which are ğ, ş and ı in Turkish. Icelandic has even more of á, æ, í, ó and ú.
    const western = new TextDecoder("windows-1252").decode(b);
    return count(western, /[áæíóú]/gi) > count(western, /[ðþý]/gi) ? "windows-1252" : "windows-1254";
  }
  let best: TextEncodingName = "windows-1251";
  let most = -Infinity;
  for (const name of ["windows-1251", "koi8-r", "ibm866"] as const) {
    const n = russian(new TextDecoder(name).decode(b));
    if (n > most) {
      most = n;
      best = name;
    }
  }
  return best;
}

/** Bytes looked at to tell the encoding. */
const SAMPLE = 1024 * 1024;

export function textEncoding(b: Uint8Array): TextEncodingName {
  if (b[0] === 0xff && b[1] === 0xfe) return "utf-16le";
  if (b[0] === 0xfe && b[1] === 0xff) return "utf-16be";
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return "utf-8";
  const { good, bad } = utf8Form(b);
  // A few damaged characters in a UTF-8 file don't make it another encoding.
  if (!bad || good >= 4 * bad) return "utf-8";
  const first = b.findIndex((x) => x >= 0x80);
  return oldEncoding(b.subarray(Math.max(0, first - 1000), first + SAMPLE));
}

/** The text without a byte order mark. */
export function decodeBytes(b: Uint8Array): string {
  return new TextDecoder(textEncoding(b)).decode(b);
}

/**
 * For short texts that belong together, such as the tags of a song: those that aren't UTF-8 are looked at as one, since a
 * single word says little about its encoding.
 */
export function decoderFor(texts: readonly Uint8Array[]): (b: Uint8Array) => string {
  const strict = (b: Uint8Array) => {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(b);
    } catch {
      return null;
    }
  };
  const old = texts.filter((t) => strict(t) === null);
  const joined = new Uint8Array(old.reduce((n, t) => n + t.length + 1, 1)).fill(10);
  let at = 1;
  for (const t of old) {
    joined.set(t, at);
    at += t.length + 1;
  }
  const rest = new TextDecoder(textEncoding(joined));
  return (b) => strict(b) ?? rest.decode(b);
}

/** Like `file.text()`, for files that may be in an older encoding. */
export async function readText(file: Blob): Promise<string> {
  return decodeBytes(new Uint8Array(await file.arrayBuffer()));
}
