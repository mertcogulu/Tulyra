/**
 * Protected sheets: what a file says may be changed in them, and the password that lifts the protection, as files
 * hold it (never the password itself, only what it is checked against). It keeps cells from being changed by
 * mistake; nothing is encrypted. Own code.
 */
import { table } from "@/lib/table";

export interface SheetProtection {
  /** Excel's attributes that differ from their defaults ("formatCells": "0" allows formatting). */
  flags?: Record<string, "0" | "1">;
  password?: ProtectionPassword;
}
export type ProtectionPassword =
  | { kind: "short"; hash: string }
  | { kind: "long"; algorithm: string; hash: string; salt: string; spin: number }
  | { kind: "odf"; digest: string; key: string };

/** Each attribute, whether it forbids by default, and the bit that allows it in XLS files. */
const FLAGS: [name: string, forbids: boolean, bit: number][] = [
  ["objects", false, 0],
  ["scenarios", false, 1],
  ["formatCells", true, 2],
  ["formatColumns", true, 3],
  ["formatRows", true, 4],
  ["insertColumns", true, 5],
  ["insertRows", true, 6],
  ["insertHyperlinks", true, 7],
  ["deleteColumns", true, 8],
  ["deleteRows", true, 9],
  ["selectLockedCells", false, 10],
  ["sort", true, 11],
  ["autoFilter", true, 12],
  ["pivotTables", true, 13],
  ["selectUnlockedCells", false, 14],
];
const HASHES: Record<string, string> = table({ "SHA-1": "SHA-1", "SHA-256": "SHA-256", "SHA-384": "SHA-384", "SHA-512": "SHA-512" });
/** The most rounds a password is checked with; Excel uses 100,000. */
const MAX_SPIN = 1_000_000;

const isTrue = (v: string | undefined) => v === "1" || v === "true";
const flagged = (is: (name: string, forbids: boolean, bit: number) => boolean) => {
  const flags: Record<string, "0" | "1"> = {};
  for (const [name, forbids, bit] of FLAGS) if (is(name, forbids, bit) !== forbids) flags[name] = forbids ? "0" : "1";
  return Object.keys(flags).length ? { flags } : {};
};
const forbidden = (p: SheetProtection, name: string, forbids: boolean) => (p.flags?.[name] ? p.flags[name] === "1" : forbids);

/** Whether a protected sheet allows what an attribute names. */
export const permits = (p: SheetProtection, name: string) => !forbidden(p, name, FLAGS.find(([n]) => n === name)?.[1] ?? true);

/* ---------- XLSX ---------- */

export function readXlsxProtection(a: Record<string, string> | undefined): SheetProtection | undefined {
  if (!a || !isTrue(a.sheet)) return undefined;
  const spin = Number(a.spinCount ?? 0);
  const password: ProtectionPassword | undefined =
    a.hashValue && a.algorithmName
      ? { kind: "long", algorithm: a.algorithmName, hash: a.hashValue, salt: a.saltValue ?? "", spin: Number.isInteger(spin) && spin >= 0 ? spin : 0 }
      : a.password && /^[0-9a-f]{1,4}$/i.test(a.password) && parseInt(a.password, 16)
        ? { kind: "short", hash: a.password.toUpperCase().padStart(4, "0") }
        : undefined;
  return { ...flagged((name, forbids) => (a[name] === undefined ? forbids : isTrue(a[name]))), ...(password ? { password } : {}) };
}

export function xlsxProtectionXml(p: SheetProtection, esc: (s: string) => string): string {
  const w = p.password;
  const key =
    w?.kind === "long" ? ` algorithmName="${esc(w.algorithm)}" hashValue="${esc(w.hash)}" saltValue="${esc(w.salt)}" spinCount="${w.spin}"` : w?.kind === "short" ? ` password="${w.hash}"` : "";
  return `<sheetProtection${key} sheet="1"${FLAGS.map(([name]) => (p.flags?.[name] ? ` ${name}="${p.flags[name]}"` : "")).join("")}/>`;
}

