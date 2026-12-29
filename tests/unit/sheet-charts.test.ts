import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { DEFAULT_PAGE } from "../../tools/office/page-setup";
import { readOds, writeOds } from "../../tools/office/ods";
import { CHART_TYPES, chartRange, mapChart, ownValues, readOwn, type SheetChart } from "../../tools/office/sheet-charts";
import { niceTicks } from "../../tools/data/pivot";
import { chartShelf, NO_FILE, type SheetPicture } from "../../tools/office/sheet-pictures";
import { areaAround, chartArea, chartData, chartFromRange, chartSvg, withType } from "../../tools/office/sheet/chart-draw";
import { convertSheets } from "../../tools/office/sheet/convert";
import { bookFromSheets, Calculator, copySheet, deleteSheet, insertDelete, odsSheets, renameSheet, xlsxSheets } from "../../tools/office/sheet/model";
import { sheetToPrintHtml } from "../../tools/office/sheet/print";
import { parseXml } from "../../tools/office/xml";
import { readXlsx, writeXlsx, type Sheet } from "../../tools/office/xlsx";

const rows = [["Month", "Tea", "Coffee"], ["Jan", "5", "8"], ["Feb", "7", ""], ["Mar", "-6", "9"]];
const series = [
  { values: "=Data!$B$2:$B$4", name: "=Data!$B$1", cats: "=Data!$A$2:$A$4", color: "0072B2" },
  { values: "=Data!$C$2:$C$4", name: "=Data!$C$1", cats: "=Data!$A$2:$A$4", color: "E69F00" },
];
const on = (chart: SheetChart, place: Partial<SheetPicture> = {}): SheetPicture => ({ row: 1, col: 4, dx: 0, dy: 0, width: 480, height: 288, bytes: NO_FILE, chart, ...place });
const all = { pictures: true, widths: true, heights: true, formulas: true, styles: true };
const sheet = (...charts: SheetChart[]): Sheet => ({ name: "Data", rows, pictures: charts.map((c) => on(c)) });
const viaXlsx = (s: Sheet[]) => readXlsx(writeXlsx(s, { numbers: true, header: false }), all).sheets;
const viaOds = (s: Sheet[]) => readOds(writeOds(s, { types: true, header: false }), all).sheets;
const book = () => bookFromSheets([{ name: "Data", rows }]);

