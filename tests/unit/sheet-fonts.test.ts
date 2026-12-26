import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { styleKey, tidyStyle } from "@/tools/office/cell-style";
import { readOds, writeOds } from "@/tools/office/ods";
import { readXlsx, writeXlsx, type Sheet } from "@/tools/office/xlsx";

const decode = (b: Uint8Array | undefined) => new TextDecoder().decode(b);

describe("text sizes and fonts in cells", () => {
  it("are kept in styles, in range", () => {
    expect(tidyStyle({ size: 14.3, font: "'Times New Roman', serif" })).toEqual({ size: 14.5, font: "Times New Roman" });
    expect(tidyStyle({ size: 500, font: "sans-serif" })).toBeUndefined();
    expect(tidyStyle({ size: 0 })).toBeUndefined();
    expect(styleKey({ size: 12 })).not.toBe(styleKey({ size: 14 }));
    expect(styleKey({ font: "Arial" })).not.toBe(styleKey(undefined));
  });

  const sheet: Sheet = {
    name: "S",
    rows: [["Title", "Plain", "Mono"]],
    styles: [[{ size: 18, bold: true }, undefined, { font: "Courier New", size: 9 }]],
  };

  it("are kept in XLSX", () => {
    const bytes = writeXlsx([sheet], { numbers: true, header: false });
    const styles = decode(unzipSync(bytes)["xl/styles.xml"]);
    expect(styles).toContain('<font><b/><sz val="18"/><name val="Calibri"/><family val="2"/></font>');
    expect(styles).toContain('<font><sz val="9"/><name val="Courier New"/></font>');
    expect(readXlsx(bytes, { styles: true }).sheets[0]!.styles).toEqual(sheet.styles);
  });

  it("count in XLSX only where they differ from the workbook's own font", () => {
    // A workbook in Arial 10: cells in it have no size or font, cells in Calibri 11 have both.
    const bytes = unzipSync(writeXlsx([{ name: "S", rows: [["a", "b"]], styles: [[{ italic: true }, { font: "Calibri", size: 11, italic: true }]] }], { numbers: true, header: false }));
    const styles = decode(bytes["xl/styles.xml"]).replace('<fonts count="4"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>', '<fonts count="4"><font><sz val="10"/><name val="Arial"/></font>').replace('<font><i/><sz val="11"/><name val="Calibri"/><family val="2"/></font>', '<font><i/><sz val="10"/><name val="Arial"/></font>');
    expect(styles).toContain('<font><sz val="10"/><name val="Arial"/></font>');
    const edited = zipSync({ ...bytes, "xl/styles.xml": strToU8(styles) });
    expect(readXlsx(edited, { styles: true }).sheets[0]!.styles).toEqual([[{ italic: true }, { italic: true, font: "Calibri", size: 11 }]]);
  });

  it("are kept in ODS, with the fonts declared", () => {
    const bytes = writeOds([sheet], { types: true, header: false });
    const content = decode(unzipSync(bytes)["content.xml"]);
    expect(content).toContain('<office:font-face-decls><style:font-face style:name="Courier New" svg:font-family="&apos;Courier New&apos;"/></office:font-face-decls>'.replace(/&apos;/g, "'"));
    expect(content).toContain('fo:font-size="18pt"');
    expect(content).toContain('style:font-name="Courier New"');
    expect(readOds(bytes, { styles: true }).sheets[0]!.styles).toEqual(sheet.styles);
  });

  it("count in ODS only where they differ from the default style's", () => {
    // LibreOffice's way: faces declared by name, the default in styles.xml, cells naming faces.
    const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
    const faces = `<office:font-face-decls><style:font-face style:name="Liberation Sans" svg:font-family="'Liberation Sans'"/><style:font-face style:name="DejaVu Serif1" svg:font-family="'DejaVu Serif'"/></office:font-face-decls>`;
    const styles = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${NS}>${faces}<office:styles><style:default-style style:family="table-cell"><style:text-properties style:font-name="Liberation Sans" fo:font-size="10pt"/></style:default-style><style:style style:name="Default" style:family="table-cell"/></office:styles></office:document-styles>`;
    const cell = (style: string, v: string) => `<table:table-cell table:style-name="${style}" office:value-type="string"><text:p>${v}</text:p></table:table-cell>`;
    const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${NS}>${faces}<office:automatic-styles><style:style style:name="ce1" style:family="table-cell" style:parent-style-name="Default"><style:text-properties style:font-name="Liberation Sans" fo:font-size="10pt" fo:font-weight="bold"/></style:style><style:style style:name="ce2" style:family="table-cell" style:parent-style-name="Default"><style:text-properties style:font-name="DejaVu Serif1" fo:font-size="0.5cm"/></style:style></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="S"><table:table-row>${cell("ce1", "a")}${cell("ce2", "b")}</table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`;
    const ods = zipSync({ mimetype: [strToU8("application/vnd.oasis.opendocument.spreadsheet"), { level: 0 }], "content.xml": strToU8(content), "styles.xml": strToU8(styles) });
    expect(readOds(ods, { styles: true }).sheets[0]!.styles).toEqual([[{ bold: true }, { font: "DejaVu Serif", size: 14 }]]);
  });
});
