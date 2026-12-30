import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import { bookFromSheets, Calculator, odsSheets, xlsxSheets, type EditBook } from "../../tools/office/sheet/model";
import { inlineNames } from "../../tools/office/sheet/names";
import { fromOdf, toOdf } from "../../tools/office/sheet/odf-formula";

describe("OpenFormula", () => {
  it.each([
    ["=SUM(A1:$B$2,C3)", "of:=SUM([.A1:.$B$2];[.C3])"],
    ["=Sheet2!A1+'My sheet'!B2&'It''s'!C3", "of:=[$Sheet2.A1]+[$'My sheet'.B2]&[$'It''s'.C3]"],
    ['=IF(A1>1,"a,b;[.C1]",TRUE)', 'of:=IF([.A1]>1;"a,b;[.C1]";TRUE())'],
    ["=SUM(A:A,$2:3,Data!$B:C)", "of:=SUM([.A:.A];[.$2:.3];[$Data.$B:.C])"],
    ["=SUM(LARGE(A1:A9,{1,2;3,4}))", "of:=SUM(LARGE([.A1:.A9];{1;2|3;4}))"],
    ["=XLOOKUP(1,A1:A2,B1:B2)", "of:=COM.MICROSOFT.XLOOKUP(1;[.A1:.A2];[.B1:.B2])"],
    ["=STDEV.S(A1:A9)*10%", "of:=COM.MICROSOFT.STDEV.S([.A1:.A9])*10%"],
    ["=IFNA(#N/A,-A1^2)", "of:=IFNA(#N/A;-[.A1]^2)"],
    ["='Лист 2'!A1", "of:=[$'Лист 2'.A1]"],
  ])("%s is %s in files", (typed, file) => {
    expect(toOdf(typed)).toBe(file);
    expect(fromOdf(file)).toBe(typed);
  });

  it("reads other ways of writing", () => {
    expect(fromOdf("of:=IF(TRUE();1;FALSE( ))")).toBe("=IF(TRUE,1,FALSE)");
    expect(fromOdf("oooc:=SUM([.A1:.A2];1)")).toBe("=SUM(A1:A2,1)");
    expect(fromOdf("msoxl:=SUM(A1:A2,1)")).toBe("=SUM(A1:A2,1)");
    expect(fromOdf("of:=[$Sheet1.A1:$Sheet1.B2]")).toBe("=Sheet1!A1:B2");
    expect(fromOdf("of:=SUM([.#REF!];[$Sheet2.A#REF!])")).toBe("=SUM(#REF!,#REF!)");
    expect(fromOdf('of:=IF([.A1];TRUE();"x|y")')).toBe('=IF(A1,TRUE,"x|y")');
    expect(toOdf("=SUM(1;true;x)")).toBe("of:=SUM(1;TRUE();x)");
  });

  it("reads damaged formulas quickly", () => {
    const start = performance.now();
    for (const f of [`['${"''".repeat(4000)}`, `[${"'a'".repeat(2700)}`, "['".repeat(8000), '"'.repeat(8191), "[".repeat(16_000)]) for (let i = 0; i < 20; i++) fromOdf(`of:=${f}`);
    expect(fromOdf(`of:=${"1+".repeat(50_000)}1`)).toHaveLength(100_002);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("leaves what the editor can't have as it is", () => {
    for (const f of ["['file:///tmp/a.ods'#$Sheet1.A1]", "SUM([$A.A1:$B.A1])", "SUM([.A1:.B])", "SUM([.A1]~[.A2])"]) {
      const book = bookFromSheets([{ name: "S", rows: [["7"]], formulas: [[fromOdf(`of:=${f}`)]] }]);
      const calc = new Calculator(book);
      expect(calc.note(0, 0, 0), f).toBe("kept");
      expect(calc.display(0, 0, 0)).toBe("7");
    }
  });
});

describe("names", () => {
  it("count towards the limit even when they can't be used", () => {
    // Too long for a sheet: B1048576 moved down has no place.
    const inline = inlineNames(new Map([["|far", `${"B1048576+".repeat(400)}1`]]))!;
    const start = performance.now();
    for (let r = 1; r < 40_000; r++) inline("=far", 0, r, 0);
    expect(performance.now() - start).toBeLessThan(8000);
    expect(inline("=far", 0, 0, 0)).toBe("=far");
  });
});

describe("formulas in ODS files", () => {
  const save = (book: EditBook) => {
    const { sheets, formula } = odsSheets(book, new Calculator(book));
    return writeOds(sheets, { types: true, header: false, formula });
  };
  it("are saved with their results and read back", () => {
    const formulas = ["=SUM(A1:B1)", '=IF(A1>5,"big","")', "=SUM(A1:A2*B1:B2)", "=A1/0", "=DATE(2024,3,1)", "=SUM(", "='Two & 2'!A1"];
    const book = bookFromSheets([{ name: "One", rows: [["2", "3"], ["4", "5"]] }, { name: "Two & 2", rows: [["9"]] }]);
    book.sheets[0]!.cells[0]!.push(...formulas);
    const bytes = save(book);
    const xml = strFromU8(unzipSync(bytes)["content.xml"]!);
    expect(xml).toContain('<table:table-cell table:formula="of:=SUM([.A1:.B1])" office:value-type="float" office:value="5">');
    expect(xml).toContain('<table:table-cell table:formula="of:=IF([.A1]&gt;5;&quot;big&quot;;&quot;&quot;)" office:value-type="string"/>');
    expect(xml).toContain('table:formula="of:=SUM([.A1:.A2]*[.B1:.B2])" table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="1"');
    const read = readOds(bytes, { formulas: true }).sheets;
    expect(read[0]!.formulas).toEqual([["", "", ...formulas.slice(0, 5), "", formulas[6]], Array(9).fill("")]);
    expect(read[0]!.rows[0]!.slice(2)).toEqual(["5", "", "26", "#DIV/0!", "45352", "#ERROR!", "9"]);
    expect(readOds(bytes).sheets[0]!.formulas).toBeUndefined();
    // Without formulas the file is as before.
    expect(strFromU8(unzipSync(writeOds(read, { types: true, header: false }))["content.xml"]!)).not.toContain("table:formula");
  });

  it("take the names LibreOffice defines, and keep the values of arrays over several cells", () => {
    const files = unzipSync(writeOds([{ name: "S", rows: [["1", "10"], ["2", "20"]] }], { types: true, header: false }));
    const xml = strFromU8(files["content.xml"]!)
      .replace("</table:table>", '<table:table-row><table:table-cell table:formula="of:=SUM(Units)*VAT" office:value-type="float" office:value="0"/><table:table-cell table:formula="of:=Above+1" office:value-type="float" office:value="0"/><table:table-cell table:formula="of:=[.A1:.A2]*2" table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="2" office:value-type="float" office:value="2"/><table:table-cell table:formula="of:=ORG.LIBREOFFICE.COLOR(1)" office:value-type="float" office:value="8"/></table:table-row></table:table>')
      .replace("</office:spreadsheet>", '<table:named-expressions><table:named-range table:name="Units" table:base-cell-address="$S.$A$1" table:cell-range-address="$S.$A$1:.$A$2"/><table:named-expression table:name="VAT" table:base-cell-address="$S.$A$1" table:expression="0.5"/><table:named-range table:name="Above" table:base-cell-address="$S.$B$2" table:cell-range-address="$S.B1"/></table:named-expressions></office:spreadsheet>');
    const book = bookFromSheets(readOds(zipSync({ ...files, "content.xml": strToU8(xml) }), { formulas: true }).sheets);
    expect(book.sheets[0]!.cells[2]).toEqual(["=SUM(S!$A$1:$A$2)*0.5", "=Above+1", "2", "=ORG.LIBREOFFICE.COLOR(1)"]);
    const calc = new Calculator(book);
    expect([0, 1, 2, 3].map((c) => calc.display(0, 2, c))).toEqual(["1.5", "0", "2", "8"]);
    // LibreOffice's own functions stay in ODS files, and become values in XLSX files.
    expect(odsSheets(book, calc).formula(0, 2, 3)).toEqual({ formula: "of:=ORG.LIBREOFFICE.COLOR(1)" });
    expect(xlsxSheets(book, calc).sheets[0]!.rows[2]![3]).toBe("8");
  });
});
