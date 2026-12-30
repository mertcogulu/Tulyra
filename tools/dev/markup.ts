/**
 * HTML formatter and minifier, SQL formatter and a Markdown renderer (own code, unit-tested).
 * The HTML tools only change whitespace and comments; tags, attributes and text stay as written.
 */
import { table } from "@/lib/table";
import { minifyCss } from "./css";
import { escHtml, renderInline, takeDefinitions, type LinkTarget, type MarkdownOptions } from "./markdown-inline";

export { renderInline, safeUrl, type MarkdownOptions } from "./markdown-inline";

/* =============================== HTML =============================== */

export type HtmlErrorReason = "unclosed_comment" | "unclosed_tag";

export class HtmlSyntaxError extends Error {
  constructor(
    readonly reason: HtmlErrorReason,
    readonly line: number,
  ) {
    super(`${reason} at line ${line}`);
  }
}

type HtmlToken =
  | { kind: "text"; text: string }
  | { kind: "comment"; text: string }
  | { kind: "doctype"; text: string }
  /** `source`: the tag as written. */
  | { kind: "open"; name: string; attrs: string[]; selfClosing: boolean; source: string }
  /** `rest`: what stands after the name; it means nothing, but is kept. */
  | { kind: "close"; name: string; rest?: string };

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Elements whose content is kept byte for byte. */
const RAW = new Set(["script", "style", "pre", "textarea", "iframe", "noembed", "noframes", "noscript", "xmp", "plaintext"]);
/** Elements that start and end a line of their own: spaces next to them never show. All others are treated as part of the text. */
const BLOCK = new Set("address article aside blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html legend li main menu nav ol optgroup option p param pre search section source summary table tbody td tfoot th thead title tr track ul".split(" "));
/** Elements that show nothing: the text before and after them meets. */
const UNSEEN = new Set(["base", "link", "meta", "script", "style", "template"]);
/** Opening the key closes an open element of one of these names first (implied end tags). */
const IMPLIED: Record<string, string[]> = table({
  li: ["li"],
  dt: ["dt", "dd"],
  dd: ["dt", "dd"],
  tr: ["tr", "td", "th"],
  td: ["td", "th"],
  th: ["td", "th"],
  option: ["option"],
  thead: ["tbody", "tfoot"],
  tbody: ["thead", "tbody", "tfoot"],
  tfoot: ["thead", "tbody"],
});
const P_CLOSERS = new Set(["address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "main", "nav", "ol", "p", "pre", "section", "table", "ul"]);

const lineAt = (src: string, i: number) => src.slice(0, i).split("\n").length;

/** What HTML counts as white space; a non-breaking space in a value is part of it. */
const WS = "[ \\t\\n\\f\\r]";
const isWs = (c: string | undefined) => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f";

/** Splits "a=1 b='x y' c" into raw attribute strings, keeping each value's quotes; text that isn't clean attributes stays one piece. */
function splitAttrs(s: string): string[] {
  const out: string[] = [];
  const re = /([^ \t\n\f\r"'=<>/]+|\/)(?:[ \t\n\f\r]*=[ \t\n\f\r]*("[^"]*"|'[^']*'|[^ \t\n\f\r"'>]+))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m[1] === "/") continue;
    out.push(m[2] !== undefined ? `${m[1]}=${m[2]}` : m[1]!);
  }
  const whole = trimSpaces(s);
  return out.join("").replace(SPACES, "") === whole.replace(SPACES, "") ? out : [whole];
}

/**
 * The end of a tag whose name ends at `i`, read as browsers do: a quote counts only at the start of a value, so in <a "> the tag ends
 * at the first ">". Reading it otherwise, text in a value could be taken for markup, and changed until it is markup. -1: no end.
 */
function tagEnd(src: string, i: number): { end: number; selfClosing: boolean } {
  for (;;) {
    while (isWs(src[i]) || (src[i] === "/" && src[i + 1] !== ">")) i++;
    if (i >= src.length) return { end: -1, selfClosing: false };
    if (src[i] === "/") return { end: i + 1, selfClosing: true };
    if (src[i] === ">") return { end: i, selfClosing: false };
    // A name; "=" may be its first character.
    i++;
    while (i < src.length && !isWs(src[i]) && src[i] !== "/" && src[i] !== ">" && src[i] !== "=") i++;
    let k = i;
    while (isWs(src[k])) k++;
    if (src[k] !== "=") continue;
    i = k + 1;
    while (isWs(src[i])) i++;
    const q = src[i];
    if (q === '"' || q === "'") {
      const close = src.indexOf(q, i + 1);
      if (close < 0) return { end: -1, selfClosing: false };
      i = close + 1;
    } else while (i < src.length && !isWs(src[i]) && src[i] !== ">") i++;
  }
}

