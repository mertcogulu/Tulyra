/**
 * Equations of documents as text: Word's (Office Math, m:oMath) and OpenDocument's (MathML objects). Powers and indices become
 * superscript and subscript, the rest is written on the line: (a+b)/c, √(x+1), [a, b; c, d]. Own code.
 */
import { table } from "@/lib/table";
import type { Run } from "./docx";
import { elements, localName, textOf, type XNode } from "./xml";

/** Pieces of an equation: text, some of it raised or lowered. */
type Piece = Pick<Run, "text" | "sup" | "sub">;

const isSimple = (text: string) => /^(?:[\p{L}\p{M}]+|[\p{N}.,]+|.)$/u.test(text) || text === "";
/** Pieces in one line of plain text, for places that are raised or lowered already. */
const inLine = (list: Piece[]): string => list.map((p) => (p.sup || p.sub ? `${p.sup ? "^" : "_"}${isSimple(p.text) ? p.text : `(${p.text})`}` : p.text)).join("");
const t = (text: string): Piece[] => (text ? [{ text }] : []);
const grouped = (list: Piece[]): Piece[] => (isSimple(inLine(list)) ? list : [...t("("), ...list, ...t(")")]);
const script = (list: Piece[], kind: "sup" | "sub"): Piece[] => {
  const text = inLine(list).trim();
  return text ? [{ text, [kind]: true }] : [];
};
/** What a power or an index stands on: put in brackets when it has one already, or is a sum or a fraction. */
const base = (list: Piece[]): Piece[] => (list.length === 1 && isSimple(list[0]!.text) ? list : /^[([{|].*[)\]}|]$/u.test(inLine(list)) ? list : grouped(list));
const over = (a: Piece[], b: Piece[], sign = "/"): Piece[] => [...grouped(a), ...t(sign), ...grouped(b)];
const root = (inside: Piece[], degree: Piece[] = []): Piece[] => [...script(degree, "sup"), ...t("√"), ...grouped(inside)];
const list = (items: Piece[][], sign: string): Piece[] => items.flatMap((x, k) => (k ? [...t(sign), ...x] : x));
/** Signs drawn over a letter follow it as combining marks; over more than one, they are left out. */
const accented = (inside: Piece[], mark: string): Piece[] => (mark && [...inLine(inside)].length === 1 ? t(`${inLine(inside)}${mark}`) : inside);

const COMBINING: Record<string, string> = table({ "^": "\u0302", "ˆ": "\u0302", "~": "\u0303", "˜": "\u0303", "¯": "\u0305", "‾": "\u0305", "_": "\u0332", "→": "\u20d7", "⃗": "\u20d7", "˙": "\u0307", ".": "\u0307", "¨": "\u0308", "´": "\u0301", "`": "\u0300", "ˇ": "\u030c" });
const combining = (chr: string) => (/^\p{M}$/u.test(chr) ? chr : (COMBINING[chr] ?? ""));

/** Pieces as runs of a document: neighbours alike joined. */
function runsOfPieces(pieces: Piece[]): Run[] {
  const out: Run[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    if (last && last.sup === p.sup && last.sub === p.sub) last.text += p.text;
    else out.push({ ...p });
  }
  return out.filter((r) => r.text);
}

/* ---------- Word ---------- */

const kid = (n: XNode, name: string) => elements(n).find((c) => c.name === name);
/** A setting's value in the properties of a structure; undefined when there is none. */
const setting = (n: XNode, name: string): string | undefined => {
  const at = kid(n, `${n.name}Pr`);
  const s = at && kid(at, name);
  return s && (s.attrs["m:val"] ?? "");
};
const isOn = (v: string | undefined) => v !== undefined && !["0", "false", "off"].includes(v);

