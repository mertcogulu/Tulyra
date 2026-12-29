import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readOds, writeOds } from "../../tools/office/ods";
import type { SheetPage } from "../../tools/office/sheet-page";
import { MAX_CODE, runningCode, runningParts, sheetRunningCss, skipFirst, withPart, withRunning, type SheetRunning } from "../../tools/office/sheet-running";
import { readXls, writeXls } from "../../tools/office/xls";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";

const text = (code: string) => runningParts(code).text;
const values = { date: "5 Mar", time: "10:30", file: "a.xlsx", sheet: "S {page}" };

describe("page headers and footers of sheets", () => {
  it("are read from their codes", () => {
    expect(text("&LTom && Co&C&\"Arial,Bold\"&14Big&R&P of &N")).toEqual({ left: "Tom & Co", center: "Big", right: "{page} of {pages}" });
    expect(text("Middle&l&d &t&R&F/&a&G")).toEqual({ left: "{date} {time}", center: "Middle", right: "{file}/{sheet}" });
    expect(text("&C&KFF0000Red&K01+049 &BB&B &P+1&")).toEqual({ left: "", center: "Red B {page}", right: "" });
    expect(text("")).toEqual({ left: "", center: "", right: "" });
  });

  it("change one part and leave the others as they are", () => {
    const code = '&L&"Arial,Bold"Name&RPage &P';
    expect(withPart(code, "center", "A&B {sheet} {other}")).toBe('&L&"Arial,Bold"Name&CA&&B &A {other}&RPage &P');
    expect(withPart(code, "left", "")).toBe("&RPage &P");
    expect(withPart("Only", "right", "{page}/{pages}")).toBe("&COnly&R&P/&N");
    const long = withPart(code, "center", "&".repeat(300));
    expect([long.length <= MAX_CODE, long.length > MAX_CODE - 3, text(long).right]).toEqual([true, true, "Page {page}"]);
    for (const s of ["12 {page}5", "a&&b", "{date}{time}{file}"]) expect(text(runningCode({ left: s, right: s }))).toEqual({ left: s, center: "", right: s });
    const r: SheetRunning = { attrs: { differentFirst: "1" }, parts: [["oddHeader", "&Cx"], ["firstHeader", "&Cy"]] };
    expect(withRunning(undefined, "oddFooter", "&C&P")).toEqual({ attrs: {}, parts: [["oddFooter", "&C&P"]] });
    expect(withRunning({ attrs: {}, parts: [["oddHeader", "x"]] }, "oddHeader", "")).toBeUndefined();
    expect([skipFirst(r, false), skipFirst(r, true)]).toEqual([{ attrs: {}, parts: [["oddHeader", "&Cx"]] }, { attrs: { differentFirst: "1" }, parts: [["oddHeader", "&Cx"]] }]);
  });

  it("are printed in the page's margins, with first and even pages of their own", () => {
    const css = (attrs: Record<string, string>, ...parts: [string, string][]) => sheetRunningCss({ attrs, parts }, values, "9pt x");
    expect(css({}, ["oddHeader", "&L&D</style>&R&F &A"], ["firstHeader", "no"])).toEqual({
      boxes: '@top-left{content:"5 Mar\\3c /style>";font:9pt x;color:#444}@top-right{content:"a.xlsx S " counter(page);font:9pt x;color:#444}',
      rules: "",
    });
    const { boxes, rules } = css({ differentFirst: "1", differentOddEven: "true" }, ["oddFooter", "&C&P"], ["evenFooter", "&L&N"]);
    expect(boxes).toBe("@bottom-center{content:counter(page);font:9pt x;color:#444}");
    expect(rules).toMatch(/^@page:left\{@top-left\{content:none\}.*@bottom-left\{content:counter\(pages\);[^}]*\}\}@page:first\{(@(top|bottom)-(left|center|right)\{content:none\}){6}\}$/);
    expect(sheetRunningCss(undefined, values, "x")).toEqual({ boxes: "", rules: "" });
  });

  it("are the same after saving and reading", () => {
    const margins = { left: 0.5, right: 0.5, top: 1, bottom: 0.75, header: 0.3, footer: 0.25 };
    const running: SheetRunning = { attrs: { differentOddEven: "1", differentFirst: "1" }, parts: [["oddHeader", "&LA && <b>  c&R&P/&N"], ["oddFooter", "&C&D &T&R&F"], ["evenHeader", "&C&A"]] };
    const page: SheetPage = { paper: "a4", landscape: false, margins, running };
    const sheets = [{ name: "S", rows: [["1"]], page }, { name: "T", rows: [["1"]], page: { ...page, running: { attrs: {}, parts: [["oddFooter", "&C&P"]] as [string, string][] } } }, { name: "U", rows: [["1"]] }];
    const pages = sheets.map((s) => s.page);
    expect(readXlsx(writeXlsx(sheets, { numbers: true, header: false }), { page: true }).sheets.map((s) => s.page)).toEqual(pages);
    const ods = writeOds(sheets, { types: true, header: false });
    expect(readOds(ods, { page: true }).sheets.map((s) => s.page)).toEqual(pages);
    expect(strFromU8(unzipSync(ods)["styles.xml"]!)).toContain('fo:margin-top="0.762cm"');
    expect(readXls(writeXls(sheets.slice(1), { types: true, header: false, styles: true }), { page: true }).sheets[0]!.page!.running).toEqual(pages[1]!.running);
    // Without margins of its own, a sheet gets Excel's.
    const only = readOds(writeOds([{ name: "S", rows: [["1"]], page: { running: { attrs: {}, parts: [["oddHeader", "x"]] } } }], { types: true, header: false }), { page: true }).sheets[0]!.page!;
    expect([only.margins, only.running]).toEqual([{ left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 }, { attrs: {}, parts: [["oddHeader", "&Cx"]] }]);
  });

  it("are read from ODS files of other programs", () => {
    const files = unzipSync(writeOds([{ name: "S", rows: [["1"]], page: { paper: "a4", running: { attrs: {}, parts: [["oddHeader", "x"]] } } }], { types: true, header: false }));
    const read = (header: string) => readOds(zipSync({ ...files, "styles.xml": strToU8(strFromU8(files["styles.xml"]!).replace(/<style:header>.*<\/style:header>/, header)) }), { page: true }).sheets[0]!.page?.running;
    expect(read('<style:header><text:p><text:span>Page </text:span><text:page-number>1</text:page-number><text:s text:c="2"/>&amp;<text:tab/>x</text:p><text:p>two</text:p></style:header><style:header-left style:display="false"><text:p>no</text:p></style:header-left>')).toEqual({ attrs: {}, parts: [["oddHeader", "&CPage &P  && x\ntwo"]] });
    expect(read('<style:header style:display="false"><text:p>x</text:p></style:header>')).toBeUndefined();
    expect(read("<style:header/>")).toBeUndefined();
  });
});