describe("charts in files", () => {
  const rich: SheetChart[] = [
    ...CHART_TYPES.map((type): SheetChart => ({ type, series: type === "pie" ? [{ ...series[0]!, points: ["FF0000", null, "00FF00"] }] : series, legend: "b" })),
    { type: "column", series: [series[0]!, { ...series[1]!, line: true, second: true }], title: "A & B <c>", xTitle: "Month", yTitle: "Cups", legend: "r", labels: "value", min: -10, max: 20, reverse: true },
    { type: "bar", series: [{ ...series[0]!, color: "none" }, series[1]!], stack: "stacked" },
    { type: "area", series, stack: "percent", title: "=Data!$A$1" },
    { type: "scatter", series, joined: true, legend: "t" },
    { type: "doughnut", series, labels: "percent", legend: "l" },
  ];
  it.each(rich.map((c, i) => [`${i} ${c.type}`, c] as const))("are the same after saving and reading: %s", (_, given) => {
    let chart = given;
    // Pies have a colour for each point, as they are shown.
    if (chart.type === "pie" || chart.type === "doughnut") chart = { ...chart, series: chart.series.map(({ values, name, cats, points }) => ({ values, name, cats, points: ["0072B2", "E69F00", "009E73"].map((c, i) => points?.[i] ?? c) })) };
    expect(viaXlsx([sheet(chart)])[0]!.pictures).toEqual([on(chart)]);
    // A title from a cell becomes the cell's text.
    expect(viaOds([sheet(chart)])[0]!.pictures).toEqual([on(chart.title?.startsWith("=") ? { ...chart, title: "Month" } : chart)]);
  });

  it("have all their parts, with names that need quotes, beside pictures", () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const chart: SheetChart = { type: "line", series: [{ values: "='My data'!$B$2:$B$4", color: "112233" }], format: "0.00" };
    const s: Sheet[] = [{ name: "My data", rows, pictures: [on(chart), { ...on(chart), bytes: png, chart: undefined }] }, { name: "Two", rows: [], pictures: [on(chart)] }];
    delete s[0]!.pictures![1]!.chart;
    const file = writeXlsx(s, { numbers: true, header: false });
    const parts = unzipSync(file);
    expect(Object.keys(parts).filter((k) => /chart|media/.test(k)).sort()).toEqual(["xl/charts/chart1.xml", "xl/charts/chart2.xml", "xl/media/image1.png"]);
    expect(strFromU8(parts["[Content_Types].xml"]!)).toContain('PartName="/xl/charts/chart2.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"');
    expect(readXlsx(file, all).sheets.map((x) => x.pictures)).toEqual(s.map((x) => x.pictures));
    const ods = writeOds(s, { types: true, header: false });
    expect(strFromU8(unzipSync(ods)["META-INF/manifest.xml"]!)).toContain('manifest:full-path="Object 2/" manifest:version="1.3" manifest:media-type="application/vnd.oasis.opendocument.chart"');
    expect(readOds(ods, all).sheets.map((x) => x.pictures!.map((p) => p.chart?.series[0]!.values))).toEqual([["='My data'!$B$2:$B$4", undefined], ["='My data'!$B$2:$B$4"]]);
  });

  it("are read as Excel writes them", () => {
    const base = unzipSync(writeXlsx([sheet({ type: "column", series })], { numbers: true, header: false }));
    const read = (plot: string, rest = "") =>
      readXlsx(
        zipSync({
          ...base,
          "xl/charts/chart1.xml": strToU8(`<c:chartSpace xmlns:c="c" xmlns:a="a"><c:chart>${rest}<c:plotArea>${plot}</c:plotArea></c:chart></c:chartSpace>`),
        }),
        all,
      ).sheets[0]!.pictures?.[0]?.chart;
    const val = (f: string, cache = "") => `<c:val><c:numRef><c:f>${f}</c:f>${cache}</c:numRef></c:val>`;
    // Another workbook's cells, or a name: the values the file has for them.
    const cache = '<c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>4</c:v></c:pt><c:pt idx="2"><c:v>6.5</c:v></c:pt></c:numCache>';
    expect(read(`<c:bar3DChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/>${val("[1]Data!$B$2:$B$4", cache)}</c:ser></c:bar3DChart>`)).toEqual({ type: "column", series: [{ values: '={4,"",6.5}' }] });
    // The order of the series, and an automatic title.
    const ser = (order: number, col: string) => `<c:ser><c:order val="${order}"/>${val(`Data!$${col}$2:$${col}$4`)}</c:ser>`;
    expect(read(`<c:lineChart>${ser(1, "B")}${ser(0, "C")}</c:lineChart>`)?.series.map((s) => s.values)).toEqual(["=Data!$C$2:$C$4", "=Data!$B$2:$B$4"]);
    expect(read(`<c:pieChart><c:ser><c:tx><c:strRef><c:f>Data!$B$1</c:f></c:strRef></c:tx>${val("Data!$B$2:$B$4")}</c:ser></c:pieChart>`, "<c:title/>")?.title).toBe("=Data!$B$1");
    // Kinds that can't be shown are left out, and so is a damaged part.
    for (const plot of [`<c:radarChart>${ser(0, "B")}</c:radarChart>`, `<c:pieChart>${ser(0, "B")}</c:pieChart><c:lineChart>${ser(1, "C")}</c:lineChart>`, "", "<c:barChart><c:ser>"]) expect(read(plot)).toBeUndefined();
  });

  it("read theme colours with their shades", () => {
    const parts = unzipSync(writeXlsx([sheet({ type: "column", series })], { numbers: true, header: false }));
    const chart = strFromU8(parts["xl/charts/chart1.xml"]!).replace('<a:srgbClr val="0072B2"/>', '<a:schemeClr val="accent1"><a:lumMod val="50000"/></a:schemeClr>');
    const names = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2"];
    const theme = `<a:theme xmlns:a="a"><a:themeElements><a:clrScheme name="x">${names.map((n, i) => `<a:${n}><a:srgbClr val="${i === 4 ? "4080C0" : "000000"}"/></a:${n}>`).join("")}</a:clrScheme></a:themeElements></a:theme>`;
    const rels = strFromU8(parts["xl/_rels/workbook.xml.rels"]!).replace("</Relationships>", '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>');
    const file = zipSync({ ...parts, "xl/charts/chart1.xml": strToU8(chart), "xl/theme/theme1.xml": strToU8(theme), "xl/_rels/workbook.xml.rels": strToU8(rels) });
    expect(readXlsx(file, all).sheets[0]!.pictures![0]!.chart!.series[0]!.color).toBe("204060");
  });
});

describe("many charts in a file", () => {
  it("are read once each, up to the limits", () => {
    let [reads, parses] = [0, 0];
    const shelf = chartShelf(
      (path) => {
        reads++;
        if (path === "bad") throw new Error("damaged");
        return new Uint8Array(10);
      },
      () => 10,
      () => {
        parses++;
        return null;
      },
    );
    for (let i = 0; i < 1000; i++) expect([shelf("same"), shelf("bad")]).toEqual([null, null]);
    expect([reads, parses]).toEqual([2, 1]);
    for (let i = 0; i < 1000; i++) shelf(`c${i}`);
    expect(reads).toBe(500);
    // Sizes count before unpacking, and also for parts that fail.
    const unpacked: string[] = [];
    const large = chartShelf(
      (path) => {
        unpacked.push(path);
        if (path === "bad") throw new Error("damaged");
        return new Uint8Array(1);
      },
      (path) => (path === "small" ? 1 : 30 * 1024 * 1024),
      () => ({ type: "line", series }),
    );
    expect(["bad", "b", "c", "small"].map((p) => Boolean(large(p)))).toEqual([false, false, false, true]);
    expect(unpacked).toEqual(["bad", "small"]);
  });
});