function word(n: XNode | undefined): Piece[] {
  if (!n) return [];
  const part = (name: string) => word(kid(n, name));
  const parts = (name: string) => elements(n).filter((c) => c.name === name).map(word);
  switch (n.name) {
    case "m:r":
      return t(elements(n).filter((c) => c.name === "m:t" || c.name === "w:t").map(textOf).join(""));
    case "m:f":
      return setting(n, "m:type") === "noBar" ? [...t("("), ...part("m:num"), ...t("¦"), ...part("m:den"), ...t(")")] : over(part("m:num"), part("m:den"));
    case "m:sSup":
      return [...base(part("m:e")), ...script(part("m:sup"), "sup")];
    case "m:sSub":
      return [...base(part("m:e")), ...script(part("m:sub"), "sub")];
    case "m:sSubSup":
      return [...base(part("m:e")), ...script(part("m:sub"), "sub"), ...script(part("m:sup"), "sup")];
    case "m:sPre":
      return [...script(part("m:sub"), "sub"), ...script(part("m:sup"), "sup"), ...part("m:e")];
    case "m:rad":
      return root(part("m:e"), isOn(setting(n, "m:degHide")) ? [] : part("m:deg"));
    case "m:nary": {
      const shown = (which: "sub" | "sup") => (isOn(setting(n, `m:${which}Hide`)) ? [] : script(part(`m:${which}`), which));
      return [...t(setting(n, "m:chr") ?? "∫"), ...shown("sub"), ...shown("sup"), ...t(" "), ...part("m:e")];
    }
    case "m:d":
      return [...t(setting(n, "m:begChr") ?? "("), ...list(parts("m:e"), setting(n, "m:sepChr") || "|"), ...t(setting(n, "m:endChr") ?? ")")];
    case "m:func":
      return [...part("m:fName"), ...t(" "), ...part("m:e")];
    case "m:limLow":
      return [...part("m:e"), ...script(part("m:lim"), "sub")];
    case "m:limUpp":
      return [...part("m:e"), ...script(part("m:lim"), "sup")];
    case "m:m":
      return [...t("["), ...list(parts("m:mr"), "; "), ...t("]")];
    case "m:mr":
      return list(parts("m:e"), ", ");
    case "m:eqArr":
      return list(parts("m:e"), "\n");
    case "m:acc":
      return accented(part("m:e"), combining(setting(n, "m:chr") ?? "\u0302"));
    case "m:bar":
      return accented(part("m:e"), setting(n, "m:pos") === "top" ? "\u0305" : "\u0332");
    case "w:del":
    case "w:moveFrom":
      return [];
    case "m:oMathPara":
      return list(parts("m:oMath"), "\n");
    default:
      return n.name.endsWith("Pr") ? [] : elements(n).flatMap(word);
  }
}

/** A Word equation (m:oMath or m:oMathPara) as runs. */
export const wordEquation = (n: XNode): Run[] => runsOfPieces(word(n));

/* ---------- MathML ---------- */

function mathml(n: XNode | undefined): Piece[] {
  if (!n) return [];
  const kids = elements(n);
  const at = (k: number) => mathml(kids[k]);
  const all = () => kids.flatMap(mathml);
  switch (localName(n.name)) {
    case "mi":
    case "mn":
    case "mtext":
    case "ms":
      return t(textOf(n).trim());
    case "mo": {
      const sign = textOf(n).trim();
      return t(/^[=<>≤≥≠≈≡→⇒⇔]$/u.test(sign) ? ` ${sign} ` : sign);
    }
    case "mspace":
      return t(" ");
    case "mfrac":
      return over(at(0), at(1));
    case "msup":
      return [...base(at(0)), ...script(at(1), "sup")];
    case "msub":
      return [...base(at(0)), ...script(at(1), "sub")];
    case "msubsup":
    case "munderover":
      return [...base(at(0)), ...script(at(1), "sub"), ...script(at(2), "sup")];
    case "munder":
    case "mover": {
      // Each part is read once: reading one again at every level would take time without end in a damaged file.
      const [inside, sign] = [at(0), at(1)];
      const under = localName(n.name) === "munder";
      const mark = combining(inLine(sign).trim());
      return mark ? accented(inside, under ? "\u0332" : mark) : [...base(inside), ...script(sign, under ? "sub" : "sup")];
    }
    case "msqrt":
      return root(all());
    case "mroot":
      return root(at(0), at(1));
    case "mfenced":
      return [...t(n.attrs.open ?? "("), ...list(kids.map(mathml), n.attrs.separators?.trim()[0] ?? ", "), ...t(n.attrs.close ?? ")")];
    case "mtable":
      return kids.every((r) => elements(r).length === 1) ? list(kids.map(mathml), "\n") : [...t("["), ...list(kids.map(mathml), "; "), ...t("]")];
    case "mtr":
      return list(kids.map(mathml), ", ");
    case "semantics":
      return at(0);
    case "annotation":
    case "annotation-xml":
    case "mphantom":
      return [];
    default:
      return all();
  }
}

/** A MathML equation as runs; null for a tree without one. */
export function mathmlEquation(doc: XNode): Run[] | null {
  const math = localName(doc.name) === "math" ? doc : elements(doc).find((c) => localName(c.name) === "math");
  return math ? runsOfPieces(mathml(math)) : null;
}
