/** The files a chart with values of its own is stored in, in DOCX and PPTX packages. Own code. */
import { chartTable } from "./chart-own";
import { xlsxChartXml, type SheetChart } from "./sheet-charts";
import { writeXlsx } from "./xlsx";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CT = "application/vnd.openxmlformats-officedocument";

/**
 * The parts of chart number `n` under a folder ("word", "ppt"): the chart, and a small workbook with its values, for Word
 * and PowerPoint to edit them in.
 */
export function chartParts(chart: SheetChart, folder: string, n: number, esc: (s: string) => string): Record<string, Uint8Array | string> {
  const table = chartTable(chart);
  return {
    [`${folder}/charts/chart${n}.xml`]: xlsxChartXml(table.chart, esc, { valuesOf: table.valuesOf, workbook: "rId1" }),
    [`${folder}/charts/_rels/chart${n}.xml.rels`]: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/package" Target="../embeddings/Microsoft_Excel_Sheet${n}.xlsx"/></Relationships>`,
    [`${folder}/embeddings/Microsoft_Excel_Sheet${n}.xlsx`]: writeXlsx([{ name: table.name, rows: table.rows.map((r) => r.map(String)) }], {
      numbers: true,
      header: false,
      cell: (_, r, c) => (typeof table.rows[r]![c] === "string" && table.rows[r]![c] !== "" ? { text: String(table.rows[r]![c]) } : null),
    }),
  };
}

/** The content types of a package's charts, for as many as it has. */
export const chartTypes = (folder: string, count: number): string =>
  count ? `<Default Extension="xlsx" ContentType="${CT}.spreadsheetml.sheet"/>${Array.from({ length: count }, (_, k) => `<Override PartName="/${folder}/charts/chart${k + 1}.xml" ContentType="${CT}.drawingml.chart+xml"/>`).join("")}` : "";

/** What a drawing holds for a chart. */
export const chartGraphic = (rel: string): string =>
  `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rel}"/></a:graphicData></a:graphic>`;