describe("charts and their cells", () => {
  it("point at cells, or hold values of their own", () => {
    expect(chartRange("='My data'!$B$9:B2")).toEqual({ sheet: "My data", top: 1, left: 1, bottom: 8, right: 1 });
    for (const src of ["=B2", "=Data!B2+1", "=SUM(Data!B2)", "Data!B2", "={1,2}", "=#REF!", undefined]) expect(chartRange(src)).toBeNull();
    expect(readOwn(ownValues([1, 'a "b", c', null, -2.5]))).toEqual([1, 'a "b", c', "", -2.5]);
    const chart: SheetChart = { type: "pie", series: [{ values: "={1,2}", name: "Data!B2" }] };
    expect(mapChart(chart, () => "=x")).toBe(chart);
  });

  it("follow inserted and deleted lines, and the names of sheets", () => {
    const b = bookFromSheets([sheet({ type: "column", series, title: "=Data!$A$1" }), { name: "Other", rows: [], pictures: [on({ type: "line", series })] }]);
    const values = (x: typeof b) => x.sheets.map((s) => s.pictures![0]!.chart!.series.map((v) => v.values));
    expect(values(insertDelete(b, 0, "row", 2, 2))).toEqual([["=Data!$B$2:$B$6", "=Data!$C$2:$C$6"], ["=Data!$B$2:$B$6", "=Data!$C$2:$C$6"]]);
    expect(values(insertDelete(b, 0, "col", 1, -1))[1]![1]).toBe("=Data!$B$2:$B$4");
    expect(values(renameSheet(b, 0, "New name"))[1]![0]).toBe("='New name'!$B$2:$B$4");
    expect(values(copySheet(b, 0))[1]![0]).toBe("='Data (2)'!$B$2:$B$4");
    const gone = deleteSheet(b, 0);
    expect(chartData(gone, new Calculator(gone), gone.sheets[0]!.pictures![0]!.chart!, "en").series[0]!.values).toEqual([]);
    expect(() => writeXlsx(xlsxSheets(gone, new Calculator(gone)).sheets, { numbers: true, header: false })).not.toThrow();
    const calc = new Calculator(b);
    expect([xlsxSheets(b, calc), odsSheets(b, calc)].map((x) => x.sheets[0]!.pictures)).toEqual([b.sheets[0]!.pictures, b.sheets[0]!.pictures]);
  });

  it("follow sheets the converters rename", () => {
    const out = convertSheets([{ name: "a/b", rows, pictures: [on({ type: "line", series: [{ values: "='a/b'!$B$2:$B$4" }] })] }], "xlsx", { formulas: true, formatting: true, header: false, freeze: false });
    expect(out.sheets[0]!.pictures![0]!.chart!.series[0]!.values).toMatch(/^=(?!'a\/b')/);
  });

  it("are made of a table, with its names and categories", () => {
    const b = book();
    const calc = new Calculator(b);
    expect(areaAround(b, 0, 2, 1)).toEqual({ top: 0, left: 0, bottom: 3, right: 2 });
    const box = { top: 0, left: 0, bottom: 3, right: 2 };
    const plain = series.map(({ values, name, cats }) => ({ values, name, cats }));
    expect(chartFromRange(b, calc, 0, box)).toEqual({ type: "column", series: plain, legend: "b" });
    expect(chartFromRange(b, calc, 0, { ...box, right: 1 })).toEqual({ type: "column", series: plain.slice(0, 1), title: "=Data!$B$1" });
    // Numbers only, wide tables, and dates and years as categories.
    expect(chartFromRange(b, calc, 0, { top: 1, left: 1, bottom: 3, right: 1 })!.series).toEqual([{ values: "=Data!$B$2:$B$4" }]);
    const other = bookFromSheets([{ name: "W", rows: [["", "2024", "2025", "2026"], ["Tea", "1", "2", "3"]] }, { name: "D", rows: [["2026-01-01", "4"], ["2026-01-02", "5"]] }]);
    const c2 = new Calculator(other);
    expect(chartFromRange(other, c2, 0, { top: 0, left: 0, bottom: 1, right: 3 })!.series).toEqual([{ values: "=W!$B$2:$D$2", name: "=W!$A$2", cats: "=W!$B$1:$D$1" }]);
    expect(chartFromRange(other, c2, 1, { top: 0, left: 0, bottom: 1048575, right: 1 })!.series).toEqual([{ values: "=D!$B$1:$B$2", cats: "=D!$A$1:$A$2" }]);
    expect(chartFromRange(b, calc, 0, { top: 1, left: 0, bottom: 3, right: 0 })).toBeNull();
    expect(chartFromRange(b, calc, 0, { top: 50, left: 0, bottom: 60, right: 3 })).toBeNull();
    expect(chartArea({ type: "column", series })).toEqual({ sheet: "Data", ...box });
    expect(withType({ type: "column", stack: "stacked", series: [{ values: "=Data!B2", line: true, second: true }] }, "pie")).toEqual({ type: "pie", legend: "b", series: [{ values: "=Data!B2" }] });
  });

  it("show the cells' values without hidden ones", () => {
    const b = { ...book(), sheets: [{ ...book().sheets[0]!, hiddenRows: [1] }] };
    expect(chartData(b, new Calculator(b), { type: "column", series, title: "Own" }, "en")).toEqual({ title: "Own", labels: ["Feb", "Mar"], series: [{ name: "Tea", values: [7, -6], xs: [] }, { name: "Coffee", values: [null, 9], xs: [] }] });
  });
});

