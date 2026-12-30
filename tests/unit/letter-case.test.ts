import { describe, expect, it } from "vitest";
import { anyCase, finder, lowerCaseFor } from "@/lib/letter-case";
import { findPattern, renameAll, type RenameRules } from "@/tools/archive/bulk-rename";
import { dedupe, filterRows, type FilterOp } from "@/tools/data/csv-ops";
import { mergeCsv } from "@/tools/data/csv-merge";
import { diffLines } from "@/tools/diff/diff";
import { findInBlocks } from "@/tools/office/doc-find";
import { replaceIn } from "@/tools/office/sheet/find";
import { searchPages } from "@/tools/pdf/inspect/inspect";
import { transformText } from "@/tools/text/transform";

describe("letter case in Turkish and other languages", () => {
  const pairs: [string, string, boolean][] = [
    ["istanbul", "İSTANBUL", true], ["istanbul", "ISTANBUL", true], ["İstanbul", "istanbul", true], ["ığdır", "IĞDIR", true], ["IĞDIR", "ığdır", true],
    ["ID", "id", true], ["title", "TITLE", true], ["ısı", "isi", false], ["isi", "ısı", false], ["ı", "i", false], ["İ", "ı", false],
    ["ОДЕССА", "одесса", true], ["σας", "ΣΑΣ", true], ["ΣΑΣ", "σας", true], ["straße", "STRAẞE", true], ["a.b*(c)", "A.B*(C)", true], ["a.b", "axb", false], ["😀é", "😀É", true],
  ];
  it("finds a letter in the case it can have", () => {
    for (const [q, text, found] of pairs) {
      const label = `${q} in ${text}`;
      expect(finder(q)(`- ${text} -`), label).toBe(found);
      expect(findInBlocks([text], q, { matchCase: false, wholeWord: true }).length, label).toBe(found ? 1 : 0);
      expect(replaceIn(text, q, "x", { matchCase: false, wholeCell: true }), label).toBe(found ? "x" : text);
      expect(searchPages([{ page: 1, text }], q, { matchCase: false, wholeWord: true, ignoreAccents: false }).matches.length, label).toBe(found ? 1 : 0);
      expect(transformText(text, "find-replace", { find: q, replace: "x" }).text, label).toBe(found ? "x" : text);
      expect(text.search(findPattern({ find: q, regex: false, matchCase: false }) as RegExp) >= 0, label).toBe(found);
      for (const op of ["contains", "equals", "starts", "ends"] as FilterOp[]) {
        const r = filterRows({ header: null, body: [[text]] }, { column: 0, op, value: q, caseSensitive: false });
        expect(r.ok && r.table.body.length, `${label} ${op}`).toBe(found ? 1 : 0);
      }
    }
    expect(finder("")("anything")).toBe(true);
    expect(() => new RegExp(anyCase("^$.*+?()[]{}|\\/-&~#,"), "u")).not.toThrow();
  });

  it("filters whole cells and keeps exact letters when asked to", () => {
    const body = [[" Ankara "], ["ankara"], ["Ankara'da"], ["a\nb"]];
    const rows = (op: FilterOp, value: string, caseSensitive: boolean) => {
      const r = filterRows({ header: null, body }, { column: 0, op, value, caseSensitive });
      return r.ok ? r.table.body.length : -1;
    };
    expect([rows("equals", "ANKARA", false), rows("equals", "Ankara", true), rows("not_equals", "ankara", false), rows("starts", "Ankara", true), rows("ends", "DA", false), rows("equals", "a", false)]).toEqual([2, 1, 2, 1, 1, 0]);
  });

  it("tells equal rows and lines apart by the text's own language", () => {
    const o = { columns: [], keep: "first" as const, ignoreCase: true, trim: true };
    expect(dedupe({ header: null, body: [["KAPI"], ["kapı"], ["İZMİR"], ["izmir"], ["ısı"], ["isi"]] }, o).table.body.flat()).toEqual(["KAPI", "İZMİR", "ısı", "isi"]);
    expect(dedupe({ header: null, body: [["ID"], ["id"]] }, o).removed).toBe(1);
    const d = diffLines("KAPI\nİZMİR yolu", "kapı\nizmir YOLU", { ignoreCase: true, whitespace: "exact" });
    expect([d.added, d.removed]).toEqual([0, 0]);
    expect(lowerCaseFor(["TITLE"])("TITLE")).toBe("title");
  });

  it("joins the columns of CSV files however their names are written, and loses none", () => {
    const o = { header: true, by: "name", sourceColumn: null } as const;
    const r = mergeCsv([{ name: "a", rows: [["Şehir", "Satış"], ["Muş", "1"]] }, { name: "b", rows: [["SATIŞ", " ŞEHİR "], ["2", "Van"]] }], o);
    expect(r.rows).toEqual([["Şehir", "Satış"], ["Muş", "1"], ["Van", "2"]]);
    const two = mergeCsv([{ name: "a", rows: [["Tutar", "tutar"], ["1", "2"]] }, { name: "b", rows: [["TUTAR"], ["3"]] }], o);
    expect(two.rows).toEqual([["Tutar", "tutar"], ["1", "2"], ["3", ""]]);
  });

  it("changes the case of file names alike in every browser", () => {
    const rules = (over: Partial<RenameRules>): RenameRules => ({ find: "", replace: "", regex: false, matchCase: false, prefix: "", suffix: "", caseMode: "keep", spaces: "keep", numbering: { enabled: false, start: 1, step: 1, digits: 1, position: "suffix", separator: "" }, extension: { mode: "keep", value: "" }, ...over }) as RenameRules;
    const names = (list: string[], over: Partial<RenameRules>) => {
      const r = renameAll(list.map((name) => ({ name, folder: "" }) as Parameters<typeof renameAll>[0][number]), rules(over));
      return Array.isArray(r) ? r.map((x) => x.name) : r;
    };
    expect(names(["IMG_İSTANBUL.JPG", "IĞDIR TITLE.txt"], { caseMode: "lower" })).toEqual(["img_istanbul.JPG", "ığdır title.txt"]);
    expect(names(["izmir ağaç.txt", "title.txt"], { caseMode: "upper" })).toEqual(["İZMİR AĞAÇ.txt", "TITLE.txt"]);
    expect(names(["izmir ışık.txt", "IMG file.txt"], { caseMode: "title" })).toEqual(["İzmir Işık.txt", "Img File.txt"]);
    expect(names(["satis\u0327.txt"], { find: "ş", replace: "s" })).toEqual(["satis.txt"]);
    const same = renameAll([{ name: "satis\u0327.txt", folder: "" } as Parameters<typeof renameAll>[0][number]], rules({}));
    expect(Array.isArray(same) && same[0]!.changed).toBe(false);
  });
});
