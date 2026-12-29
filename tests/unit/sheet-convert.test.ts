import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import { convertSheets } from "../../tools/office/sheet/convert";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const ALL = { formulas: true, styles: true, merges: true, freeze: true, widths: true, heights: true, hidden: true };
const KEEP = { formulas: true, formatting: true, header: false, freeze: false };
const typed = { numbers: true, dates: true, booleans: true, header: false };

describe("convertSheets", () => {
  it("keeps formulas with the results in the file, without calculating them", () => {
    // 99 isn't 2 + 3: the saved result stays.
    const sheets: Sheet[] = [{ name: "S", rows: [["2", "3", "99"], ["TRUE", "#DIV/0!", "2024-03-01"]], formulas: [["", "", "=A1+B1"], ["=A1=2", "=1/0", "=DATE(2024,3,1)"]] }];
    const x = convertSheets(sheets, "xlsx", KEEP);
    expect([x.kept, x.left]).toEqual([4, 0]);
    const back = readXlsx(writeXlsx(x.sheets, { ...typed, cell: x.cell }), ALL).sheets[0]!;
    expect(back.rows).toEqual(sheets[0]!.rows);
    expect(back.formulas![0]![2]).toMatch(/^=?A1\+B1$/);

    const o = convertSheets(sheets, "ods", KEEP);
    const ods = readOds(writeOds(o.sheets, { types: true, header: false, formula: o.formula }), ALL).sheets[0]!;
    expect(ods.rows).toEqual(sheets[0]!.rows);
    expect(ods.formulas![0]![2]).toMatch(/^=?A1\+B1$/);
  });

  it("writes results for formulas that can't be carried over, and counts them", () => {
    const sheets: Sheet[] = [{ name: "S", rows: [["1", "2", "3"]], formulas: [["=1+", "=Unknown_name*2", "=1+2"]] }];
    const x = convertSheets(sheets, "xlsx", KEEP);
    expect([x.kept, x.left]).toEqual([1, 2]);
    expect(x.cell(0, 0, 0)).toBeNull();
    expect(convertSheets(sheets, "xls", KEEP)).toMatchObject({ kept: 1, left: 2 });
    expect(convertSheets(sheets, "ods", { ...KEEP, formulas: false })).toMatchObject({ kept: 0, left: 3 });
  });

  it("keeps defined names in every format, following their sheets", () => {
    const names = [{ name: "New", formula: "=IFERROR('A/B'!$A$1,2)" }, { name: "Rate", formula: "=0.5" }, { name: "Sales", formula: "='A/B'!$A$1:$A$2" }];
    const cell = { top: 0, left: 3, bottom: 0, right: 3 };
    const sheets: Sheet[] = [
      { name: "A/B", rows: [["1"], ["2"]] },
      { name: "T", rows: [["1.5", "0.5", "1"]], formulas: [["=SUM(Sales)*Rate", "=Sales*Rate", "=New"]], validations: [{ ranges: [cell], type: "list", formulas: ["=Sales"] }] },
    ];
    const all = { ...ALL, names: true, validations: true };
    const x = convertSheets(sheets, "xlsx", { ...KEEP, names });
    const xlsx = readXlsx(writeXlsx(x.sheets, { ...typed, cell: x.cell, names: x.names }), all);
    const [kept, list] = [[{ name: "New", formula: "=IFERROR(A_B!$A$1,2)" }, names[1]!, { name: "Sales", formula: "=A_B!$A$1:$A$2" }], [{ ranges: [cell], type: "list", formulas: ["=Sales"] }]];
    expect(xlsx.names!.map((n) => ({ ...n, formula: n.formula.replace(/'/g, "") }))).toEqual(kept);
    expect([xlsx.sheets[1]!.formulas, xlsx.sheets[1]!.validations]).toEqual([sheets[1]!.formulas, list]);
    const o = convertSheets(sheets, "ods", { ...KEEP, names });
    const ods = readOds(writeOds(o.sheets, { types: true, header: false, formula: o.formula, names: o.names }), all);
    expect(ods.names!.map((n) => n.name)).toEqual(["New", "Rate", "Sales"]);
    expect([ods.sheets[1]!.formulas, ods.sheets[1]!.validations]).toEqual([sheets[1]!.formulas, list]);
    // XLS files have no IFERROR.
    const b = convertSheets(sheets, "xls", { ...KEEP, names });
    expect([b.kept, b.left, b.names]).toEqual([2, 1, [{ name: "Rate", formula: "=0.5" }, kept[2]].map((n) => ({ ...n, formula: expect.stringMatching(/^=(0\.5|'?A_B'?!\$A\$1:\$A\$2)$/) }))]);
    const xls = readXls(writeXls(b.sheets, { types: true, header: false, styles: true, formula: b.tokens, names: b.names }), all);
    expect([xls.names, xls.sheets[1]!.formulas, xls.sheets[1]!.validations]).toEqual([[names[1], kept[2]], [["=SUM(Sales)*Rate", "=Sales*Rate"]], list]);
    expect(convertSheets(sheets, "ods", { ...KEEP, formulas: false, formatting: false, names }).names).toEqual([]);
  });

  it("follows sheets whose names Excel doesn't take", () => {
    const sheets: Sheet[] = [
      { name: "A/B", rows: [["7"]] },
      { name: "T", rows: [["7"]], formulas: [["='A/B'!A1"]] },
    ];
    const x = convertSheets(sheets, "xlsx", KEEP);
    const back = readXlsx(writeXlsx(x.sheets, { ...typed, cell: x.cell }), ALL);
    expect(back.sheets[0]!.name).toBe("A_B");
    expect(back.sheets[1]!.formulas![0]![0]).toMatch(/^=?'?A_B'?!A1$/);
  });

  it("adds a bold first row to the formatting, and leaves the input as it is", () => {
    const sheets: Sheet[] = [{ name: "S", rows: [["a", "b"], ["1", "2"]], styles: [[{ fill: "FF0000" }]], merges: [{ top: 1, left: 0, bottom: 1, right: 1 }] }];
    const before = structuredClone(sheets);
    const x = convertSheets(sheets, "xls", { ...KEEP, header: true, freeze: true });
    const back = readXls(writeXls(x.sheets, { types: true, header: false, styles: true }), ALL).sheets[0]!;
    expect(back.styles![0]).toEqual([{ fill: "FF0000", bold: true }, { bold: true }]);
    expect([back.freeze, back.merges]).toEqual([{ rows: 1, cols: 0 }, sheets[0]!.merges]);
    expect(sheets).toEqual(before);
    expect(convertSheets(sheets, "xls", { ...KEEP, formatting: false }).sheets).toEqual([{ name: "S", rows: sheets[0]!.rows }]);
  });
});
