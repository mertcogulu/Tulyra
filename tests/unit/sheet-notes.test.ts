import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { linkLook, styleKey, tidyNote, tidyStyle } from "@/tools/office/cell-style";
import { readOds, writeOds } from "@/tools/office/ods";
import { bookFromSheets, insertDelete } from "@/tools/office/sheet/model";
import { readXlsx, writeXlsx, type Sheet } from "@/tools/office/xlsx";

const notes = (s: Sheet) => (s.styles ?? []).flatMap((line, r) => (line ?? []).flatMap((st, c) => (st?.note ? [`${r},${c}: ${st.note}`] : [])));
const sheets: Sheet[] = [
  { name: "A", rows: [["x > y", "2"], ["", ""]], styles: [[{ note: "First <b> & \"q\"\nsecond  line", bold: true }, { note: "Linked", link: "https://a.example/" }], [], [], [undefined, undefined, undefined, { note: "Past the data" }]] },
  { name: "B", rows: [["plain"]] },
  { name: "C", rows: [["z"]], styles: [[{ note: "Third sheet" }]] },
];
const EXPECTED = ['0,0: First <b> & "q"\nsecond  line', "0,1: Linked", "3,3: Past the data"];

describe("cell notes", () => {
  it("are tidied, and are not part of a cell's look", () => {
    expect(tidyNote(" a\r\nb\u0007 \n")).toBe("a\nb");
    expect(tidyNote("  ")).toBeUndefined();
    expect(tidyStyle({ note: "" })).toBeUndefined();
    expect(linkLook({ note: "n" })).toBeUndefined();
    expect(linkLook({ note: "n", bold: true })).toEqual({ bold: true });
    expect(styleKey({ note: "a" })).not.toBe(styleKey({ note: "b" }));
  });

  it("are kept in XLSX, with the boxes Excel shows them in, for the sheets that have them", () => {
    const bytes = writeXlsx(sheets, { numbers: true, header: false });
    const back = readXlsx(bytes, { styles: true }).sheets;
    expect(back.map(notes)).toEqual([EXPECTED, [], ["0,0: Third sheet"]]);
    expect(back[0]!.styles?.[0]?.[0]?.bold).toBe(true);
    expect(back[0]!.styles?.[0]?.[1]?.link).toBe("https://a.example/");
    const files = unzipSync(bytes);
    expect(Object.keys(files).filter((n) => /comments|vml/.test(n)).sort()).toEqual(["xl/comments1.xml", "xl/comments3.xml", "xl/drawings/vmlDrawing1.vml", "xl/drawings/vmlDrawing3.vml"]);
    expect(strFromU8(files["xl/drawings/vmlDrawing1.vml"]!)).toContain("<x:Row>3</x:Row><x:Column>3</x:Column>");
    // The link's relationship keeps its id; the drawing goes after the links.
    expect(strFromU8(files["xl/worksheets/sheet1.xml"]!)).toMatch(/<hyperlink ref="B1" r:id="rId1"\/><\/hyperlinks><legacyDrawing r:id="rId2"\/><\/worksheet>$/);
    expect(strFromU8(files["[Content_Types].xml"]!)).toContain('Extension="vml"');
    const plain = unzipSync(writeXlsx([sheets[1]!], { numbers: true, header: false }));
    expect(Object.keys(plain).some((n) => /comments|vml|sheets\/_rels/.test(n))).toBe(false);
  });

  it("read a threaded comment's own text instead of the note beside it", () => {
    const files = unzipSync(writeXlsx([{ name: "A", rows: [["1"]], styles: [[{ note: "[Threaded comment] Your version of Excel…" }]] }], { numbers: true, header: false }));
    const rels = "xl/worksheets/_rels/sheet1.xml.rels";
    files[rels] = strToU8(strFromU8(files[rels]!).replace("</Relationships>", '<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/></Relationships>'));
    files["xl/threadedComments/threadedComment1.xml"] = strToU8('<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="A1" id="{1}"><text>Is this right?</text></threadedComment><threadedComment ref="A1" id="{2}" parentId="{1}"><text>Yes</text></threadedComment></ThreadedComments>');
    expect(notes(readXlsx(zipSync(files), { styles: true }).sheets[0]!)).toEqual(["0,0: Is this right?\nYes"]);
  });

  it("are kept in ODS, apart from the cells' text", () => {
    for (const types of [true, false]) {
      const back = readOds(writeOds(sheets, { types, header: false }), { styles: true }).sheets;
      expect(back.map(notes)).toEqual([EXPECTED, [], ["0,0: Third sheet"]]);
      expect(back[0]!.rows[0]).toEqual(["x > y", "2"]);
    }
  });

  it("move with their cells", () => {
    const book = bookFromSheets([{ name: "A", rows: [["a"], ["b"]], styles: [[], [{ note: "On b" }]] }]);
    const moved = insertDelete(book, 0, "row", 1, 1);
    expect(moved.sheets[0]!.styles?.[2]?.[0]?.note).toBe("On b");
  });
});
