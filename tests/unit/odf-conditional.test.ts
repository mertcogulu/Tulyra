import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { CondRule } from "../../tools/office/conditional";
import { readOds, writeOds } from "../../tools/office/ods";
import { convertSheets } from "../../tools/office/sheet/convert";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const ALL = { formulas: true, styles: true, conditional: true };
const box = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
const look = { fill: "FFC7CE", color: "9C0006" };
const base = { ranges: [box(0, 0, 3, 0), box(5, 2, 5, 2)], attrs: {}, formulas: [] };
const roundTrip = (rules: CondRule[], name = "S") => readOds(writeOds([{ name, rows: [["1"]], conditional: rules }], { types: true, header: false }), ALL).sheets[0]!.conditional;
/** An ODS file with this block as LibreOffice writes it, and its styles. */
function libre(xml: string) {
  const files = unzipSync(writeOds([{ name: "S", rows: [["1"], ["2"]] }], { types: true, header: false }));
  files["content.xml"] = strToU8(strFromU8(files["content.xml"]!).replace("</table:table>", `<calcext:conditional-formats>${xml}</calcext:conditional-formats></table:table>`));
  files["styles.xml"] = strToU8(
    strFromU8(files["styles.xml"]!).replace(
      "</office:styles>",
      `<style:style style:name="Status" style:family="table-cell" style:parent-style-name="Default"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="My_20_look" style:display-name="My look" style:family="table-cell" style:parent-style-name="Status"><style:table-cell-properties fo:background-color="#ccffcc"/><style:text-properties fo:color="#000000"/></style:style></office:styles>`,
    ),
  );
  return readOds(zipSync(files), ALL).sheets[0]!.conditional;
}
const cond = (value: string, at = "S.A1") => `<calcext:condition calcext:apply-style-name="My look" calcext:value="${value}" calcext:base-cell-address="${at}"/>`;
const block = (body: string, range = "S.A1:S.A9") => `<calcext:conditional-format calcext:target-range-address="${range}">${body}</calcext:conditional-format>`;

describe("conditional formatting in ODS files", () => {
  it.each<[string, Partial<CondRule>]>([
    ["comparisons", { type: "cellIs", attrs: { operator: "lessThanOrEqual" }, formulas: ["=$B$1*2"] }],
    ["not equal text", { type: "cellIs", attrs: { operator: "notEqual" }, formulas: ['="a, ""b"""'] }],
    ["between", { type: "cellIs", attrs: { operator: "notBetween" }, formulas: ["=MIN(1,2)", '="x,y"'] }],
    ["formulas", { type: "expression", formulas: ["=AND(A1>2,Other!$A$1=TRUE)"] }],
    ["text", { type: "containsText", attrs: { operator: "containsText", text: 'a "b", c' }, formulas: ['=NOT(ISERROR(SEARCH("a ""b"", c",A1)))'] }],
    ["duplicates", { type: "duplicateValues" }],
    ["lowest percent", { type: "top10", attrs: { rank: "20", percent: "1", bottom: "1" } }],
    ["averages", { type: "aboveAverage", attrs: { aboveAverage: "0", equalAverage: "1" } }],
  ])("keeps %s", (_, part) => {
    const rule = { ...base, ...part, look } as CondRule;
    expect(roundTrip([rule], "It's (a) sheet")).toEqual([rule]);
  });

  it("keeps scales, bars, icons and formats", () => {
    const rules: CondRule[] = [
      { ...base, type: "colorScale", steps: [{ type: "min" }, { type: "percentile", val: "50" }, { type: "formula", val: "=$A$1*2" }], colors: ["FF0000", "FFFF00", "00FF00"] },
      { ...base, type: "dataBar", steps: [{ type: "num", val: "0" }, { type: "max" }], colors: ["638EC6"], hideValue: true },
      { ...base, type: "iconSet", attrs: { iconSet: "3Arrows" }, steps: [{ type: "percent", val: "0" }, { type: "percent", val: "33" }, { type: "percent", val: "67" }], colors: [] },
      { ...base, type: "duplicateValues", look: { numFmt: "0.00", italic: true, borderTop: "thin 00FF00" } },
    ];
    expect(roundTrip(rules)).toEqual(rules);
    // Neither has words in this format.
    expect(roundTrip([{ ...rules[2]!, attrs: { iconSet: "3Arrows", reverse: "1" } }, { ...base, type: "aboveAverage", attrs: { stdDev: "1" } }])).toBeUndefined();
  });

  it("keeps which rules stop the next ones", () => {
    const [a, b, c]: CondRule[] = ["1", "2", "3"].map((n) => ({ ...base, type: "cellIs", attrs: { operator: "equal" }, formulas: [`=${n}`], look }));
    expect(roundTrip([{ ...a!, stop: true }, b!, c!])).toEqual([{ ...a!, stop: true }, b, c]);
  });

  it("reads files as LibreOffice writes them", () => {
    expect(libre(block(cond("formula-is([.A3]&gt;[.$B$1])", "S.A3") + cond("begins-with(&quot;x&quot;)")) + block(cond("unique"), "'S'.B1 'S'.C1:'S'.D2"))).toEqual([
      { ranges: [box(0, 0, 8, 0)], type: "expression", attrs: {}, formulas: ["=A1>$B$1"], look: { bold: true, fill: "CCFFCC", color: "000000" }, stop: true },
      { ranges: [box(0, 0, 8, 0)], type: "beginsWith", attrs: { operator: "beginsWith", text: "x" }, formulas: ['=LEFT(A1,LEN("x"))="x"'], look: { bold: true, fill: "CCFFCC", color: "000000" } },
      { ranges: [box(0, 1, 0, 1), box(0, 2, 1, 3)], type: "uniqueValues", attrs: {}, formulas: [], look: { bold: true, fill: "CCFFCC", color: "000000" } },
    ]);
  });

  it("reads damaged files in limited time", () => {
    const start = performance.now();
    expect(libre(block(cond("between(1)") + cond("=") + cond("nonsense(1)") + cond("top-elements(x)") + "<calcext:color-scale/>") + block(cond("duplicate"), "S.A0"))).toBeUndefined();
    libre(block(cond(`between(${"[".repeat(15_000)}`) + cond(`formula-is(${"&quot;'".repeat(7000)}`) + cond("duplicate").repeat(5000), "'".repeat(150_003) + " S.A1"));
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it("is carried over by the converters", () => {
    const rule: CondRule = { ...base, type: "expression", formulas: ["='A/B'!A1>CEILING.MATH(1.5)"], look };
    const x = readXlsx(writeXlsx([{ name: "A/B", rows: [["1"]] }], { numbers: true, header: false }), ALL).sheets;
    const sheets = [{ ...x[0]!, name: "A/B", conditional: [rule] }];
    const keep = { formulas: true, formatting: true, header: false, freeze: false };
    const made = convertSheets(sheets, "xlsx", keep);
    const back = readXlsx(writeXlsx(made.sheets, { numbers: true, header: false, cell: made.cell }), ALL).sheets[0]!;
    expect(back.conditional![0]!.formulas[0]).toMatch(/^=A_B!A1>/);
    expect(convertSheets(sheets, "ods", keep).sheets[0]!.conditional).toHaveLength(1);
    expect(convertSheets(sheets, "xls", keep).sheets[0]!.conditional).toBeUndefined();
    expect(convertSheets(sheets, "ods", { ...keep, formatting: false }).sheets[0]!.conditional).toBeUndefined();
  });
});
