import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { chartOfText } from "../../tools/office/chart-own";
import { blocksToEditorHtml, cleanHtml, editorHtmlToModel } from "../../tools/office/doc-editor";
import { docxToHtml, readDocx, type Block, type Run } from "../../tools/office/docx";
import { writeDocx } from "../../tools/office/docx-writer";
import { readOdt, writeOdt } from "../../tools/office/odt";
import { CHART_TYPES, type SheetChart } from "../../tools/office/sheet-charts";

const o = { font: "Calibri", size: 11, title: "T" };
const cats = '={"2024","Şubat & co","a, ""b"""}';
const series = [
  { values: "={5,-7.5,6}", name: "Tea", cats, color: "0072B2" },
  { values: '={8,"",9}', name: "<Coffee>", cats, color: "E69F00" },
];
const chartOf = (type: SheetChart["type"]): SheetChart => {
  if (type === "pie" || type === "doughnut") return { type, legend: "r", series: [{ values: "={1,2,3}", name: "Tea", cats, points: ["0072B2", "E69F00", "009E73"] }] };
  if (type === "scatter") return { type, joined: true, series: series.map((s) => ({ ...s, cats: "={1,2,3}" })) };
  return { type, series, title: "A & B", yTitle: "Cups", min: -10, max: 20 };
};
const image = (chart: SheetChart): Run => ({ text: "", image: { path: "", alt: 'The "best"', width: 400, height: 240, chart } });
const para = (...runs: Run[]): Block[] => [{ type: "p", heading: 0, runs }];
const images = (blocks: Block[]) => blocks.flatMap((b) => (b.type === "p" ? b.runs : [])).flatMap((r) => (r.image ? [r.image] : []));
const rounded = (i: Run["image"]) => ({ ...i, width: Math.round(i!.width!), height: Math.round(i!.height!) });

describe("charts in documents", () => {
  it.each(CHART_TYPES)("are the same after saving, reading and editing: %s", (type) => {
    const run = image(chartOf(type));
    const blocks = para({ text: "Before " }, run, { text: " after" });
    expect(images(readDocx(writeDocx(blocks, new Map(), o)).blocks)).toEqual([run.image]);
    expect(images(readOdt(writeOdt(blocks, new Map(), o)).blocks).map(rounded)).toEqual([run.image]);
    expect(images(editorHtmlToModel(blocksToEditorHtml(blocks, () => null)).blocks)).toEqual([run.image]);
  });

  it("have parts and types of their own in the file", () => {
    const parts = unzipSync(writeDocx(para(image(chartOf("column")), image(chartOf("pie"))), new Map(), o));
    expect(Object.keys(parts).filter((k) => /chart|embed/.test(k)).sort()).toEqual([
      "word/charts/_rels/chart1.xml.rels",
      "word/charts/_rels/chart2.xml.rels",
      "word/charts/chart1.xml",
      "word/charts/chart2.xml",
      "word/embeddings/Microsoft_Excel_Sheet1.xlsx",
      "word/embeddings/Microsoft_Excel_Sheet2.xlsx",
    ]);
    const types = strFromU8(parts["[Content_Types].xml"]!);
    expect(types.match(/drawingml\.chart\+xml/g)).toHaveLength(2);
    expect(types).toContain('<Default Extension="xlsx"');
    const odt = unzipSync(writeOdt(para(image(chartOf("column"))), new Map(), o));
    expect(strFromU8(odt["META-INF/manifest.xml"]!)).toContain('manifest:full-path="Object 1/content.xml"');
    expect(strFromU8(odt["Object 1/content.xml"]!)).toContain('table:name="local-table"');
  });

  it("are drawn in HTML, and left out when damaged", () => {
    const file = writeDocx(para(image(chartOf("column"))), new Map(), o);
    const html = docxToHtml(readDocx(file), { images: true });
    expect(html).toMatch(/<img src="data:image\/svg\+xml;charset=utf-8,[^"<>]+" alt="The &quot;best&quot;" width="400" height="240">/);
    expect(docxToHtml(readDocx(file), { images: false })).not.toContain("<img");
    expect(images(readDocx(zipSync({ ...unzipSync(file), "word/charts/chart1.xml": strToU8("<c:chartSpace") })).blocks)).toEqual([]);
  });

  it("from a page are checked, whoever wrote them", () => {
    const bad = {
      type: "line",
      evil: "<script>",
      title: "=Sheet!A1",
      format: 5,
      min: "1",
      legend: "x",
      series: [{ values: "=Sheet!A1:A9" }, null, { values: '={1,"</svg><script>alert(1)</script>"}', name: "<img onerror=x>", color: '"/><script>', points: ["zz", "00FF00"], line: "yes" }],
    };
    expect(chartOfText(JSON.stringify(bad))).toEqual({ type: "line", series: [{ values: '={1,"</svg><script>alert(1)</script>"}', name: "<img onerror=x>", points: [null, "00FF00"] }] });
    for (const none of [undefined, "", "null", "[]", "{", '{"type":"line"}', '{"type":"line","series":[]}', '{"type":"x","series":[{"values":"={1}"}]}']) expect(chartOfText(none)).toBeNull();
    const clean = cleanHtml(`<img src="data:image/svg+xml,<svg onload=alert(1)>" data-chart='${JSON.stringify(bad).replace(/'/g, "&#39;")}'>`);
    expect(decodeURIComponent(clean)).not.toMatch(/<script|onload/);
    expect(clean).toContain('width="480" height="288"');
    // A drawing without a chart that holds is no picture the document can keep.
    expect(cleanHtml('<p>a<img src="data:image/svg+xml,<svg/>" data-chart="{}"></p>')).toBe("<p>a</p>");
  });
});