/** Where the text of a script, style and the like ends: the "</" of its end tag, or the end of the source. */
function rawEnd(src: string, from: number, name: string): number {
  if (name === "plaintext") return src.length;
  if (name === "pre") {
    // Its content is markup like any other, kept as it is.
    let i = from;
    while (i < src.length) {
      const t = tokenAt(src, i);
      if (t.token?.kind === "close" && t.token.name.toLowerCase() === "pre") return i;
      i = t.end;
      const inner = t.token?.kind === "open" ? t.token.name.toLowerCase() : "";
      if (inner !== "pre" && (RAW.has(inner) || inner === "title")) i = rawEnd(src, i, inner);
    }
    return src.length;
  }
  if (name !== "script") {
    const re = new RegExp(`</${name}(?=${WS}|[/>])`, "gi");
    re.lastIndex = from;
    return re.exec(src)?.index ?? src.length;
  }
  // "<!-- <script>" in a script hides the next end tag.
  const re = /<!--|-->|<\/?script(?=[ \t\n\f\r/>])/gi;
  re.lastIndex = from;
  let hidden = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m[0] === "<!--") {
      if (!hidden) hidden = 1;
      re.lastIndex = m.index + 2;
    } else if (m[0] === "-->") hidden = 0;
    else if (m[0][1] !== "/") hidden = hidden ? 2 : 0;
    else if (hidden === 2) hidden = 1;
    else return m.index;
  }
  return src.length;
}

const TAG_NAME = /<(\/?)([a-zA-Z][^ \t\n\f\r/>]*)/y;

/** The token at `i`; without `token` it is text. */
function tokenAt(src: string, i: number): { token?: HtmlToken; end: number } {
  if (src[i] !== "<") {
    const next = src.indexOf("<", i);
    return { end: next < 0 ? src.length : next };
  }
  if (src.startsWith("<!--", i)) {
    // "<!-->" and "<!--->" are whole comments, and "--!>" ends one too.
    const short = /^-?>/.exec(src.slice(i + 4, i + 6));
    let end = short ? i + 4 + short[0].length : -1;
    if (!short) {
      const re = /--!?>/g;
      re.lastIndex = i + 4;
      if (re.exec(src)) end = re.lastIndex;
    }
    if (end < 0) throw new HtmlSyntaxError("unclosed_comment", lineAt(src, i));
    return { token: { kind: "comment", text: src.slice(i, end) }, end };
  }
  // "<!x", "<?x" and "</ x" run to the next ">".
  if (src[i + 1] === "!" || src[i + 1] === "?" || (src[i + 1] === "/" && i + 2 < src.length && !/[a-z]/i.test(src[i + 2]!))) {
    const end = src.indexOf(">", i);
    if (end < 0) throw new HtmlSyntaxError("unclosed_tag", lineAt(src, i));
    return { token: { kind: "doctype", text: src.slice(i, end + 1).replace(SPACES, " ") }, end: end + 1 };
  }
  TAG_NAME.lastIndex = i;
  const tag = TAG_NAME.exec(src);
  if (!tag) return { end: i + 1 };
  const { end, selfClosing } = tagEnd(src, TAG_NAME.lastIndex);
  if (end < 0) throw new HtmlSyntaxError("unclosed_tag", lineAt(src, i));
  const name = tag[2]!;
  if (tag[1]) {
    const rest = src.slice(TAG_NAME.lastIndex, end);
    return { token: { kind: "close", name, ...(rest ? { rest } : {}) }, end: end + 1 };
  }
  return { token: { kind: "open", name, attrs: splitAttrs(src.slice(i + tag[0].length, selfClosing ? end - 1 : end)), selfClosing, source: src.slice(i, end + 1) }, end: end + 1 };
}

export function tokenizeHtml(src: string): HtmlToken[] {
  const out: HtmlToken[] = [];
  let i = 0;
  let text = "";
  const flush = () => {
    if (text) out.push({ kind: "text", text });
    text = "";
  };
  while (i < src.length) {
    const { token, end } = tokenAt(src, i);
    if (!token) text += src.slice(i, end);
    else {
      flush();
      out.push(token);
    }
    i = end;
    if (token?.kind !== "open") continue;
    const lower = token.name.toLowerCase();
    if (!RAW.has(lower) && lower !== "title") continue;
    // The content runs to the matching end tag, whatever is in it.
    const stop = rawEnd(src, i, lower);
    if (stop > i) out.push({ kind: "text", text: src.slice(i, stop) });
    i = stop;
  }
  flush();
  return out;
}

interface HtmlElement {
  type: "element";
  name: string;
  lower: string;
  attrs: string[];
  children: HtmlNode[];
  /** The start tag as written, in pages where even the spaces in it stay. */
  source?: string;
  /** Whether the source had an end tag (we never add one). */
  closed: boolean;
  selfClosing: boolean;
  closeName: string;
}
/** `stray`: an end tag without a start; browsers may still draw something for it ("</p>" is an empty paragraph). */
type HtmlNode = HtmlElement | { type: "stray"; text: string; lower: string } | { type: "text"; text: string } | { type: "comment"; text: string } | { type: "doctype"; text: string };

/** Deeper levels aren't indented further, so a long row of tags or brackets can't fill the memory with spaces. */
const MAX_INDENT = 100;

/** Browsers stop nesting at 512 levels as well; tags beyond are kept in their order, side by side, so nothing is lost. */
const MAX_NESTING = 512;

