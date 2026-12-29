import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { chartKey, chartTable, keySvg } from "../../tools/office/chart-own";
import { readOdp, writeOdp } from "../../tools/office/odp";
import { readPptx } from "../../tools/office/pptx";
import { writePptx, type PptxPicture } from "../../tools/office/pptx-writer";
import { CHART_TYPES, type SheetChart } from "../../tools/office/sheet-charts";
import { slidePictures } from "../../tools/office/slide-render";
import { readXlsx } from "../../tools/office/xlsx";

const o = { width: 12_192_000, height: 6_858_000, font: "Calibri", lang: "en-US" };
const cats = '={"2024","Şubat & co","a, ""b"""}';
const series = [
  { values: "={5,-7.5,6}", name: "Tea", cats, color: "0072B2" },
  { values: '={8,"",9}', name: "Coffee", cats, color: "E69F00" },
];
const POINTS = ["0072B2", "E69F00", "009E73"];
const on = (chart: SheetChart): PptxPicture => ({ type: "picture", media: "", chart, x: 914_400, y: 914_400, w: 5_486_400, h: 3_200_400, descr: "Sales" });
const kinds: SheetChart[] = [
  ...CHART_TYPES.map((type): SheetChart => {
    if (type === "pie" || type === "doughnut") return { type, legend: "r", series: series.map(({ values, name }) => ({ values, name, cats, points: POINTS })) };
    if (type === "scatter") return { type, series: series.map((s, i) => ({ ...s, cats: `={1,2,${i + 3}}` })) };
    return { type, series, legend: "b" };
  }),
  { type: "column", series: [series[0]!, { ...series[1]!, line: true, second: true }], title: "A & B", xTitle: "Month", yTitle: "Cups", labels: "value", min: -10, max: 20 },
  { type: "column", series: [{ values: "={1,2,3}", color: "112233" }], stack: "stacked" },
];

/** Where slides keep a hundredth of a millimetre, sizes are nearly the same. */
const close = (p: PptxPicture | undefined) => p && { ...p, ...Object.fromEntries((["x", "y", "w", "h"] as const).map((k) => [k, Math.round(p[k] / 1000)])) };

describe("charts on slides", () => {
  it.each(kinds.map((c, i) => [`${i} ${c.type}`, c] as const))("are the same after saving and reading: %s", (_, chart) => {
    const slides = [{ shapes: [on(chart)] }];
    const pptx = readPptx(writePptx(slides, new Map(), o));
    expect(pptx.skipped.charts).toBe(0);
    expect(pptx.slides[0]!.shapes).toEqual([on(chart)]);
    const odp = readOdp(writeOdp(slides, new Map(), o));
    expect(odp.skipped.charts).toBe(0);
    expect(odp.slides[0]!.shapes.map((s) => close(s as PptxPicture))).toEqual([close(on(chart))]);
  });

  it("bring a workbook with their values", () => {
    const parts = unzipSync(writePptx([{ shapes: [on(kinds[0]!)] }, { shapes: [on(kinds[4]!)] }], new Map(), o));
    expect(Object.keys(parts).filter((k) => /chart|embed/.test(k)).sort()).toEqual([
      "ppt/charts/_rels/chart1.xml.rels",
      "ppt/charts/_rels/chart2.xml.rels",
      "ppt/charts/chart1.xml",
      "ppt/charts/chart2.xml",
      "ppt/embeddings/Microsoft_Excel_Sheet1.xlsx",
      "ppt/embeddings/Microsoft_Excel_Sheet2.xlsx",
    ]);
    const chart = strFromU8(parts["ppt/charts/chart1.xml"]!);
    expect(chart).toContain('<c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>5</c:v></c:pt>');
    expect(chart).toMatch(/<\/c:chart><c:externalData r:id="rId1"><c:autoUpdate val="0"\/><\/c:externalData><\/c:chartSpace>$/);
    expect(strFromU8(parts["[Content_Types].xml"]!)).toContain('<Override PartName="/ppt/charts/chart2.xml"');
    expect(readXlsx(parts["ppt/embeddings/Microsoft_Excel_Sheet1.xlsx"]!).sheets).toEqual([{ name: "Sheet1", rows: [["", "Tea", "Coffee"], ["2024", "5", "8"], ["Şubat & co", "-7.5", ""], ['a, "b"', "6", "9"]] }]);
  });

  it("leave out what can't be drawn, and damaged ones", () => {
    const parts = unzipSync(writePptx([{ shapes: [on(kinds[0]!)] }], new Map(), o));
    for (const xml of ["<c:chartSpace", '<c:chartSpace xmlns:c="c"><c:chart><c:plotArea><c:radarChart/></c:plotArea></c:chart></c:chartSpace>']) {
      const deck = readPptx(zipSync({ ...parts, "ppt/charts/chart1.xml": strToU8(xml) }));
      expect([deck.skipped.charts, deck.slides[0]!.shapes]).toEqual([1, []]);
    }
  });

  it("show dates under their values as the file formats them", () => {
    const parts = unzipSync(writePptx([{ shapes: [on(kinds[0]!)] }], new Map(), o));
    const xml = strFromU8(parts["ppt/charts/chart1.xml"]!).replace(/<c:cat>.*?<\/c:cat>/g, '<c:cat><c:numRef><c:f>Sheet1!$A$2</c:f><c:numCache><c:formatCode>yyyy\\-mm\\-dd</c:formatCode><c:ptCount val="1"/><c:pt idx="0"><c:v>45292</c:v></c:pt></c:numCache></c:numRef></c:cat>');
    const shape = readPptx(zipSync({ ...parts, "ppt/charts/chart1.xml": strToU8(xml) })).slides[0]!.shapes[0] as PptxPicture;
    expect(shape.chart!.series[0]!.cats).toBe('={"2024-01-01"}');
  });

  it("are drawn from their key, larger than they stand", () => {
    const [key] = slidePictures({ shapes: [on(kinds[7]!)] });
    expect(key).toBe(chartKey(kinds[7]!, 5_486_400, 3_200_400));
    const svg = keySvg(key!, "en")!;
    expect(svg).toMatch(/^<svg [^>]*width="1152" height="672" viewBox="0 0 384 224"/);
    expect(svg).toContain("A &amp; B");
    // White under it, but no frame that the file doesn't have.
    expect(svg).toMatch(/<rect x="0.5" y="0.5" [^>]*fill="#ffffff"\/>/);
    expect(svg).toContain("Şubat");
    expect(keySvg("ppt/media/image1.png", "en")).toBeNull();
    expect(keySvg(chartKey(kinds[0]!, 2e10, 9525), "en")).toMatch(/^<svg [^>]*width="4096" height="1"/);
  });

  it("share one column for the same categories, and have one each for points", () => {
    expect(chartTable(kinds[0]!).chart.series.map((s) => [s.cats, s.name, s.values])).toEqual([["=Sheet1!$A$2:$A$4", "=Sheet1!$B$1", "=Sheet1!$B$2:$B$4"], ["=Sheet1!$A$2:$A$4", "=Sheet1!$C$1", "=Sheet1!$C$2:$C$4"]]);
    expect(chartTable(kinds[6]!).rows[0]).toEqual(["", "Tea", "", "Coffee"]);
  });
});