describe("drawn charts", () => {
  const b = book();
  const calc = new Calculator(b);
  const draw = (chart: SheetChart, w = 480, h = 288) => chartSvg(chart, chartData(b, calc, chart, "en"), w, h, "en");
  const variants: SheetChart[] = CHART_TYPES.flatMap((type) => [
    { type, series },
    { type, series, stack: "stacked", labels: "value", legend: "r", title: "<b>&", xTitle: "x", yTitle: "y" },
    { type, series, stack: "percent", labels: "percent", legend: "l", reverse: true, min: 2, max: 1 },
    { type, series: [{ values: "=Data!$Z$1:$Z$9" }], legend: "t" },
    { type, series: [{ values: "={1e300,-1e300,0}" }, { values: "=Gone!A1", second: true }], legend: "b" },
    { type, series: [], legend: "b" },
  ]);
  it("are whole and hold only numbers, in any size", () => {
    for (const chart of variants)
      for (const [w, h] of [[480, 288], [8, 8], [4000, 10]] as const) {
        const svg = draw(chart, w, h);
        expect(svg, JSON.stringify(chart)).not.toMatch(/NaN|Infinity|undefined|<b>/);
        expect(parseXml(svg).children).toHaveLength(1);
      }
  });

  it("draw a bar for each value, a gap for an empty cell and a slice for each share", () => {
    expect(draw({ type: "column", series }).match(/<rect [^>]*fill="#(0072B2|E69F00)"/g)).toHaveLength(5);
    expect(draw({ type: "line", series: [series[1]!] })).toMatch(/<path d="M[\d.,]+M[\d.,]+" fill="none"/);
    expect(draw({ type: "pie", series }).match(/<path /g)).toHaveLength(3);
    expect(draw({ type: "column", series: [{ ...series[0]!, color: "none" }] })).not.toContain('fill="none"/>');
  });

  it("are drawn with axis ends no number stands between", () => {
    for (const [min, max] of [[1e16, 1e16 + 2], [-1e300, -1e300], [1, 1 + 1e-15], [-1.7e308, 1.7e308], [5, -5]] as const)
      for (const type of ["line", "column"] as const) expect(draw({ type, series, min, max }).length).toBeLessThan(20_000);
    expect(niceTicks(1e16, 1e16 + 2, 5).length).toBeLessThan(1001);
    expect(niceTicks(0, 950, 5)).toEqual([0, 200, 400, 600, 800, 1000]);
  });

  it("stay quick with many cells", () => {
    const big = bookFromSheets([{ name: "Data", rows: Array.from({ length: 50_000 }, (_, i) => [String(i), String(i % 97)]) }]);
    const start = performance.now();
    const chart: SheetChart = { type: "line", series: [{ values: "=Data!$B:$B", cats: "=Data!$A:$A" }] };
    const svg = chartSvg(chart, chartData(big, new Calculator(big), chart, "en"), 480, 288, "en");
    expect(svg.length).toBeLessThan(600_000);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it("are printed", () => {
    const x = bookFromSheets([sheet({ type: "column", series })]);
    const o = { page: DEFAULT_PAGE, locale: "en", gridLines: false };
    const range = { top: 0, left: 0, bottom: 14, right: 11 };
    expect(sheetToPrintHtml(x, new Calculator(x), 0, range, { ...o, chartSvg: () => "<svg>drawn</svg>" }).join("")).toContain("<svg>drawn</svg></div>");
    expect(sheetToPrintHtml(x, new Calculator(x), 0, range, o).join("")).not.toContain("svg");
  });
});
