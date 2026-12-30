/**
 * Inline Markdown (own code): the delimiter algorithm of CommonMark with GitHub's strikethrough and bare web addresses. Raw HTML is
 * shown as text. Work grows with the length of the text, not with its square, however the marks are placed.
 */

export interface MarkdownOptions {
  /**
   * Remote images are replaced by a link in the preview so that viewing never contacts another
   * server; only data: images are shown. The exported HTML keeps the original <img>.
   */
  remoteImages: "link" | "keep";
  /** Accessible names for task-list checkboxes: done, not done. */
  taskLabels?: [string, string];
}

export interface LinkTarget {
  url: string;
  title?: string;
}
/** Link definitions ("[name]: address") by normalised name. */
export type LinkRefs = ReadonlyMap<string, LinkTarget>;

export const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Only web, mail, phone, in-page and relative links; javascript: and other schemes are dropped. */
export function safeUrl(url: string, image = false): string | null {
  // Browsers drop tabs, newlines and other control characters from URLs, so "java\tscript:" is javascript:.
  const u = url.trim().replace(/^<|>$/g, "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  // Raster data: images are allowed for <img> only (not SVG, and never as a link).
  if (image && /^data:image\/(?:png|jpe?g|gif|webp|avif);/i.test(u)) return u;
  if (/^(?:https?:|mailto:|tel:)/i.test(u) || /^[#/?.]/.test(u)) return u;
  // Anything with a colon before the first /, ? or # names a scheme.
  if (/^[^/?#]*:/.test(u)) return null;
  return u;
}

const ESCAPED = /\\([!-/:-@[-`{-~])/g;
/** An address as written in Markdown: backslash escapes and &amp; stand for the characters themselves. */
const plainUrl = (s: string) => s.replace(ESCAPED, "$1").replace(/&amp;/g, "&");

export const refName = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase().toUpperCase();

const DEFINITION = /^\[((?:\\[\s\S]|[^[\]\\]){1,999})\]:[ \t]*(?:\n[ \t]*)?(<[^<>\n]*>|[^\s<]\S*)(?:(?:[ \t]+|[ \t]*\n[ \t]*)("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\((?:\\[\s\S]|[^()\\])*\)))?[ \t]*(?:\n|$)/;

/** Takes link definitions off the start of a paragraph; returns what is left. The first definition of a name counts. */
export function takeDefinitions(text: string, refs: Map<string, LinkTarget>): string {
  let m: RegExpExecArray | null;
  while (text.startsWith("[") && (m = DEFINITION.exec(text)) && m[1]!.trim() && !m[1]!.startsWith("^")) {
    const name = refName(m[1]!);
    if (!refs.has(name)) refs.set(name, { url: plainUrl(m[2]!), title: m[3]?.slice(1, -1).replace(ESCAPED, "$1") });
    text = text.slice(m[0].length);
  }
  return text;
}

/** A run of *, _ or ~ that may open or close emphasis. */
interface Mark {
  ch: string;
  /** Characters not used yet, and as written. */
  n: number;
  length: number;
  opens: boolean;
  closes: boolean;
  /** Tags closed before and opened after the unused characters. */
  before: string;
  after: string;
}
type Piece = string | Mark;

/** CommonMark's "process emphasis": pairs marks and gives the text its tags. */
function join(pieces: Piece[]): string {
  const marks = pieces.filter((p): p is Mark => typeof p !== "string");
  const open: Mark[] = [];
  // How far down the stack a search already found nothing, per kind of closer.
  const floor = new Map<string, number>();
  for (const c of marks) {
    if (c.closes) {
      while (c.n > 0) {
        const key = `${c.ch}${c.opens}${c.length % 3}`;
        const least = Math.min(floor.get(key) ?? 0, open.length);
        let k = open.length - 1;
        for (; k >= least; k--) {
          const o = open[k]!;
          if (o.ch !== c.ch) continue;
          if (c.ch === "~") break;
          // "Multiple of 3" rule: **a*b** and the like.
          if (!((o.closes || c.opens) && (o.length + c.length) % 3 === 0 && (o.length % 3 !== 0 || c.length % 3 !== 0))) break;
        }
        if (k < least) {
          floor.set(key, open.length);
          break;
        }
        const o = open[k]!;
        const two = c.ch === "~" || (o.n > 1 && c.n > 1);
        const tag = c.ch === "~" ? "del" : two ? "strong" : "em";
        o.after = `<${tag}>${o.after}`;
        c.before += `</${tag}>`;
        o.n -= two ? 2 : 1;
        c.n -= two ? 2 : 1;
        // Marks between the two stay as text.
        open.length = o.n > 0 ? k + 1 : k;
        for (const [name, at] of floor) if (at > open.length) floor.set(name, open.length);
      }
    }
    if (c.opens && c.n > 0) open.push(c);
  }
  return pieces.map((p) => (typeof p === "string" ? p : p.before + p.ch.repeat(p.n) + p.after)).join("");
}

const LABEL = /\[((?:\\[\s\S]|[^[\]\\]){0,999})\]/y;
const AUTOLINK = /<((?:https?:\/\/|mailto:)[^\s<>]+|[^\s<>@]+@[^\s<>@]+\.[a-z]{2,})>/iy;
const BARE = /(?:https?:\/\/|www\.)[^\s<\]]+/iy;
const ENTITY = /&(?:[a-z][a-z0-9]{1,31}|#\d{1,7}|#x[0-9a-f]{1,6});/iy;
const PLAIN = /[^\\`![\]<*_~& \nhw]+/y;
const SPACE = /\s/;
const PUNCTUATION = /[\p{P}\p{S}]/u;

const at = (re: RegExp, s: string, i: number) => {
  re.lastIndex = i;
  return re.exec(s);
};

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n";
/** Brackets inside an address deeper than this end the reading, as in other programs. */
const MAX_DEPTH = 32;
/** A title that is longer isn't one; without a limit, many unclosed titles would each be read to the end of the text. */
const MAX_TITLE = 2000;

/** "(address "title")" right after a link's text. A scanner of its own: every character is looked at once. */
function readTarget(s: string, from: number): (LinkTarget & { end: number }) | null {
  if (s[from] !== "(") return null;
  let i = from + 1;
  while (isSpace(s[i])) i++;
  const start = i;
  let url: string;
  if (s[i] === "<") {
    for (i++; i < s.length && s[i] !== ">"; i++) if (s[i] === "\n" || s[i] === "<") return null;
    if (i >= s.length) return null;
    url = s.slice(start, ++i);
  } else {
    let depth = 0;
    for (; i < s.length && !isSpace(s[i]); i++) {
      if (s[i] === "\\" && !isSpace(s[i + 1])) i++;
      else if (s[i] === "(") {
        if (++depth > MAX_DEPTH) return null;
      } else if (s[i] === ")" && depth-- === 0) break;
    }
    if (depth > 0) return null;
    url = s.slice(start, i);
  }
  const gap = i;
  while (isSpace(s[i])) i++;
  let title: string | undefined;
  const close = s[i] === '"' || s[i] === "'" ? s[i] : s[i] === "(" ? ")" : null;
  if (close && i > gap) {
    const at = ++i;
    for (; i < s.length && s[i] !== close; i++) {
      if (s[i] === "\\") i++;
      if (i - at > MAX_TITLE) return null;
    }
    if (i >= s.length) return null;
    title = s.slice(at, i++).replace(ESCAPED, "$1");
    while (isSpace(s[i])) i++;
  }
  return s[i] === ")" ? { url: plainUrl(url), title, end: i + 1 } : null;
}

/** A bare address without the punctuation that ends the sentence, or a bracket that was opened before it. */
function trimAddress(url: string): string {
  for (;;) {
    const last = url[url.length - 1]!;
    if (/[.,:;!?'"*_~]/.test(last)) url = url.slice(0, -1);
    else if (last === ")" && url.split(")").length > url.split("(").length) url = url.slice(0, -1);
    else return url;
  }
}

export function renderInline(s: string, o: MarkdownOptions, refs?: LinkRefs): string {
  const pieces: Piece[] = [];
  const brackets: { piece: number; image: boolean; from: number; active: boolean }[] = [];
  // Runs of backticks by length, to find the end of a code span without searching again and again.
  const ticks = new Map<number, number[]>();
  for (const m of s.matchAll(/`+/g)) {
    const list = ticks.get(m[0].length);
    if (list) list.push(m.index);
    else ticks.set(m[0].length, [m.index]);
  }
  // Walked from the end: the nearest run is the last one.
  for (const list of ticks.values()) list.reverse();
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    let m: RegExpExecArray | null;
    if (c === "\\") {
      const next = s[i + 1];
      if (next === "\n") pieces.push("<br>\n");
      else if (next !== undefined && /[!-/:-@[-`{-~]/.test(next)) pieces.push(escHtml(next));
      else {
        pieces.push("\\");
        i++;
        continue;
      }
      i += 2;
    } else if (c === "`") {
      let run = 1;
      while (s[i + run] === "`") run++;
      const list = ticks.get(run) ?? [];
      while (list.length && list[list.length - 1]! <= i) list.pop();
      if (!list.length) {
        pieces.push("`".repeat(run));
        i += run;
        continue;
      }
      let code = s.slice(i + run, list[list.length - 1]).replace(/\n/g, " ");
      if (code.startsWith(" ") && code.endsWith(" ") && code.trim()) code = code.slice(1, -1);
      pieces.push(`<code>${escHtml(code)}</code>`);
      i = list[list.length - 1]! + run;
    } else if (c === "[" || (c === "!" && s[i + 1] === "[")) {
      const image = c === "!";
      i += image ? 2 : 1;
      brackets.push({ piece: pieces.length, image, from: i, active: true });
      pieces.push(image ? "![" : "[");
    } else if (c === "]") {
      const b = brackets.pop();
      const end = i++;
      if (!b?.active) {
        pieces.push("]");
        continue;
      }
      let target: LinkTarget | undefined;
      const inline = readTarget(s, i);
      if (inline) {
        target = inline;
        i = inline.end;
      } else if (refs?.size) {
        m = at(LABEL, s, i);
        const name = m?.[1]?.trim() ? m[1] : s.slice(b.from, end);
        if (name.length < 1000) target = refs.get(refName(name));
        if (target && m) i = LABEL.lastIndex;
      }
      if (!target) {
        pieces.push("]");
        continue;
      }
      // Links can't hold links: addresses inside lose theirs.
      const inner = join(pieces.splice(b.piece).slice(1));
      const url = safeUrl(target.url, b.image);
      const title = target.title ? ` title="${escHtml(target.title)}"` : "";
      if (b.image) {
        const alt = inner.replace(/<img [^>]*?alt="([^"]*)"[^>]*>/g, "$1").replace(/<[^>]+>/g, "");
        if (url && (o.remoteImages === "keep" || /^data:image\//i.test(url))) pieces.push(`<img src="${escHtml(url)}" alt="${alt}"${title}>`);
        else if (url) pieces.push(`<a href="${escHtml(url)}" class="md-image-link">🖼 ${alt || escHtml(url)}</a>`);
        else pieces.push(alt);
      } else {
        const text = inner.replace(/<\/?a\b[^>]*>/g, "");
        pieces.push(url !== null ? `<a href="${escHtml(url)}"${title}>${text}</a>` : text);
        for (let k = brackets.length - 1; k >= 0 && (brackets[k]!.image || brackets[k]!.active); k--) if (!brackets[k]!.image) brackets[k]!.active = false;
      }
    } else if (c === "<" && (m = at(AUTOLINK, s, i))) {
      const href = /^(?:mailto:|https?:)/i.test(m[1]!) ? m[1]! : `mailto:${m[1]}`;
      pieces.push(`<a href="${escHtml(href)}">${escHtml(m[1]!)}</a>`);
      i += m[0].length;
    } else if ((c === "h" || c === "w") && /[\s(*_~]/.test(s[i - 1] ?? " ") && (m = at(BARE, s, i))) {
      const url = trimAddress(m[0]);
      pieces.push(`<a href="${escHtml(/^www\./i.test(url) ? `https://${url}` : url)}">${escHtml(url)}</a>`);
      i += url.length;
    } else if (c === "*" || c === "_" || c === "~") {
      let run = 1;
      while (s[i + run] === c) run++;
      const prev = String.fromCodePoint(s.codePointAt(i - 2) ?? 32).length === 2 ? s.slice(i - 2, i) : (s[i - 1] ?? " ");
      const next = i + run < s.length ? String.fromCodePoint(s.codePointAt(i + run)!) : " ";
      const [spaceBefore, spaceAfter, markBefore, markAfter] = [SPACE.test(prev), SPACE.test(next), PUNCTUATION.test(prev), PUNCTUATION.test(next)];
      const left = !spaceAfter && (!markAfter || spaceBefore || markBefore);
      const right = !spaceBefore && (!markBefore || spaceAfter || markAfter);
      // Underscores inside a word (snake_case) are not emphasis; only two tildes strike out.
      const opens = left && (c !== "_" || !right || markBefore) && (c !== "~" || run === 2);
      const closes = right && (c !== "_" || !left || markAfter) && (c !== "~" || run === 2);
      pieces.push(opens || closes ? { ch: c, n: run, length: run, opens, closes, before: "", after: "" } : c.repeat(run));
      i += run;
    } else if (c === " ") {
      let run = 1;
      while (s[i + run] === " ") run++;
      i += run;
      if (s[i] !== "\n") pieces.push(" ".repeat(run));
      else if (run > 1) {
        pieces.push("<br>\n");
        i++;
      }
    } else if (c === "&" && (m = at(ENTITY, s, i))) {
      // The browser reads it; an unknown name shows as it was written.
      pieces.push(m[0]);
      i += m[0].length;
    } else {
      m = at(PLAIN, s, i);
      pieces.push(escHtml(m ? m[0] : c));
      i += m ? m[0].length : 1;
    }
  }
  return join(pieces);
}