export function parseHtml(src: string): HtmlNode[] {
  const doubtful = isDoubtful(src);
  const root: HtmlElement = { type: "element", name: "", lower: "", attrs: [], children: [], closed: true, selfClosing: false, closeName: "" };
  const stack: HtmlElement[] = [root];
  const top = () => stack[stack.length - 1]!;
  for (const t of tokenizeHtml(src)) {
    if (t.kind === "text") top().children.push({ type: "text", text: t.text });
    else if (t.kind === "comment" || t.kind === "doctype") top().children.push({ type: t.kind, text: t.text });
    else if (t.kind === "open") {
      const lower = t.name.toLowerCase();
      const implied = IMPLIED[lower];
      if (implied && implied.includes(top().lower)) stack.pop();
      else if (P_CLOSERS.has(lower) && top().lower === "p") stack.pop();
      const el: HtmlElement = { type: "element", name: t.name, lower, attrs: t.attrs, children: [], closed: false, selfClosing: t.selfClosing, closeName: t.name, ...(doubtful ? { source: t.source } : {}) };
      top().children.push(el);
      if (!VOID.has(lower) && !t.selfClosing && (stack.length < MAX_NESTING || RAW.has(lower))) stack.push(el);
    } else {
      const lower = t.name.toLowerCase();
      const rest = t.rest && (doubtful || trimSpaces(t.rest)) ? t.rest : "";
      const at = stack.map((e) => e.lower).lastIndexOf(lower);
      if (at > 0) {
        stack[at]!.closed = true;
        stack[at]!.closeName = t.name + rest;
        stack.length = at;
      } else top().children.push({ type: "stray", text: `</${t.name}${rest}>`, lower });
    }
  }
  return root.children;
}

const openTag = (e: HtmlElement) => e.source ?? `<${e.name}${e.attrs.length ? " " + e.attrs.join(" ") : ""}${e.selfClosing ? " /" : ""}>`;
const closeTag = (e: HtmlElement) => (e.closed ? `</${e.closeName}>` : "");

const isBlock = (n: HtmlNode) => (n.type === "element" || n.type === "stray") && BLOCK.has(n.lower);
const isUnseen = (n: HtmlNode) => n.type === "comment" || n.type === "doctype" || (n.type === "element" && UNSEEN.has(n.lower));

/** Whether white space may be added or dropped before (step -1) or after (step 1) a child without a visible change. `edge`: at the parent's own edge. */
function freeSpace(list: HtmlNode[], i: number, step: -1 | 1, edge: boolean, besideText = true): boolean {
  // A long row of comments and scripts counts as text: looking further each time would take ages.
  for (let k = i + step; Math.abs(k - i) < 100; k += step) {
    const n = list[k];
    if (!n) return edge;
    if (n.type === "text") return besideText && (step < 0 ? /[ \t\n\f\r]$/.test(n.text) : /^[ \t\n\f\r]/.test(n.text));
    if (isBlock(n)) return true;
    if (!isUnseen(n)) return false;
  }
  return false;
}

/** Space characters that HTML folds into one; a non-breaking space is not among them. */
const SPACES = /[ \t\n\f\r]+/g;

function inlineText(nodes: HtmlNode[]): string {
  return nodes
    .map((n) => (n.type === "text" ? n.text.replace(SPACES, " ") : n.type === "element" ? openTag(n) + (RAW.has(n.lower) ? n.children.map((c) => (c.type === "text" ? c.text : "")).join("") : inlineText(n.children)) + closeTag(n) : n.text))
    .join("");
}
const trimSpaces = (s: string) => s.replace(/^[ \t\n\f\r]+/, "").replace(/[ \t\n\f\r]+$/, "");

export interface HtmlFormatOptions {
  indent: 2 | 4 | "tab";
  /** Longest line for putting a block element and its inline content on one line. */
  lineWidth: number;
}

export function formatHtml(src: string, o: HtmlFormatOptions): string {
  const unit = o.indent === "tab" ? "\t" : " ".repeat(o.indent);
  const lines: string[] = [];
  const put = (depth: number, s: string) => lines.push(unit.repeat(Math.min(depth, MAX_INDENT)) + s);
  const plain = new WeakMap<HtmlNode, boolean>();
  /** Text, or an element with nothing but text and such elements in it. */
  const isInline = (n: HtmlNode): boolean => {
    if (n.type === "text") return true;
    if (n.type !== "element" || BLOCK.has(n.lower) || RAW.has(n.lower) || UNSEEN.has(n.lower)) return false;
    let v = plain.get(n);
    if (v === undefined) plain.set(n, (v = n.children.every(isInline)));
    return v;
  };
  /** Whether a child may stand on lines of its own: not when that would put a space into the text. */
  const ownLines = (list: HtmlNode[], i: number, edge: boolean): boolean => {
    const n = list[i]!;
    if (isBlock(n)) return true;
    if (!freeSpace(list, i, -1, edge) || !freeSpace(list, i, 1, edge)) return false;
    if (n.type !== "element" || RAW.has(n.lower) || VOID.has(n.lower) || n.selfClosing || UNSEEN.has(n.lower)) return true;
    // The line breaks go inside its tags as well.
    return n.children.length > 0 && freeSpace([n, ...n.children], 0, 1, true) && freeSpace([...n.children, n], n.children.length, -1, true);
  };
  function print(nodes: HtmlNode[], depth: number, edge: boolean) {
    let run: HtmlNode[] = [];
    const flush = () => {
      const s = trimSpaces(inlineText(run));
      if (s) put(depth, s);
      run = [];
    };
    for (const [i, n] of nodes.entries()) {
      if (isInline(n) || !ownLines(nodes, i, edge)) {
        run.push(n);
        continue;
      }
      flush();
      if (n.type !== "element") {
        put(depth, n.text.trim());
        continue;
      }
      if (VOID.has(n.lower) || n.selfClosing) {
        put(depth, openTag(n));
        continue;
      }
      if (RAW.has(n.lower)) {
        const content = n.children.map((c) => (c.type === "text" ? c.text : "")).join("");
        put(depth, openTag(n) + content + closeTag(n));
        continue;
      }
      const inner = n.children.every(isInline) ? trimSpaces(inlineText(n.children)) : null;
      const one = inner !== null ? openTag(n) + inner + closeTag(n) : "";
      if (inner !== null && unit.length * depth + one.length <= o.lineWidth) {
        put(depth, one);
        continue;
      }
      put(depth, openTag(n));
      print(n.children, depth + 1, true);
      if (n.closed) put(depth, closeTag(n));
    }
    flush();
  }
  print(parseHtml(src), 0, true);
  const out = lines.join("\n") + (lines.length ? "\n" : "");
  return isDoubtful(src) && !sameButSpaces(src, out) ? src : out;
}

