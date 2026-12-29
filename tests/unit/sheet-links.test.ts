import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { LINK_COLOR, linkFromInput, linkLook, tidyLink, tidyStyle, withLink } from "@/tools/office/cell-style";
import { readOds, writeOds } from "@/tools/office/ods";
import { bookFromSheets, insertDelete } from "@/tools/office/sheet/model";
import { readXlsx, writeXlsx, type Sheet } from "@/tools/office/xlsx";

const decode = (b: Uint8Array | undefined) => new TextDecoder().decode(b);
const links = (s: Sheet) => Array.from(s.styles ?? [], (line) => Array.from(line ?? [], (st) => st?.link ?? ""));

describe("cell links", () => {
  it("keep only web, mail and workbook links", () => {
    expect(tidyLink("https://Example.com")).toBe("https://example.com/");
    expect(tidyLink(" http://a.b/c d ")).toBe("http://a.b/c%20d");
    expect(tidyLink("MAILTO:ada@example.com")).toBe("mailto:ada@example.com");
    expect(tidyLink("#Sheet2!A1")).toBe("#Sheet2!A1");
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "ftp://x.y", "#", "mailto:", "https://", "a\u0007b", "x".repeat(3000), undefined])
      expect(tidyLink(bad)).toBeUndefined();
    expect(tidyStyle({ link: "javascript:alert(1)" })).toBeUndefined();
    expect(tidyStyle({ bold: true, link: "https://a.b" })).toEqual({ bold: true, link: "https://a.b/" });
  });

  it("are typed with or without https://, as mail addresses or as places", () => {
    expect(linkFromInput("example.com/path?q=1")).toBe("https://example.com/path?q=1");
    expect(linkFromInput("ada@example.com")).toBe("mailto:ada@example.com");
    expect(linkFromInput("#'My sheet'!B2")).toBe("#'My sheet'!B2");
    expect(linkFromInput("https://tulyra.example/x")).toBe("https://tulyra.example/x");
    for (const bad of ["", "hello", "two words.com", "javascript:alert(1)"]) expect(linkFromInput(bad)).toBeUndefined();
  });

  it("are drawn blue and underlined in files, and that look is taken off when read", () => {
    expect(linkLook({ link: "https://a.b/" })).toEqual({ color: LINK_COLOR, underline: true });
    expect(linkLook({ link: "https://a.b/", color: "C00000", bold: true })).toEqual({ color: "C00000", bold: true });
    expect(linkLook({ link: "javascript:alert(1)", bold: true })).toEqual({ bold: true });
    expect(withLink({ color: LINK_COLOR, underline: true, bold: true }, "https://a.b/")).toEqual({ bold: true, link: "https://a.b/" });
    expect(withLink({ color: "C00000", underline: true }, "#S!A1")).toEqual({ color: "C00000", underline: true, link: "#S!A1" });
  });

  const sheets: Sheet[] = [
    {
      name: "Links",
      rows: [["Tulyra", "Mail", "Place"], ["plain", "", "42"]],
      styles: [[{ link: "https://tulyra.example/a?b=1&c=2" }, { link: "mailto:ada@example.com", bold: true }, { link: "#Other!B2" }], [undefined, undefined, { link: "https://x.example/", color: "C00000" }]],
    },
    { name: "Other", rows: [["x"]] },
  ];

  it("are kept in XLSX, with one format for the same look", () => {
    const bytes = writeXlsx(sheets, { numbers: true, header: false });
    const files = unzipSync(bytes);
    const xml = decode(files["xl/worksheets/sheet1.xml"]);
    expect(xml).toContain('<hyperlinks><hyperlink ref="A1" r:id="rId1"/><hyperlink ref="B1" r:id="rId2"/><hyperlink ref="C1" location="Other!B2" display="Other!B2"/><hyperlink ref="C2" r:id="rId3"/></hyperlinks>');
    const rels = decode(files["xl/worksheets/_rels/sheet1.xml.rels"]);
    expect(rels).toContain('Target="https://tulyra.example/a?b=1&amp;c=2" TargetMode="External"');
    expect(files["xl/worksheets/_rels/sheet2.xml.rels"]).toBeUndefined();
    // The linked look is written as a font: blue and underlined.
    expect(decode(files["xl/styles.xml"])).toContain('<color rgb="FF0563C1"/>');
    const back = readXlsx(bytes, { styles: true }).sheets;
    expect(links(back[0]!)).toEqual([["https://tulyra.example/a?b=1&c=2", "mailto:ada@example.com", "#Other!B2"], ["", "", "https://x.example/"]]);
    expect(back[0]!.styles?.[0]?.[0]).toEqual({ link: "https://tulyra.example/a?b=1&c=2" });
    expect(back[0]!.styles?.[0]?.[1]).toEqual({ bold: true, link: "mailto:ada@example.com" });
    expect(back[0]!.styles?.[1]?.[2]).toEqual({ color: "C00000", link: "https://x.example/" });
    expect(back[1]!.styles).toBeUndefined();
    // Without styles, links aren't read.
    expect(readXlsx(bytes).sheets[0]!.styles).toBeUndefined();
  });

  it("are read from XLSX ranges, and unsafe ones are dropped", () => {
    const files = unzipSync(writeXlsx([{ name: "S", rows: [["a", "b"], ["c", "d"]] }], { numbers: true, header: false }));
    const xml = decode(files["xl/worksheets/sheet1.xml"]).replace("</worksheet>", '<hyperlinks><hyperlink ref="A1:B1" r:id="rId7"/><hyperlink ref="A2" r:id="rId8"/><hyperlink ref="B2" location="S!A1"/></hyperlinks></worksheet>');
    const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="x/hyperlink" Target="https://a.example/" TargetMode="External"/><Relationship Id="rId8" Type="x/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>';
    const book = readXlsx(zipSync({ ...files, "xl/worksheets/sheet1.xml": strToU8(xml), "xl/worksheets/_rels/sheet1.xml.rels": strToU8(rels) }), { styles: true });
    expect(links(book.sheets[0]!)).toEqual([["https://a.example/", "https://a.example/"], ["", "#S!A1"]]);
  });

  it("are kept in ODS, with places written as ODF writes them", () => {
    const bytes = writeOds(sheets, { types: true, header: false });
    const content = decode(unzipSync(bytes)["content.xml"]);
    expect(content).toContain('<text:a xlink:href="https://tulyra.example/a?b=1&amp;c=2" xlink:type="simple">Tulyra</text:a>');
    expect(content).toContain('xlink:href="#Other.B2"');
    expect(content).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"');
    const back = readOds(bytes, { styles: true }).sheets;
    expect(links(back[0]!)).toEqual([["https://tulyra.example/a?b=1&c=2", "mailto:ada@example.com", "#Other!B2"], ["", "", "https://x.example/"]]);
    expect(back[0]!.rows[0]).toEqual(["Tulyra", "Mail", "Place"]);
    expect(back[0]!.styles?.[0]?.[1]).toEqual({ bold: true, link: "mailto:ada@example.com" });
  });

  it("move with their cells", () => {
    const book = bookFromSheets(sheets);
    const moved = insertDelete(book, 0, "row", 0, 1);
    expect(moved.sheets[0]!.styles?.[1]?.[0]?.link).toBe("https://tulyra.example/a?b=1&c=2");
    expect(insertDelete(book, 0, "col", 0, -1).sheets[0]!.styles?.[0]?.[0]?.link).toBe("mailto:ada@example.com");
  });
});
