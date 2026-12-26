import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { tidyStyle } from "@/tools/office/cell-style";
import { readOds, writeOds } from "@/tools/office/ods";
import { wrappedLines } from "@/tools/office/row-height";
import { readXlsx, writeXlsx, type Sheet } from "@/tools/office/xlsx";

const decode = (b: Uint8Array | undefined) => new TextDecoder().decode(b);
// Every character 10 pixels wide.
const measure = (s: string) => s.length * 10;

describe("wrapped text", () => {
  it("counts the lines text takes within a width", () => {
    expect(wrappedLines("", 100, measure)).toBe(1);
    expect(wrappedLines("short", 100, measure)).toBe(1);
    // "aaaa bbbb " fits in 100 pixels with its trailing space dropped; "cccc" goes on.
    expect(wrappedLines("aaaa bbbb cccc", 100, measure)).toBe(2);
    expect(wrappedLines("aaaa bbbb cccc dddd eeee", 90, measure)).toBe(3);
    // Line breaks stay, and a word wider than the cell breaks across lines.
    expect(wrappedLines("one\ntwo\n\nfour", 100, measure)).toBe(4);
    expect(wrappedLines("abcdefghijklmnopqrstuvwxyz", 100, measure)).toBe(3);
    expect(wrappedLines("go abcdefghijklmnopqrstuvwxyz", 100, measure)).toBe(4);
  });

  it("keeps wrapping and vertical alignment in styles", () => {
    expect(tidyStyle({ wrap: true, valign: "middle" })).toEqual({ wrap: true, valign: "middle" });
    expect(tidyStyle({ valign: "bottom" as "top" })).toBeUndefined();
  });

  const sheet: Sheet = {
    name: "S",
    rows: [["A long note that wraps", "Top"], ["Middle", "Plain"]],
    styles: [[{ wrap: true }, { valign: "top", align: "center" }], [{ valign: "middle", wrap: true }]],
  };

  it("are kept in XLSX", () => {
    const bytes = writeXlsx([sheet], { numbers: true, header: false });
    const styles = decode(unzipSync(bytes)["xl/styles.xml"]);
    expect(styles).toContain('<alignment wrapText="1"/>');
    expect(styles).toContain('<alignment horizontal="center" vertical="top"/>');
    expect(styles).toContain('<alignment vertical="center" wrapText="1"/>');
    expect(readXlsx(bytes, { styles: true }).sheets[0]!.styles).toEqual(sheet.styles);
  });

  it("are kept in ODS", () => {
    const bytes = writeOds([sheet], { types: true, header: false });
    const content = decode(unzipSync(bytes)["content.xml"]);
    expect(content).toContain('fo:wrap-option="wrap"');
    expect(content).toContain('style:vertical-align="middle"');
    expect(readOds(bytes, { styles: true }).sheets[0]!.styles).toEqual(sheet.styles);
  });
});
