import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { docxToText, readDocx, type Block } from "../../tools/office/docx";
import { readOdt } from "../../tools/office/odt";
import { readRtf } from "../../tools/office/rtf";

const lines = (blocks: Block[]) => blocks.map((b) => (b.type === "p" ? b.runs.map((r) => (r.note ? "[note]" : r.image ? "[img]" : r.text)).join("") : b.rows.map((r) => r.cells.length).join("+")));

describe("hidden and tracked text in DOCX files", () => {
  const read = (body: string) =>
    readDocx(
      zipSync({
        "_rels/.rels": strToU8('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
        "word/styles.xml": strToU8(
          '<w:styles xmlns:w="urn:w"><w:style w:type="character" w:styleId="H"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="character" w:styleId="H2"><w:basedOn w:val="H"/></w:style><w:style w:type="character" w:styleId="Shown"><w:basedOn w:val="H"/><w:rPr><w:vanish w:val="0"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="HP"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>',
        ),
        "word/document.xml": strToU8(`<w:document xmlns:w="urn:w"><w:body>${body}</w:body></w:document>`),
      }),
    );
  const r = (text: string, pr = "") => `<w:r><w:rPr>${pr}</w:rPr><w:t>${text}</w:t></w:r>`;
  const p = (inner: string, pr = "") => `<w:p><w:pPr>${pr}</w:pPr>${inner}</w:p>`;
  it("leaves out runs hidden by themselves or their style", () => {
    const styled = (id: string) => `<w:rStyle w:val="${id}"/>`;
    expect(lines(read(p(r("a") + r("X", "<w:vanish/>") + r("b", '<w:vanish w:val="false"/>') + r("X", styled("H")) + r("X", styled("H2")) + r("c", styled("Shown")))).blocks)).toEqual(["abc"]);
    expect(lines(read(p(r("X") + r("shown", '<w:vanish w:val="0"/>'), '<w:pStyle w:val="HP"/>') + p(r("X"), '<w:pStyle w:val="HP"/>') + p(r("end"))).blocks)).toEqual(["shown", "end"]);
  });
  it("leaves no empty line for hidden or deleted paragraphs, but keeps empty ones", () => {
    expect(lines(read(p(r("1")) + p(r("X", "<w:vanish/>"), "<w:rPr><w:vanish/></w:rPr>") + p(`<w:del><w:r><w:delText>X</w:delText></w:r></w:del>`, "<w:rPr><w:del/></w:rPr>") + p("") + p(r("2"))).blocks)).toEqual(["1", "", "2"]);
  });
  it("puts moved text in its new place and drops deleted rows", () => {
    expect(docxToText(read(p(`<w:moveFrom>${r("moved")}</w:moveFrom>${r("a ")}<w:moveTo>${r("moved")}</w:moveTo>`))).trim()).toBe("a moved");
    const row = (pr: string) => `<w:tr><w:trPr>${pr}</w:trPr><w:tc>${p(r("x"))}</w:tc></w:tr>`;
    expect(lines(read(`<w:tbl>${row("")}${row("<w:del/>")}${row("<w:ins/>")}</w:tbl>`).blocks)).toEqual(["1+1"]);
  });
});

describe("hidden and tracked text in RTF files", () => {
  const read = (body: string) => lines(readRtf(strToU8(`{\\rtf1\\ansi ${body}}`)).blocks);
  it("is left out until it is switched off", () => {
    expect(read("a{\\v X}b\\v X\\v0 c\\v X\\plain d{\\deleted X}{\\revised e}\\par{\\v X\\par}f\\par")).toEqual(["abcde", "f"]);
  });
  it("takes its notes, pictures and boxes along", () => {
    const pict = "{\\pict\\pngblip 89504e470d0a1a0a0000}";
    const box = "{\\shp{\\*\\shpinst{\\shptxt box\\par}}}";
    const note = "{\\footnote text}";
    expect(read(`a${pict}${note}${box}\\par`)).toEqual(["a[img][note]", "box"]);
    expect(read(`a{\\v ${pict}${note}${box}}\\par`)).toEqual(["a"]);
    const doc = readRtf(strToU8("{\\rtf1 a{\\footnote seen{\\v X}}{\\header head{\\v X}\\par}\\par}"));
    expect(JSON.stringify(doc)).not.toContain("X");
    expect(JSON.stringify(doc)).toContain("head");
  });
});

describe("hidden text in ODT files", () => {
  it("is left out: spans, paragraphs, sections and fields", () => {
    const ns = ["office", "text", "style"].map((x) => `xmlns:${x}="urn:${x}"`).join(" ");
    const style = (name: string, family: string, display: string, parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent && ` style:parent-style-name="${parent}"`}><style:text-properties${display && ` text:display="${display}"`}/></style:style>`;
    const span = (name: string, text: string) => `<text:span text:style-name="${name}">${text}</text:span>`;
    const body =
      `<text:p>a${span("H", "X")}${span("H2", "X")}${span("S", "b")}<text:hidden-text text:is-hidden="true">X</text:hidden-text><text:hidden-text text:is-hidden="false">c</text:hidden-text></text:p>` +
      '<text:p text:style-name="P">X</text:p><text:p>X<text:hidden-paragraph text:is-hidden="true"/></text:p><text:section text:display="none"><text:p>X</text:p></text:section>' +
      '<text:section text:display="condition" text:is-hidden="true"><text:p>X</text:p></text:section><text:section><text:p>end</text:p></text:section>';
    const styles = style("H", "text", "none") + style("H2", "text", "", "H") + style("S", "text", "true", "H") + style("P", "paragraph", "none");
    const file = zipSync({ mimetype: strToU8("application/vnd.oasis.opendocument.text"), "content.xml": strToU8(`<office:document-content ${ns}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`) });
    expect(lines(readOdt(file).blocks)).toEqual(["abc", "end"]);
  });
});
