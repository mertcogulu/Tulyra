import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { StyleGrid } from "../../tools/office/cell-style";
import { readOds, writeOds } from "../../tools/office/ods";
import { checkPassword, keepsPassword, permits, readXlsProtection, readXlsxProtection, shortHash, xlsProtection, type SheetProtection } from "../../tools/office/protection";
import { bookFromSheets, insertDelete, setCells, setHidden, setStyles, setWidths, type EditBook } from "../../tools/office/sheet/model";
import { isBlocked, isLocked, setProtected } from "../../tools/office/sheet/protect";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const b64 = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b)));
const styles: StyleGrid = [[undefined, { unlocked: true }], [{ hideFormula: true }, { unlocked: true, hideFormula: true, bold: true }]];
const rows = [["a", "b"], ["c", "d"]];
const o = { types: true, header: false };

describe("protected sheets", () => {
  it("know their short passwords", async () => {
    // Known values from other programs.
    expect(["test", "secret", "password"].map(shortHash)).toEqual(["CBEB", "DAA7", "83AF"]);
    const p: SheetProtection = { password: { kind: "short", hash: "CBEB" } };
    expect([await checkPassword(p, "test"), await checkPassword(p, "Test"), await checkPassword({}, "")]).toEqual([true, false, true]);
  });

  it("know their salted and ODF passwords", async () => {
    // Worked out here step by step: the hash of salt and password, then of each hash with its round's number.
    const salt = Uint8Array.from([1, 2, 200]);
    const text = Uint8Array.from([...salt, 0x67, 0, 0x5f, 1]); // "gş"
    let hash = await crypto.subtle.digest("SHA-512", text);
    for (let i = 0; i < 3; i++) hash = await crypto.subtle.digest("SHA-512", Uint8Array.from([...new Uint8Array(hash), i, 0, 0, 0]));
    const long: SheetProtection = { password: { kind: "long", algorithm: "SHA-512", hash: b64(hash), salt: b64(salt.buffer), spin: 3 } };
    expect([await checkPassword(long, "gş"), await checkPassword(long, "gs")]).toEqual([true, false]);
    const other = (change: object) => checkPassword({ password: { ...long.password!, ...change } as SheetProtection["password"] }, "gş");
    expect([await other({ algorithm: "MD4" }), await other({ spin: 1e9 }), await other({ salt: "%%" })]).toEqual([null, null, null]);
    const odf = async (digest: string, data: Uint8Array<ArrayBuffer>, name: string) => checkPassword({ password: { kind: "odf", digest, key: b64(await crypto.subtle.digest(name, data)) } }, "ab");
    expect(await odf("http://www.w3.org/2000/09/xmldsig#sha1", Uint8Array.from([97, 0, 98, 0]), "SHA-1")).toBe(true);
    expect(await odf("http://www.w3.org/2001/04/xmlenc#sha256", Uint8Array.from([97, 98]), "SHA-256")).toBe(true);
    expect(await odf("urn:other", Uint8Array.from([97, 98]), "SHA-256")).toBeNull();
  });

  it("are read from what files say", () => {
    expect([readXlsxProtection(undefined), readXlsxProtection({ password: "CBEB" }), readXlsxProtection({ sheet: "0" })]).toEqual([undefined, undefined, undefined]);
    expect(readXlsxProtection({ sheet: "true", password: "beb", formatCells: "0", sort: "1", objects: "1" })).toEqual({ flags: { formatCells: "0", objects: "1" }, password: { kind: "short", hash: "0BEB" } });
    const p = readXlsxProtection({ sheet: "1", formatRows: "0" })!;
    expect([permits(p, "formatRows"), permits(p, "formatCells"), permits(p, "selectLockedCells")]).toEqual([true, false, true]);
    expect(readXlsProtection(0, undefined)).toEqual({});
    for (const flags of [undefined, { sort: "0", objects: "1", selectLockedCells: "1" } as const]) expect(readXlsProtection(0xcbeb, xlsProtection({ flags }).bits)).toEqual({ ...(flags ? { flags } : {}), password: { kind: "short", hash: "CBEB" } });
  });

  it("are the same after saving and reading", () => {
    const short: SheetProtection = { flags: { formatCells: "0", scenarios: "1" }, password: { kind: "short", hash: "CBEB" } };
    const long: SheetProtection = { password: { kind: "long", algorithm: "SHA-512", hash: "aGFzaA==", salt: "c2FsdA==", spin: 100000 } };
    const odf: SheetProtection = { password: { kind: "odf", digest: "http://www.w3.org/2001/04/xmlenc#sha256", key: "a2V5" } };
    const sheets: Sheet[] = [short, long, odf, {}, undefined].map((protection, i) => ({ name: `S${i}`, rows, styles, ...(protection ? { protection } : {}) }));
    const seen = (list: Sheet[]) => list.map((s) => s.protection);
    const xlsx = writeXlsx(sheets, { numbers: true, header: false });
    const back = readXlsx(xlsx, { hidden: true, styles: true }).sheets;
    expect(seen(back)).toEqual([short, long, {}, {}, undefined]);
    expect(back[0]!.styles).toEqual(styles);
    expect(strFromU8(unzipSync(xlsx)["xl/worksheets/sheet1.xml"]!)).toContain('</sheetData><sheetProtection password="CBEB" sheet="1" scenarios="1" formatCells="0"/>');
    const xls = readXls(writeXls(sheets, { ...o, styles: true }), { styles: true }).sheets;
    expect(seen(xls)).toEqual([short, {}, {}, {}, undefined]);
    expect(xls[0]!.styles).toEqual(styles);
    const ods = readOds(writeOds(sheets, o), { hidden: true, styles: true }).sheets;
    expect(seen(ods)).toEqual([{}, {}, odf, {}, undefined]);
    expect(ods[0]!.styles).toEqual(styles);
    expect([short, long, odf, {}, undefined].map((p) => ["xlsx", "xls", "ods"].filter((f) => keepsPassword(p, f)).join())).toEqual(["xlsx,xls", "xlsx", "ods", "xlsx,xls,ods", "xlsx,xls,ods"]);
  });

  it("keep locked cells and the sheet's layout from changing", () => {
    const start = (flags?: SheetProtection["flags"]): EditBook => bookFromSheets([{ name: "S", rows, styles, protection: flags ? { flags } : {} }]);
    const blocked = (f: (b: EditBook) => EditBook, b = start()) => isBlocked(b.sheets[0], f(b).sheets[0]);
    const type = (row: number, col: number, raw = "x") => (b: EditBook) => setCells(b, 0, [{ row, col, raw }]);
    expect([blocked(type(0, 0)), blocked(type(0, 1)), blocked(type(5, 5)), blocked(type(0, 0, "a"))]).toEqual([true, false, true, false]);
    const bold = (col: number, more = {}) => (b: EditBook) => setStyles(b, 0, 0, col, 0, col, (st) => ({ ...st, bold: true, ...more }));
    expect([blocked(bold(0)), blocked(bold(1)), blocked(bold(0), start({ formatCells: "0" })), blocked(bold(0, { unlocked: true }), start({ formatCells: "0" }))]).toEqual([true, false, false, true]);
    const wide = (b: EditBook) => setWidths(b, 0, 0, 0, 20);
    const hide = (b: EditBook) => setHidden(b, 0, "row", 0, 0, true);
    expect([blocked(wide), blocked(wide, start({ formatColumns: "0" })), blocked(hide), blocked(hide, start({ formatRows: "0" }))]).toEqual([true, false, true, false]);
    expect(blocked((b) => insertDelete(b, 0, "row", 0, 1))).toBe(true);
    expect(blocked(type(0, 0), bookFromSheets([{ name: "S", rows }]))).toBe(false);
    const book = start();
    expect([isLocked(book.sheets[0], 0, 0), isLocked(book.sheets[0], 0, 1), isLocked(undefined, 0, 0)]).toEqual([true, false, false]);
    const off = setProtected(book, 0, false);
    expect([off.sheets[0]!.protection, setProtected(off, 0, false) === off, setProtected(off, 0, true).sheets[0]!.protection]).toEqual([undefined, true, {}]);
  });
});