export interface HtmlMinifyOptions {
  removeComments: boolean;
  /** Minify the CSS inside <style> elements. */
  minifyStyles: boolean;
}

/** Elements whose content is text in HTML but may be markup inside SVG and MathML. */
const PLAIN_TEXT = /<(title|style|script)(?:[ \t\n\f\r]+[\w:-]+(?:="[^"<>]*")?)*[ \t\n\f\r]*>[^<]*<\/\1>/gi;
const MAYBE_MARKUP = /<(?:title|style|script|pre|textarea|iframe|noembed|noframes|noscript|xmp|plaintext)[ \t\n\f\r/>]|<!\[CDATA\[/i;

/**
 * Whether browsers may read parts of the page otherwise than we do: from the first SVG or MathML on (or a
 * select or frameset, where the older standard ignores these tags and reads their content), a title, style and the like that
 * isn't plain text, or a CDATA section. What looks like a comment may then be part of a value, and dropping it could free markup in it.
 */
function isDoubtful(src: string): boolean {
  const from = src.search(/<(?:svg|math|select|frameset)[ \t\n\f\r/>]/i);
  return from >= 0 && MAYBE_MARKUP.test(src.slice(from).replace(PLAIN_TEXT, ""));
}

/**
 * Whether two pages differ only in how much white space there is, and in whether there is any after a ">" or before a "<".
 * Doubtful pages are changed in no other way, whatever we took their parts for: if they were, the page is left as it is.
 */
function sameButSpaces(a: string, b: string): boolean {
  const bare = (s: string) => trimSpaces(s.replace(SPACES, " ").replace(/> /g, ">").replace(/ </g, "<"));
  return bare(a) === bare(b);
}

export function minifyHtml(src: string, o: HtmlMinifyOptions): string {
  const nodes = parseHtml(src);
  // All comments and the spaces in tags stay then: they may part characters that mean something together, such as "]" and "]>".
  const doubtful = isDoubtful(src);
  function out(list: HtmlNode[], parentRaw: boolean, edge: boolean): string {
    let s = "";
    list.forEach((n, i) => {
      if (n.type === "text") {
        if (parentRaw) {
          s += n.text;
          return;
        }
        let t = n.text.replace(SPACES, " ");
        // Spaces next to a block never show; those in or beside other elements part words.
        if (freeSpace(list, i, -1, edge)) t = t.replace(/^ /, "");
        // Of two spaces with only a comment or a script between them, the first one stays.
        if (freeSpace(list, i, 1, edge, false)) t = t.replace(/ $/, "");
        s += t;
      } else if (n.type === "comment") {
        // Conditional comments carry markup for old browsers; licence comments start with <!--!.
        if (!o.removeComments || /^<!--\[if|^<!--!/.test(n.text) || doubtful) s += n.text;
        // Without the comment, the texts around it might become a tag or an entity.
        else if (/(?:<[/!?]?|&#?\w*)$/.test(s.slice(-40))) s += "<!---->";
      } else if (n.type === "doctype" || n.type === "stray") s += n.text;
      else {
        s += openTag(n);
        if (n.lower === "style" && o.minifyStyles && !doubtful) {
          const css = n.children.map((c) => (c.type === "text" ? c.text : "")).join("");
          try {
            const small = minifyCss(css, { keepLicense: true, removeEmpty: true });
            // Never let the style end earlier than it did.
            s += /<\/style[\s/>]/i.test(small) ? css : small;
          } catch {
            s += css;
          }
        } else s += out(n.children, RAW.has(n.lower), BLOCK.has(n.lower));
        s += closeTag(n);
      }
    });
    return s;
  }
  const small = out(nodes, false, true);
  return doubtful && !sameButSpaces(src, small) ? src : small;
}

export function htmlStats(src: string): { elements: number; comments: number } {
  let elements = 0;
  let comments = 0;
  const walk = (list: HtmlNode[]) =>
    list.forEach((n) => {
      if (n.type === "element") {
        elements++;
        walk(n.children);
      } else if (n.type === "comment") comments++;
    });
  walk(parseHtml(src));
  return { elements, comments };
}

/* =============================== SQL =============================== */

type SqlToken = { kind: "word" | "string" | "ident" | "number" | "op" | "comma" | "open" | "close" | "semi" | "dot" | "line_comment" | "block_comment"; text: string; space?: boolean };

const SQL_KEYWORDS = new Set(
  `add all alter and any as asc between by case cast check column constraint create cross database default delete desc distinct drop else end exists false fetch first foreign from full group having if ilike in index inner insert interval into is join key left like limit natural not null nulls offset on or order outer over partition primary references replace returning right rows select set table then to true truncate union unique update using values view when where window with recursive except intersect lateral only next row filter`.split(
    " ",
  ),
);
const FUNCTION_LIKE = new Set(["count", "sum", "avg", "min", "max", "coalesce", "nullif", "cast", "left", "right", "replace"]);

/** Clauses that start a new line, longest first so "group by" wins over "group". */
const CLAUSES = [
  "insert into",
  "delete from",
  "group by",
  "order by",
  "partition by",
  "union all",
  "with recursive",
  "select distinct",
  "select",
  "from",
  "where",
  "having",
  "limit",
  "offset",
  "fetch",
  "union",
  "except",
  "intersect",
  "values",
  "update",
  "set",
  "returning",
  "with",
  "window",
];
const JOINS = ["left outer join", "right outer join", "full outer join", "left join", "right join", "full join", "inner join", "cross join", "natural join", "join"];

/** Operators of more than one character in the common databases, longest first: a space inside one would break the query. */
const SQL_OPERATORS = "!~~* <<= >>= <=> ->> #>> @@@ ||/ -|- &&& !~~ !~* ~~* :: := <> != <= >= == || |/ -> => #> #- @> <@ @@ @? ?| ?& !~ ~~ ~* && &< &> << >> <| |> ** += -= *= /= %=".split(" ").sort((a, b) => b.length - a.length);
/** Placeholders of programs and templates: %s, %(name)s, ${name}, {{ name }}. */
const SQL_PLACEHOLDER = /^(?:%(?:\(\w+\))?s(?![\p{L}\p{N}_])|\$\{[^}\n]{0,200}\}|\{\{[^\n]{0,200}?\}\})/u;
/** Names of temporary tables in SQL Server start with "#", which begins a comment in MySQL. */
const BEFORE_TABLE = new Set(["from", "join", "into", "table", "update", "exists", "on"]);

/** In standard SQL a backslash in a string is a character like any other ('C:\\'), in MySQL it takes the next one with it ('it\\'s'). */
export function tokenizeSql(src: string): SqlToken[] {
  const mysql = sqlTokens(src, "'");
  if (!mysql.open || !src.includes("\\")) return mysql.tokens;
  // Read one way, a string never ends: the other way is meant.
  for (const escapes of ["", "'\""]) {
    const r = sqlTokens(src, escapes);
    if (!r.open) return r.tokens;
  }
  return mysql.tokens;
}

/** `escapes`: the quotes inside which a backslash escapes. `open`: whether the last string has no end. */
function sqlTokens(src: string, escapes: string): { tokens: SqlToken[]; open: boolean } {
  let open = false;
  const out: SqlToken[] = [];
  // Where each $tag$ stands last: many tags without a partner would otherwise each be looked for to the end of the text.
  const lastTag = new Map<string, number>();
  for (const t of src.matchAll(/\$(?:[\p{L}_][\p{L}\p{N}_]*)?(?=\$)/gu)) lastTag.set(`${t[0]}$`, t.index);
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if (/\s/.test(c)) i++;
    else if (c === "#" && /^##?[\p{L}_]/u.test(rest) && out.length && BEFORE_TABLE.has(out[out.length - 1]!.text.toLowerCase())) {
      const text = /^#+[\p{L}\p{N}_$]*/u.exec(rest)![0];
      out.push({ kind: "ident", text });
      i += text.length;
    } else if (rest.startsWith("--") || (c === "#" && !/^#>/.test(rest))) {
      const e = src.indexOf("\n", i);
      const text = src.slice(i, e < 0 ? src.length : e).trimEnd();
      out.push({ kind: "line_comment", text });
      i = e < 0 ? src.length : e;
    } else if (rest.startsWith("/*")) {
      const e = src.indexOf("*/", i + 2);
      const text = src.slice(i, e < 0 ? src.length : e + 2);
      out.push({ kind: "block_comment", text });
      i += text.length;
    } else if ((m = /^\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/u.exec(rest)) && lastTag.get(m[0])! >= i + m[0].length) {
      // PostgreSQL's $$ … $$ holds any text, often a function's body.
      const e = src.indexOf(m[0], i + m[0].length) + m[0].length;
      out.push({ kind: "string", text: src.slice(i, e) });
      i = e;
    } else if ((m = SQL_PLACEHOLDER.exec(rest)) && !(c === "%" && /[\p{L}\p{N}_)\]"'`]/u.test(src[i - 1] ?? ""))) {
      out.push({ kind: "ident", text: m[0] });
      i += m[0].length;
    } else if (c === "'" || c === '"' || c === "`" || (m = /^(?:[nNeEbBxXrR]|[uU]&|_\w+)(?=')/.exec(rest))) {
      // A letter before the quote belongs to the string: N'…', E'…', x'1F'.
      const start = i;
      if (c !== "'" && c !== '"' && c !== "`") i += m![0].length;
      const c0 = src[i]!;
      // A doubled quote escapes itself; backslash escapes are kept as written.
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === "\\" && escapes.includes(c0)) j += 2;
        else if (src[j] === c0 && src[j + 1] === c0) j += 2;
        else if (src[j] === c0) break;
        else j++;
      }
      if (j >= src.length) open = true;
      out.push({ kind: c0 === "'" ? "string" : "ident", text: src.slice(start, j + 1) });
      i = j + 1;
    } else if (c === "[") {
      const e = src.indexOf("]", i);
      const text = src.slice(i, e < 0 ? src.length : e + 1);
      out.push({ kind: "ident", text });
      i += text.length;
    } else if ((m = /^(?:0x[0-9a-f_]+|\d[\d_]*\.?\d*(?:e[+-]?\d+)?[\p{L}\p{N}_$]*|\.\d+(?:e[+-]?\d+)?)/iu.exec(rest))) {
      out.push({ kind: "number", text: m[0] });
      i += m[0].length;
    } else if ((m = /^(?:@@?|[$:])?[\p{L}\p{N}_$]+/u.exec(rest))) {
      out.push({ kind: "word", text: m[0] });
      i += m[0].length;
    } else if (c === "," || c === "(" || c === ")" || c === ";" || c === ".") {
      const kind = ({ ",": "comma", "(": "open", ")": "close", ";": "semi", ".": "dot" } as const)[c];
      out.push({ kind, text: c, ...(c === "(" ? { space: i > 0 && /\s/.test(src[i - 1]!) } : {}) });
      i++;
    } else {
      const text = SQL_OPERATORS.find((op) => rest.startsWith(op)) ?? String.fromCodePoint(rest.codePointAt(0)!);
      out.push({ kind: "op", text });
      i += text.length;
    }
  }
  return { tokens: out, open };
}

export interface SqlFormatOptions {
  indent: 2 | 4 | "tab";
  keywordCase: "upper" | "lower" | "preserve";
}

export function formatSql(src: string, o: SqlFormatOptions): string {
  const toks = tokenizeSql(src);
  const unit = o.indent === "tab" ? "\t" : " ".repeat(o.indent);
  const lines: string[] = [];
  let cur = "";
  let curDepth = 0;
  const newline = (depth: number) => {
    if (cur.trim()) lines.push(unit.repeat(Math.min(curDepth, MAX_INDENT)) + cur.trim());
    cur = "";
    curDepth = depth;
  };
  const kw = (s: string) => (o.keywordCase === "upper" ? s.toUpperCase() : o.keywordCase === "lower" ? s.toLowerCase() : s);
  // One frame per open parenthesis: subqueries indent, other groups stay inline.
  const frames: { sub: boolean; base: number }[] = [];
  let base = 0;
  let betweenPending = false;
  let prev: SqlToken | null = null;
  let beforePrev: SqlToken | null = null;
  const words = (k: number, n: number) =>
    toks
      .slice(k, k + n)
      .map((t) => (t.kind === "word" ? t.text.toLowerCase() : "\0"))
      .join(" ");
  const write = (text: string, t: SqlToken) => {
    const p = prev;
    const noSpace =
      !cur ||
      t.kind === "comma" ||
      t.kind === "close" ||
      t.kind === "semi" ||
      t.kind === "dot" ||
      p?.kind === "dot" ||
      p?.kind === "open" ||
      (t.kind === "op" && t.text === "::") ||
      (p?.kind === "op" && p.text === "::") ||
      // The sign of "-1"; never two of them together, that would begin a comment.
      (p?.kind === "op" && (p.text === "-" || p.text === "+") && t.kind !== "op" && t.kind !== "line_comment" && (!beforePrev || ["op", "comma", "open"].includes(beforePrev.kind) || (beforePrev.kind === "word" && SQL_KEYWORDS.has(beforePrev.text.toLowerCase())))) ||
      // "count(" and "my_func(" stay together; "t (a, b)" keeps the space it was written with.
      (t.kind === "open" && p !== null && (FUNCTION_LIKE.has(p.text.toLowerCase()) || ((p.kind === "ident" || (p.kind === "word" && !SQL_KEYWORDS.has(p.text.toLowerCase()))) && !t.space)));
    cur += (noSpace ? "" : " ") + text;
  };

  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]!;
    beforePrev = k > 1 ? toks[k - 2]! : null;
    if (t.kind === "word") {
      const clause = CLAUSES.find((c) => words(k, c.split(" ").length) === c);
      const join = JOINS.find((c) => words(k, c.split(" ").length) === c);
      if (clause) {
        const n = clause.split(" ").length;
        const text = toks
          .slice(k, k + n)
          .map((x) => kw(x.text))
          .join(" ");
        newline(base);
        write(text, t);
        newline(base + 1);
        k += n - 1;
        prev = toks[k]!;
        continue;
      }
      if (join) {
        const n = join.split(" ").length;
        newline(base + 1);
        write(
          toks
            .slice(k, k + n)
            .map((x) => kw(x.text))
            .join(" "),
          t,
        );
        k += n - 1;
        prev = toks[k]!;
        continue;
      }
      const lower = t.text.toLowerCase();
      if (lower === "between") betweenPending = true;
      if ((lower === "and" || lower === "or") && !frames.some((f) => !f.sub && f.base === base)) {
        if (lower === "and" && betweenPending) betweenPending = false;
        else {
          newline(base + 1);
          write(kw(t.text), t);
          prev = t;
          continue;
        }
      }
      write(SQL_KEYWORDS.has(lower) ? kw(t.text) : t.text, t);
    } else if (t.kind === "open") {
      const next = toks[k + 1];
      const sub = next?.kind === "word" && /^(select|with)$/i.test(next.text);
      write("(", t);
      frames.push({ sub, base });
      if (sub) base = curDepth + 1;
    } else if (t.kind === "close") {
      const f = frames.pop();
      if (f?.sub) {
        base = f.base;
        newline(base + 1);
      }
      write(")", t);
    } else if (t.kind === "comma") {
      write(",", t);
      const inGroup = frames.length > 0 && !frames[frames.length - 1]!.sub;
      if (!inGroup) newline(base + 1);
    } else if (t.kind === "semi") {
      write(";", t);
      newline(0);
      lines.push("");
      base = 0;
      frames.length = 0;
    } else if (t.kind === "line_comment") {
      write(t.text, t);
      newline(curDepth);
    } else write(t.text, t);
    prev = t;
  }
  newline(0);
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n") + (lines.length ? "\n" : "");
}

/* ============================= Markdown ============================= */

const RE = {
  fence: /^( {0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/,
  atx: /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/,
  hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
  quote: /^ {0,3}> ?/,
  item: /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)/,
  setext: /^ {0,3}(=+|-+)[ \t]*$/,
  tableDelim: /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/,
  indented: /^(?: {4}|\t)/,
};

/** Width of a line's indent; a tab reaches the next multiple of four. */
function columns(line: string): number {
  let n = 0;
  for (const c of line) {
    if (c === " ") n++;
    else if (c === "\t") n += 4 - (n % 4);
    else break;
  }
  return n;
}

/** A line without the first columns of its indent; what a cut tab still reaches becomes spaces. */
function dropColumns(line: string, count: number): string {
  let n = 0;
  let i = 0;
  while (n < count && (line[i] === " " || line[i] === "\t")) n += line[i++] === " " ? 1 : 4 - (n % 4);
  return " ".repeat(Math.max(0, n - count)) + line.slice(i);
}

function splitRow(line: string): string[] {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|") && !l.endsWith("\\|")) l = l.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < l.length; i++) {
    if (l[i] === "\\" && l[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (l[i] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += l[i];
  }
  cells.push(cell.trim());
  return cells;
}

export interface MarkdownResult {
  html: string;
  headings: { level: number; text: string; id: string }[];
}

/** Renders CommonMark-style Markdown with GitHub tables, task lists, strikethrough and autolinks. Raw HTML is shown as text. */
/** Lists and quotes inside one another; markdown-it has the same limit. What is deeper stays text. */
const MAX_LEVELS = 100;

export function renderMarkdown(src: string, o: MarkdownOptions): MarkdownResult {
  const headings: MarkdownResult["headings"] = [];
  const ids = new Map<string, number>();
  const slugId = (text: string) => {
    const base =
      text
        .toLowerCase()
        .replace(/<[^>]+>/g, "")
        .replace(/&[a-z]+;|&#\d+;/g, "")
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .trim()
        .replace(/\s+/g, "-") || "section";
    const n = ids.get(base) ?? 0;
    ids.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
  const refs = new Map<string, LinkTarget>();
  // Links may name an address defined further down, so definitions are gathered first.
  let gathering = /^[ \t>*+\-\d.)]*\[[^\n]+\]:/m.test(src);
  const inline = (s: string) => (gathering ? "" : renderInline(s, o, refs));
  const heading = (level: number, raw: string) => {
    const inner = inline(raw.trim());
    const text = inner.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"');
    const id = slugId(text);
    headings.push({ level, text, id });
    return `<h${level} id="${escHtml(id)}">${inner}</h${level}>`;
  };
  const startsBlock = (l: string) => RE.fence.test(l) || RE.atx.test(l) || RE.hr.test(l) || RE.quote.test(l) || /^ {0,3}(?:[-*+]|1[.)])[ \t]+\S/.test(l);

  const startsTable = (lines: string[], i: number) =>
    lines[i]!.includes("|") && i + 1 < lines.length && lines[i + 1]!.includes("-") && RE.tableDelim.test(lines[i + 1]!) && splitRow(lines[i]!).length === splitRow(lines[i + 1]!).length;

  function blocks(lines: string[], tight: boolean, level = 0): string {
    const out: string[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i]!;
      let m: RegExpExecArray | null;
      if (!line.trim()) {
        i++;
        continue;
      }
      if ((m = RE.fence.exec(line))) {
        const indent = m[1]!.length;
        const fence = m[2]!;
        const lang = m[3]!;
        const body: string[] = [];
        i++;
        while (i < lines.length && !new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(lines[i]!)) {
          body.push(lines[i]!.replace(new RegExp(`^ {0,${indent}}`), ""));
          i++;
        }
        i++;
        const cls = lang ? ` class="language-${escHtml(lang)}"` : "";
        out.push(`<pre><code${cls}>${escHtml(body.join("\n"))}${body.length ? "\n" : ""}</code></pre>`);
        continue;
      }
      if ((m = RE.atx.exec(line))) {
        out.push(heading(m[1]!.length, m[2] ?? ""));
        i++;
        continue;
      }
      if (RE.hr.test(line)) {
        out.push("<hr>");
        i++;
        continue;
      }
      if (level < MAX_LEVELS && RE.quote.test(line)) {
        const body: string[] = [];
        while (i < lines.length && lines[i]!.trim() && (RE.quote.test(lines[i]!) || (body.length && !startsBlock(lines[i]!)))) {
          body.push(lines[i]!.replace(RE.quote, ""));
          i++;
        }
        out.push(`<blockquote>\n${blocks(body, false, level + 1)}\n</blockquote>`);
        continue;
      }
      if (level < MAX_LEVELS && (m = RE.item.exec(line))) {
        const ordered = /\d/.test(m[2]!);
        const marker = m[2]!.slice(-1);
        const items: string[][] = [];
        let loose = false;
        let sawBlank = false;
        const start = ordered ? parseInt(m[2]!, 10) : 1;
        while (i < lines.length) {
          const im = RE.item.exec(lines[i]!);
          if (!im || /\d/.test(im[2]!) !== ordered || im[2]!.slice(-1) !== marker) break;
          if (sawBlank) loose = true;
          const spaces = im[3] ?? " ";
          const used = im[1]!.length + im[2]!.length;
          const gap = spaces.includes("\t") ? columns(" ".repeat(used) + spaces) - used : spaces.length;
          const width = used + (gap > 4 ? 1 : gap);
          const body = [im[4] !== undefined ? (gap > 4 ? " ".repeat(gap - 1) : "") + im[4] : ""];
          i++;
          sawBlank = false;
          while (i < lines.length) {
            const l = lines[i]!;
            if (!l.trim()) {
              body.push("");
              sawBlank = true;
              i++;
              continue;
            }
            if (columns(l) >= width) {
              // A blank line between two blocks of one item makes the list loose.
              if (sawBlank) loose = true;
              body.push(dropColumns(l, width));
              sawBlank = false;
              i++;
            } else if (!sawBlank && !startsBlock(l) && !RE.item.test(l)) {
              body.push(l.trim());
              i++;
            } else break;
          }
          while (body.length && !body[body.length - 1]!.trim()) body.pop();
          items.push(body);
          if (sawBlank && !(i < lines.length && RE.item.test(lines[i]!))) break;
        }
        const tag = ordered ? "ol" : "ul";
        const startAttr = ordered && start !== 1 ? ` start="${start}"` : "";
        const lis = items.map((body) => {
          let first = body[0] ?? "";
          let task = "";
          const tm = /^\[([ xX])\][ \t]+/.exec(first);
          if (tm) {
            const [doneLabel, todoLabel] = o.taskLabels ?? ["Done", "Not done"];
            task = `<input type="checkbox" disabled${tm[1] !== " " ? ` checked aria-label="${escHtml(doneLabel)}"` : ` aria-label="${escHtml(todoLabel)}"`}> `;
            first = first.slice(tm[0].length);
          }
          const inner = blocks([first, ...body.slice(1)], !loose, level + 1);
          return `<li${task ? ' class="task-list-item"' : ""}>${task}${inner}</li>`;
        });
        out.push(`<${tag}${startAttr}${items.some((b) => /^\[[ xX]\][ \t]/.test(b[0] ?? "")) ? ' class="contains-task-list"' : ""}>\n${lis.join("\n")}\n</${tag}>`);
        continue;
      }
      if (line.includes("|") && i + 1 < lines.length && RE.tableDelim.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
        const head = splitRow(line);
        const aligns = splitRow(lines[i + 1]!).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
        if (aligns.length === head.length) {
          i += 2;
          const rows: string[][] = [];
          while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) rows.push(splitRow(lines[i++]!));
          const cell = (tag: string, text: string, k: number) => `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ""}>${inline(text)}</${tag}>`;
          const thead = `<thead>\n<tr>${head.map((h, k) => cell("th", h, k)).join("")}</tr>\n</thead>`;
          const tbody = rows.length ? `\n<tbody>\n${rows.map((r) => `<tr>${head.map((_, k) => cell("td", r[k] ?? "", k)).join("")}</tr>`).join("\n")}\n</tbody>` : "";
          out.push(`<table>\n${thead}${tbody}\n</table>`);
          continue;
        }
      }
      if (RE.indented.test(line) && !tight) {
        const body: string[] = [];
        while (i < lines.length && (RE.indented.test(lines[i]!) || !lines[i]!.trim())) body.push(lines[i++]!.replace(RE.indented, ""));
        while (body.length && !body[body.length - 1]!.trim()) body.pop();
        out.push(`<pre><code>${escHtml(body.join("\n"))}\n</code></pre>`);
        continue;
      }
      // Paragraph, possibly a setext heading.
      const para: string[] = [line.replace(/^\s+/, "")];
      i++;
      let setext = 0;
      while (i < lines.length && lines[i]!.trim()) {
        const sm = RE.setext.exec(lines[i]!);
        if (sm) {
          setext = sm[1]![0] === "=" ? 1 : 2;
          i++;
          break;
        }
        if (startsBlock(lines[i]!) || startsTable(lines, i)) break;
        para.push(lines[i]!.replace(/^\s+/, ""));
        i++;
      }
      const text = takeDefinitions(para.join("\n").trimEnd(), refs);
      if (!text) continue;
      if (setext) out.push(heading(setext, text));
      else out.push(tight ? inline(text) : `<p>${inline(text)}</p>`);
    }
    return out.join("\n");
  }

  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  if (gathering) {
    blocks(lines, false);
    gathering = false;
    headings.length = 0;
    ids.clear();
  }
  const html = blocks(lines, false);
  return { html: html ? html + "\n" : "", headings };
}