/* ---------- XLS ---------- */

/** From the password's number (0: none) and the bits for what is allowed (none: Excel's defaults). */
export function readXlsProtection(hash: number, bits: number | undefined): SheetProtection {
  return { ...(bits === undefined ? {} : flagged((_, __, bit) => !(bits & (1 << bit)))), ...(hash ? { password: { kind: "short" as const, hash: hash.toString(16).toUpperCase().padStart(4, "0") } } : {}) };
}
export const xlsProtection = (p: SheetProtection) => ({
  hash: p.password?.kind === "short" ? parseInt(p.password.hash, 16) : 0,
  bits: FLAGS.reduce((n, [name, forbids, bit]) => (forbidden(p, name, forbids) ? n : n | (1 << bit)), 0),
});

/* ---------- ODS ---------- */

export function readOdfProtection(a: Record<string, string>): SheetProtection | undefined {
  if (a["table:protected"] !== "true") return undefined;
  const key = a["table:protection-key"];
  return key ? { password: { kind: "odf", digest: a["table:protection-key-digest-algorithm"] ?? "http://www.w3.org/2000/09/xmldsig#sha1", key } } : {};
}
export function odfProtectionXml(p: SheetProtection | undefined, esc: (s: string) => string): string {
  if (!p) return "";
  const w = p.password;
  return ` table:protected="true"${w?.kind === "odf" ? ` table:protection-key="${esc(w.key)}" table:protection-key-digest-algorithm="${esc(w.digest)}"` : ""}`;
}

/** Whether a kind of file can hold a sheet's password; else the sheet is protected in it without one. */
export const keepsPassword = (p: SheetProtection | undefined, format: string) => !p?.password || (p.password.kind === "odf" ? format === "ods" : p.password.kind === "short" ? format === "xlsx" || format === "xls" : format === "xlsx");

/* ---------- passwords ---------- */

/** The number that Excel's old protection keeps of a password. */
export function shortHash(password: string): string {
  let hash = 0;
  const turn = () => (hash = ((hash >> 14) & 1) | ((hash << 1) & 0x7fff));
  for (let i = password.length - 1; i >= 0; i--) {
    turn();
    hash ^= password.charCodeAt(i) & 0xff;
  }
  turn();
  hash ^= password.length ^ 0xce4b;
  return hash.toString(16).toUpperCase().padStart(4, "0");
}

const utf16 = (s: string) => {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) out.set([s.charCodeAt(i) & 0xff, s.charCodeAt(i) >> 8], i * 2);
  return out;
};
const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const digest = async (name: string, data: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest(name, data));

/** Whether a password lifts a sheet's protection; null when its kind can't be checked here. */
export async function checkPassword(p: SheetProtection, typed: string): Promise<boolean | null> {
  const w = p.password;
  if (!w) return true;
  if (w.kind === "short") return shortHash(typed) === w.hash;
  if (w.kind === "odf") {
    const name = /#sha256$/.test(w.digest) ? "SHA-256" : /#sha1$/.test(w.digest) ? "SHA-1" : null;
    if (!name) return null;
    // Programs differ in how they turn the password into bytes.
    for (const data of [new TextEncoder().encode(typed), utf16(typed)]) if (base64(await digest(name, data)) === w.key.trim()) return true;
    return false;
  }
  const name = HASHES[w.algorithm.toUpperCase()];
  if (!name || w.spin > MAX_SPIN) return null;
  let salt: string;
  try {
    salt = atob(w.salt);
  } catch {
    return null;
  }
  const text = utf16(typed);
  const start = new Uint8Array(salt.length + text.length);
  for (let i = 0; i < salt.length; i++) start[i] = salt.charCodeAt(i);
  start.set(text, salt.length);
  let hash = await digest(name, start);
  const round = new Uint8Array(hash.length + 4);
  for (let i = 0; i < w.spin; i++) {
    round.set(hash);
    new DataView(round.buffer).setUint32(hash.length, i, true);
    hash = await digest(name, round);
  }
  return base64(hash) === w.hash.trim();
}
