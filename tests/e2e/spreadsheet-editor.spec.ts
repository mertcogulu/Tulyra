import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { rangeRef, type MergedRange } from "../../tools/office/merges";
import { readOds } from "../../tools/office/ods";
import { readXls } from "../../tools/office/xls";
import { xlsFile, xlsStyledFile, xlsRulesFile } from "../unit/xls-builder";
import { readXlsx, writeXlsx } from "../../tools/office/xlsx";
import { assertNoFileUpload, downloadResult, recordRequests } from "./helpers";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * Clicks a cell of the grid by its position, scrolling the grid first so that the cell is in view.
 * Columns differ in width and rows in height (files carry theirs), so the column's place is read
 * from its letter and the row's from its number.
 */
async function clickCell(page: Page, name: string) {
  const m = /^([A-Z])(\d+)$/.exec(name)!;
  const col = m[1]!.charCodeAt(0) - 65;
  const row = Number(m[2]) - 1;
  const grid = page.getByTestId("sheet-grid");
  await grid.scrollIntoViewIfNeeded();
  const { x, w, y, h, left, top } = await grid.evaluate(
    async (el, [c, r, letter]) => {
      const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const head = () => document.querySelector<HTMLElement>(`[data-col="${letter}"]`);
      const rowHead = () => document.querySelector<HTMLElement>(`[data-row="${Number(r) + 1}"]`);
      // Letters and numbers are drawn for the lines in view: scroll near the cell when they aren't.
      if (!head() || !rowHead()) {
        if (!head()) el.scrollLeft = Number(c) * 112;
        if (!rowHead()) el.scrollTop = Number(r) * 28;
        await frames();
      }
      const ch = head();
      const rh = rowHead();
      const cx = ch ? parseFloat(ch.style.left) : Number(c) * 112;
      const cw = ch ? parseFloat(ch.style.width) : 112;
      const ry = rh ? parseFloat(rh.style.top) : Number(r) * 28;
      const rhh = rh ? parseFloat(rh.style.height) : 28;
      if (cx < el.scrollLeft || cx + cw > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, cx - 8);
      if (ry < el.scrollTop || ry + rhh > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, ry - 8);
      return { x: cx, w: cw, y: ry, h: rhh, left: el.scrollLeft, top: el.scrollTop };
    },
    [col, row, m[1]!] as const,
  );
  await grid.click({ position: { x: x + Math.min(40, w / 2) - left, y: y + h / 2 - top } });
}
const cell = (page: Page, name: string) => page.locator(`[data-cell="${name}"]`);

async function paste(page: Page, text: string) {
  await page.getByTestId("sheet-grid").evaluate((el, t) => {
    const data = new DataTransfer();
    data.setData("text/plain", t);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}
async function copy(page: Page): Promise<string> {
  return page.getByTestId("sheet-grid").evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/plain");
  });
}

test.describe("Spreadsheet editor", () => {
  test("typing values and formulas, then saving an XLSX that keeps them, uploading nothing", async ({ page, baseURL }) => {
    const requests = recordRequests(page);
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    for (const [i, row] of [
      ["Item", "Qty", "Price", "Total"],
      ["Tea", "2", "3.5", "=B2*C2"],
      ["Coffee", "1", "4", "=B3*C3"],
      ["", "", "Sum", "=SUM(D2:D3)"],
    ].entries()) {
      await clickCell(page, `A${i + 1}`);
      for (const value of row) {
        if (value) await page.keyboard.type(value);
        await page.keyboard.press("Tab");
      }
    }
    await expect(cell(page, "D2")).toHaveText("7");
    await expect(cell(page, "D4")).toHaveText("11");
    await clickCell(page, "D4");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("=SUM(D2:D3)");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("D4");

    // Change a number: everything that depends on it follows.
    await clickCell(page, "B2");
    await page.keyboard.type("4");
    await page.keyboard.press("Enter");
    await expect(cell(page, "D4")).toHaveText("18");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("B3");

    // Select D2:D3 with Shift and read the status line.
    await clickCell(page, "D2");
    await page.keyboard.press("Shift+ArrowDown");
    await expect(page.getByTestId("sheet-status")).toHaveText("Sum: 18 \u00b7 Average: 9 \u00b7 Count: 2");

    const { path, name } = await downloadResult(page, "spreadsheet.xlsx");
    expect(name).toBe("spreadsheet.xlsx");
    const book = readXlsx(new Uint8Array(readFileSync(path)), { formulas: true });
    expect(book.sheets[0]!.rows).toEqual([
      ["Item", "Qty", "Price", "Total"],
      ["Tea", "4", "3.5", "14"],
      ["Coffee", "1", "4", "4"],
      ["", "", "Sum", "18"],
    ]);
    expect(book.sheets[0]!.formulas!.map((r) => r[3])).toEqual(["", "=B2*C2", "=B3*C3", "=SUM(D2:D3)"]);
    assertNoFileUpload(requests, new URL(baseURL!).origin);
  });

  test("opens an XLSX with formulas, follows inserted rows, undoes, and saves CSV", async ({ page }) => {
    const rows = [
      ["Item", "Qty", "Total", "Check"],
      ["Tea", "2", "=B2*3", "=SORTBY(A2:A3,B2:B3)"],
      ["Coffee", "1", "=B3*3", "=_xlfn.XLOOKUP(2,B2:B3,A2:A3)"],
      ["", "Sum", "=SUM(C2:C3)", "=Table1[Item]"],
    ];
    const formulaCell = (_s: number, r: number, c: number) => (rows[r]![c]!.startsWith("=") ? { formula: rows[r]![c]!.slice(1), value: c === 3 ? "Coffee" : 0 } : null);
    const xlsx = Buffer.from(writeXlsx([{ name: "Orders", rows }], { numbers: true, header: false, cell: formulaCell }));
    await page.goto("/en/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "orders.xlsx", mimeType: XLSX_MIME, buffer: xlsx });
    await expect(page.getByTestId("sheet-opened")).toHaveText("orders.xlsx opened: 1 sheet(s).");
    await expect(page.getByTestId("sheet-tab-0")).toHaveText("Orders");
    await expect(cell(page, "C4")).toHaveText("9");
    // A function the editor doesn't calculate keeps the file's value and says so.
    await clickCell(page, "D2");
    await expect(cell(page, "D2")).toHaveText("Coffee");
    await expect(page.getByTestId("sheet-status")).toContainText("this formula uses SORTBY");
    // Newer functions lose the prefix files give them.
    await clickCell(page, "D3");
    await expect(cell(page, "D3")).toHaveText("Tea");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("=XLOOKUP(2,B2:B3,A2:A3)");
    // A formula the editor can't read keeps the file's value.
    await clickCell(page, "D4");
    await expect(cell(page, "D4")).toHaveText("Coffee");
    await expect(page.getByTestId("sheet-status")).toContainText("the editor can't read this formula");

    // Insert a row above row 3: the formulas below follow their cells.
    await clickCell(page, "A3");
    await page.getByTestId("sheet-insert-rows").click();
    await clickCell(page, "C5");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("=SUM(C2:C4)");
    await expect(cell(page, "C5")).toHaveText("9");
    await clickCell(page, "B3");
    await page.keyboard.type("5");
    await page.keyboard.press("Enter");
    await expect(cell(page, "C5")).toHaveText("9");
    await clickCell(page, "C3");
    await page.keyboard.type("=B3*3");
    await page.keyboard.press("Enter");
    await expect(cell(page, "C5")).toHaveText("24");

    // Undo twice: the typed formula and the 5 go away.
    await page.getByTestId("sheet-undo").click();
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "C5")).toHaveText("9");
    await expect(cell(page, "B3")).toHaveCount(0);
    await page.getByTestId("sheet-redo").click();
    await expect(cell(page, "B3")).toHaveText("5");

    await page.getByTestId("sheet-format").selectOption("csv");
    const { path, name } = await downloadResult(page, "orders.csv");
    expect(name).toBe("orders.csv");
    expect(readFileSync(path, "utf8")).toBe("\ufeffItem,Qty,Total,Check\r\nTea,2,6,Coffee\r\n,5,,\r\nCoffee,1,3,Tea\r\n,Sum,9,Coffee\r\n");
  });

  test("calculates with the amounts of a Turkish CSV file", async ({ page }) => {
    await page.goto("/tr/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "tutarlar.csv", mimeType: "text/csv", buffer: Buffer.from("Ürün;Tutar\r\nÇay;1.500\r\nŞeker;1.234,50\r\n;=SUM(B2:B3)\r\n") });
    await expect(cell(page, "A3")).toHaveText("Şeker");
    await expect(cell(page, "B4")).toHaveText(/^2734[.,]5$/);
    // Saved again as Turkish Excel reads it, or with commas and points.
    await page.getByTestId("sheet-format").selectOption("csv");
    await expect(page.getByTestId("sheet-local-csv")).toBeChecked();
    expect(readFileSync((await downloadResult(page, "tutarlar.csv")).path, "utf8")).toBe("\ufeffÜrün;Tutar\r\nÇay;1500\r\nŞeker;1234,50\r\n;2734,5\r\n");
    await page.getByTestId("sheet-local-csv").uncheck();
    expect(readFileSync((await downloadResult(page, "tutarlar.csv")).path, "utf8")).toBe("\ufeffÜrün,Tutar\r\nÇay,1500\r\nŞeker,1234.50\r\n,2734.5\r\n");
  });

  test("reads typed numbers and dates in the page's language", async ({ page }) => {
    await page.goto("/tr/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    for (const typed of ["12,5", "1.500", "30.12.2026", "=A1*2+A2", "=A3+1"]) {
      await page.keyboard.type(typed);
      await page.keyboard.press("Enter");
    }
    await expect(cell(page, "A1")).toHaveText(/^12[.,]5$/);
    await expect(cell(page, "A2")).toHaveText("1500");
    await expect(cell(page, "A3")).toHaveText("2026-12-30");
    await expect(cell(page, "A4")).toHaveText("1525");
    await expect(cell(page, "A5")).toHaveText("46387");
    // The panels read their values the same way.
    await clickCell(page, "C1");
    await page.getByTestId("sheet-dv-open").click();
    await page.getByTestId("sheet-dv-type").selectOption("decimal");
    await page.getByTestId("sheet-dv-a").fill("12,5");
    await page.getByTestId("sheet-dv-b").fill("1.500,5");
    await page.getByTestId("sheet-dv-save").click();
    await expect(page.getByTestId("sheet-dv")).toHaveCount(0);
    await page.getByTestId("sheet-dv-open").click();
    await expect(page.getByTestId("sheet-dv-a")).toHaveValue("12.5");
    await expect(page.getByTestId("sheet-dv-b")).toHaveValue("1500.5");
  });

  test("Turkish page: pasted cells, sheets that rename with their references, and an ODS file", async ({ page }) => {
    await page.goto("/tr/tools/spreadsheet-editor/");
    await expect(page.getByTestId("sheet-tab-0")).toHaveText("Sayfa1");
    await clickCell(page, "A1");
    await paste(page, "\u00dcr\u00fcn\tAdet\r\n\u00c7ay\t3\r\nKahve\t4\r\n");
    await expect(cell(page, "A2")).toHaveText("\u00c7ay");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1:B3");

    // Copy B2:B3 and paste it next to itself; a copied formula moves with its cells.
    await clickCell(page, "C2");
    await page.keyboard.type("=B2*10");
    await page.keyboard.press("Enter");
    await clickCell(page, "C2");
    expect(await copy(page)).toBe("30");
    await clickCell(page, "C3");
    await paste(page, "30");
    await expect(cell(page, "C3")).toHaveText("40");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("=B3*10");

    await page.getByTestId("sheet-add").click();
    await expect(page.getByTestId("sheet-tab-1")).toHaveText("Sayfa2");
    await clickCell(page, "A1");
    await page.keyboard.type("=SUM(Sayfa1!B2:B3)");
    await page.keyboard.press("Enter");
    await expect(cell(page, "A1")).toHaveText("7");

    await page.getByTestId("sheet-tab-0").click();
    await page.getByTestId("sheet-rename").click();
    await page.getByTestId("sheet-rename-input").fill("Sat\u0131\u015flar");
    await page.getByTestId("sheet-rename-input").press("Enter");
    await expect(page.getByTestId("sheet-tab-0")).toHaveText("Sat\u0131\u015flar");
    await page.getByTestId("sheet-tab-1").click();
    await clickCell(page, "A1");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("=SUM('Sat\u0131\u015flar'!B2:B3)");
    await clickCell(page, "A2");
    await page.keyboard.type("=A1+");
    await page.keyboard.press("Enter");
    await expect(cell(page, "A2")).toHaveText("#ERROR!");
    await clickCell(page, "A2");
    await expect(page.getByTestId("sheet-status")).toContainText("Bu formülde bir hata var");

    await page.getByTestId("sheet-format").selectOption("ods");
    const { path, name } = await downloadResult(page, "hesap-tablosu.ods");
    expect(name).toBe("hesap-tablosu.ods");
    const ods = readOds(new Uint8Array(readFileSync(path)), { formulas: true });
    expect(ods.sheets.map((s) => s.name)).toEqual(["Sat\u0131\u015flar", "Sayfa2"]);
    expect(ods.sheets[0]!.rows).toEqual([
      ["\u00dcr\u00fcn", "Adet", ""],
      ["\u00c7ay", "3", "30"],
      ["Kahve", "4", "40"],
    ]);
    expect(ods.sheets[1]!.rows).toEqual([["7"], ["#ERROR!"]]);
    expect(ods.sheets.map((s) => s.formulas)).toEqual([[["", "", ""], ["", "", "=B2*10"], ["", "", "=B3*10"]], [["=SUM('Sat\u0131\u015flar'!B2:B3)"], [""]]]);
    // Opened again, the formulas still work.
    await page.getByTestId("file-input").setInputFiles(path);
    await expect(page.getByTestId("sheet-tab-1")).toHaveText("Sayfa2");
    await clickCell(page, "B2");
    await page.keyboard.type("5");
    await page.keyboard.press("Enter");
    await expect(cell(page, "C2")).toHaveText("50");
  });

  test("opens an old XLS file with its formulas and number formats", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "old.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from(xlsFile()) });
    await expect(page.getByTestId("sheet-opened")).toHaveText("old.xls opened: 2 sheet(s).");
    await expect(cell(page, "C1")).toHaveText("2x");
    await expect(cell(page, "D2")).toHaveText("50%");
    await expect(cell(page, "D3")).toHaveText("2024-03-01");
    await clickCell(page, "A1");
    await page.keyboard.type("5");
    await page.keyboard.press("Enter");
    await expect(cell(page, "B1")).toHaveText("50");
    await expect(cell(page, "C1")).toHaveText("5x");
    await clickCell(page, "B2");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("=A2*10");

    // Formatting is shown, and kept in a file saved as XLSX.
    await page.goto("/en/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "styled.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from(xlsStyledFile()) });
    await expect(page.getByTestId("sheet-opened")).toHaveText("styled.xls opened: 1 sheet(s).");
    await expect(cell(page, "A1")).toHaveCSS("color", "rgb(18, 52, 86)");
    await expect(page.getByTestId("sheet-merged-A1").first()).toHaveCSS("background-color", "rgb(255, 255, 153)");
    // The merged title reaches over the edge of the frozen column: its text goes on there, once for screen readers.
    await expect(page.getByTestId("sheet-across-tr-A1")).toHaveText("Title");
    await expect(page.getByRole("gridcell", { name: "A1 Title" })).toHaveCount(1);
    await expect(cell(page, "A3")).toHaveText("50.00%");
    const { path } = await downloadResult(page, "styled.xlsx");
    const all = { styles: true, merges: true, freeze: true, hidden: true };
    const [saved] = readXlsx(new Uint8Array(readFileSync(path)), all).sheets;
    const [opened] = readXls(xlsStyledFile(), all).sheets;
    expect(saved!.styles![0]![0]).toEqual(opened!.styles![0]![0]);
    expect(saved!.styles![2]![0]).toEqual(opened!.styles![2]![0]);
    expect([saved!.merges, saved!.freeze, saved!.hiddenRows, saved!.hiddenCols]).toEqual([opened!.merges, opened!.freeze, opened!.hiddenRows, opened!.hiddenCols]);
    // Saved as XLS too, with the note.
    await page.getByTestId("sheet-format").selectOption("xls");
    const old = await downloadResult(page, "styled.xls");
    const [again] = readXls(new Uint8Array(readFileSync(old.path)), all).sheets;
    expect(again!.styles![0]).toEqual(opened!.styles![0]);
    expect(again!.styles![2]![0]).toEqual(opened!.styles![2]![0]);
    expect([again!.merges, again!.freeze, again!.hiddenRows, again!.widths]).toEqual([opened!.merges, opened!.freeze, opened!.hiddenRows, opened!.widths]);
  });

  test("sorts the rows around a cell by a column, keeping the header and row formulas, and undoes it", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await paste(page, "Fruit\tQty\tPrice\tTotal\npear\t3\t2\t=B2*C2\nApple\t10\t1\t=B3*C3\nfig\t\t9\t=B4*C4\nbanana\t7\t0.5\t=B5*C5");
    await clickCell(page, "D6");
    await page.keyboard.type("=SUM(D2:D5)");
    await page.keyboard.press("Enter");
    await expect(cell(page, "D6")).toHaveText("19.5");

    // One cell selected: the block of data around it is sorted, and its first row is taken as titles.
    await clickCell(page, "B3");
    await page.getByTestId("sheet-sort-open").click();
    await expect(page.getByTestId("sheet-sort-range")).toHaveText("Sort rows of A1:D6");
    await expect(page.getByTestId("sheet-sort-key")).toBeFocused();
    await expect(page.getByTestId("sheet-sort-header")).toBeChecked();
    await expect(page.getByTestId("sheet-sort-key").locator("option:checked")).toHaveText("Qty (B)");
    await page.getByTestId("sheet-sort-desc").click();
    await expect(page.getByTestId("sheet-sort")).toHaveCount(0);
    const columnA = async () => Promise.all(["A1", "A2", "A3", "A4", "A5"].map((n) => cell(page, n).textContent()));
    // Row 6 (the sum) was part of the block: its empty Qty cell goes last, like fig's.
    expect(await columnA()).toEqual(["Fruit", "Apple", "banana", "pear", "fig"]);
    await expect(cell(page, "D2")).toHaveText("10");
    await clickCell(page, "D2");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("=B2*C2");

    // A chosen range, sorted by text in another column, no header.
    await page.getByTestId("sheet-undo").click();
    expect(await columnA()).toEqual(["Fruit", "pear", "Apple", "fig", "banana"]);
    await clickCell(page, "A2");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByTestId("sheet-sort-open").click();
    await expect(page.getByTestId("sheet-sort-range")).toHaveText("Sort rows of A2:D5");
    await expect(page.getByTestId("sheet-sort-header")).not.toBeChecked();
    await page.getByTestId("sheet-sort-key").selectOption({ label: "Column A" });
    await page.getByTestId("sheet-sort-asc").click();
    expect(await columnA()).toEqual(["Fruit", "Apple", "banana", "fig", "pear"]);
    await expect(cell(page, "D6")).toHaveText("19.5");
    // By two columns, each in its own order.
    await page.getByTestId("sheet-undo").click();
    await clickCell(page, "B3");
    await page.keyboard.type("3");
    await page.keyboard.press("Enter");
    await clickCell(page, "B3");
    await page.getByTestId("sheet-sort-open").click();
    await page.getByTestId("sheet-sort-add").click();
    await expect(page.getByTestId("sheet-sort-key-2")).toHaveValue("0");
    await expect(page.getByTestId("sheet-sort-asc")).toHaveCount(0);
    await page.getByTestId("sheet-sort-order-1").selectOption("desc");
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByTestId("sheet-sort-go").click();
    expect(await columnA()).toEqual(["Fruit", "banana", "Apple", "pear", "fig"]);
    await clickCell(page, "B3");
    await page.getByTestId("sheet-sort-open").click();
    await page.getByTestId("sheet-sort-add").click();
    await page.getByTestId("sheet-sort-remove-1").click();
    await expect(page.getByTestId("sheet-sort-key")).toHaveValue("0");
    await page.getByTestId("sheet-sort-cancel").click();
    // Escape closes the panel without sorting.
    await page.getByTestId("sheet-sort-open").click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sheet-sort")).toHaveCount(0);
    await expect(page.getByTestId("sheet-grid")).toBeFocused();
  });

  test("finds and replaces in the sheet, formulas included, with Ctrl+F and Ctrl+H", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await paste(page, "Apple pie\tapple\nPineapple\t=LEN(A1)\nAPPLE\tpear");
    await clickCell(page, "B3");
    await page.keyboard.press("ControlOrMeta+f");
    const query = page.getByTestId("sheet-find-query");
    await expect(query).toBeFocused();
    await query.fill("apple");
    await expect(page.getByTestId("sheet-find-status")).toHaveText("– of 4");
    // Enter goes to the next match after the selected cell, wrapping to the top; Shift+Enter goes back.
    await query.press("Enter");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1");
    await expect(page.getByTestId("sheet-find-status")).toHaveText("1 of 4");
    await query.press("Enter");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("B1");
    await query.press("Shift+Enter");
    await query.press("Shift+Enter");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A3");
    await page.getByTestId("sheet-find-case").check();
    await expect(page.getByTestId("sheet-find-status")).toHaveText("– of 2");
    await page.getByTestId("sheet-find-whole").check();
    await expect(page.getByTestId("sheet-find-status")).toHaveText("– of 1");
    await query.fill("LEN");
    await page.getByTestId("sheet-find-case").uncheck();
    await page.getByTestId("sheet-find-whole").uncheck();
    await expect(page.getByTestId("sheet-find-status")).toHaveText("– of 1");
    await query.fill("kiwi");
    await expect(page.getByTestId("sheet-find-status")).toHaveText("No matches");
    await query.press("Escape");
    await expect(page.getByTestId("sheet-find")).toHaveCount(0);
    await expect(page.getByTestId("sheet-grid")).toBeFocused();

    // Ctrl+H opens it with Replace: one cell, then all the rest in one step of undo.
    await page.keyboard.press("ControlOrMeta+h");
    await query.fill("apple");
    await page.getByTestId("sheet-replace-with").fill("plum");
    await page.getByTestId("sheet-find-next").click();
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1");
    await page.getByTestId("sheet-replace").click();
    await expect(cell(page, "A1")).toHaveText("plum pie");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("B1");
    await expect(cell(page, "B2")).toHaveText("8");
    await page.getByTestId("sheet-replace-all").click();
    await expect(page.getByTestId("sheet-find-status")).toHaveText("Replaced in 3 cells");
    for (const [name, text] of [["A1", "plum pie"], ["B1", "plum"], ["A2", "Pineplum"], ["A3", "plum"], ["B3", "pear"]]) await expect(cell(page, name!)).toHaveText(text!);
    await page.getByTestId("sheet-find-close").click();
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "A2")).toHaveText("Pineapple");
    await expect(cell(page, "A1")).toHaveText("plum pie");
  });

  test("changes column widths by dragging, from the Width panel and to fit the text, keeping them in files", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    // An XLSX with widths opens with them (B has none set, so the writer fitted it to "London").
    const xlsx = writeXlsx([{ name: "Sheet1", rows: [["Name", "City", "Note"], ["Ada Lovelace", "London", "x"]], widths: [25, 0, 10] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "people.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A1")).toHaveText("Name");
    const width = async (name: string) => Math.round((await cell(page, name).boundingBox())!.width);
    expect(await width("A1")).toBe(175);
    expect(await width("B1")).toBe(56);
    expect(await width("C1")).toBe(70);

    // Dragging the edge of a column's letter, then undo.
    await page.getByTestId("sheet-resize-A").scrollIntoViewIfNeeded();
    const handle = (await page.getByTestId("sheet-resize-A").boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2 + 35, handle.y + handle.height / 2, { steps: 4 });
    await page.mouse.up();
    expect(await width("A1")).toBe(210);
    await page.getByTestId("sheet-undo").click();
    expect(await width("A1")).toBe(175);

    // An exact width from the panel, checked first.
    await cell(page, "B1").click();
    await page.getByTestId("sheet-width-open").click();
    await expect(page.getByTestId("sheet-width-cols")).toHaveText("Width of B (characters)");
    const input = page.getByTestId("sheet-width-input");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("8");
    await input.fill("0");
    await input.press("Enter");
    await expect(page.getByTestId("sheet-width-error")).toHaveText("Enter a width from 0.5 to 255.");
    await input.fill("30");
    await input.press("Enter");
    await expect(page.getByTestId("sheet-width")).toHaveCount(0);
    await expect(page.getByTestId("sheet-grid")).toBeFocused();
    expect(await width("B1")).toBe(210);

    // Double-clicking the edge fits the column to its text; Default width puts the editor's back.
    await clickCell(page, "C1");
    await page.getByTestId("sheet-resize-C").dblclick();
    const fitted = await width("C1");
    expect(fitted).toBeGreaterThan(30);
    expect(fitted).toBeLessThan(70);
    await cell(page, "C1").click();
    await page.getByTestId("sheet-width-open").click();
    await page.getByTestId("sheet-width-default").click();
    expect(await width("C1")).toBe(112);

    // Several selected columns change together.
    await cell(page, "A1").click();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByTestId("sheet-width-open").click();
    await expect(page.getByTestId("sheet-width-cols")).toHaveText("Width of A:C (characters)");
    await page.getByTestId("sheet-width-input").fill("12");
    await page.getByTestId("sheet-width-apply").click();
    for (const name of ["A1", "B1", "C1"]) expect(await width(name)).toBe(84);
    // Dragging changes only the column dragged, whatever is selected.
    await page.getByTestId("sheet-grid").evaluate((el) => el.scrollTo({ left: 0 }));
    await expect(page.locator('[data-col="A"]')).toBeInViewport();
    await page.getByTestId("sheet-resize-B").scrollIntoViewIfNeeded();
    const b = (await page.getByTestId("sheet-resize-B").boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 14, b.y + b.height / 2, { steps: 2 });
    await page.mouse.up();
    expect([await width("A1"), await width("B1"), await width("C1")]).toEqual([84, 98, 84]);

    const { path } = await downloadResult(page, "people.xlsx");
    expect(readXlsx(new Uint8Array(readFileSync(path)), { widths: true }).sheets[0]!.widths).toEqual([12, 14, 12]);
  });

  test("changes row heights by dragging and from the Height panel, keeping them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    // An XLSX with a taller first row opens with it, its text on the bottom line.
    const xlsx = writeXlsx([{ name: "Sheet1", rows: [["Name", "City"], ["Ada", "London"], ["Bob", "Paris"]], heights: [36] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "people.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A1")).toHaveText("Name");
    const height = async (name: string) => Math.round((await cell(page, name).boundingBox())!.height);
    const top = async (name: string) => Math.round((await cell(page, name).boundingBox())!.y);
    expect(await height("A1")).toBe(48);
    expect(await height("A2")).toBe(28);
    expect((await top("A2")) - (await top("A1"))).toBe(48);
    await expect(cell(page, "A1")).toHaveCSS("padding-top", "20px");

    // Dragging the bottom edge of a row's number, then undo.
    await page.getByTestId("sheet-row-resize-2").scrollIntoViewIfNeeded();
    const handle = (await page.getByTestId("sheet-row-resize-2").boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 12, { steps: 3 });
    await page.mouse.up();
    expect(await height("A2")).toBe(40);
    expect((await top("A3")) - (await top("A2"))).toBe(40);
    await page.getByTestId("sheet-undo").click();
    expect(await height("A2")).toBe(28);

    // An exact height for the selected rows, checked first.
    await clickCell(page, "A2");
    await page.keyboard.press("Shift+ArrowDown");
    await page.getByTestId("sheet-height-open").click();
    await expect(page.getByTestId("sheet-height-rows")).toHaveText("Height of rows 2 to 3 (points)");
    const input = page.getByTestId("sheet-height-input");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("21");
    await input.fill("0");
    await input.press("Enter");
    await expect(page.getByTestId("sheet-height-error")).toHaveText("Enter a height from 1 to 409.");
    await input.fill("30");
    await input.press("Enter");
    await expect(page.getByTestId("sheet-height")).toHaveCount(0);
    await expect(page.getByTestId("sheet-grid")).toBeFocused();
    expect([await height("A2"), await height("B3")]).toEqual([40, 40]);
    // Clicking finds cells below taller rows.
    await clickCell(page, "B3");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("B3");

    let { path } = await downloadResult(page, "people.xlsx");
    expect(readXlsx(new Uint8Array(readFileSync(path)), { heights: true }).sheets[0]!.heights).toEqual([36, 30, 30]);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "people.ods"));
    expect(readOds(new Uint8Array(readFileSync(path)), { heights: true }).sheets[0]!.heights).toEqual([36, 30, 30]);

    // Double-clicking the edge puts back the editor's own height.
    await page.getByTestId("sheet-row-resize-3").dblclick();
    expect(await height("A3")).toBe(28);
  });

  test("wraps text and aligns it vertically, growing rows to fit, and keeps it in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await page.keyboard.type("A long note that wraps onto several lines in its cell");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Top");
    await page.keyboard.press("Enter");
    const height = async (name: string) => Math.round((await cell(page, name).boundingBox())!.height);
    expect(await height("A1")).toBe(28);

    // Wrapping the text grows its row, in one step of undo.
    await clickCell(page, "A1");
    await page.getByTestId("sheet-wrap").click();
    await expect(page.getByTestId("sheet-wrap")).toHaveAttribute("aria-pressed", "true");
    await expect(cell(page, "A1")).toHaveCSS("white-space", "pre-wrap");
    const grown = await height("A1");
    expect(grown).toBeGreaterThanOrEqual(68);
    expect((grown - 8) % 20).toBe(0);
    await page.getByTestId("sheet-undo").click();
    expect(await height("A1")).toBe(28);
    await expect(page.getByTestId("sheet-wrap")).toHaveAttribute("aria-pressed", "false");
    await page.getByTestId("sheet-redo").click();
    expect(await height("A1")).toBe(grown);

    // Text at the top of the taller row; bottom is the default.
    await clickCell(page, "B1");
    await expect(page.getByTestId("sheet-valign-bottom")).toHaveAttribute("aria-pressed", "true");
    await expect(cell(page, "B1")).toHaveCSS("padding-top", `${grown - 28}px`);
    await page.getByTestId("sheet-valign-top").click();
    await expect(page.getByTestId("sheet-valign-top")).toHaveAttribute("aria-pressed", "true");
    await expect(cell(page, "B1")).toHaveCSS("padding-top", "0px");

    // A row dragged taller fits its wrapped text again with a double-click.
    await page.getByTestId("sheet-row-resize-1").scrollIntoViewIfNeeded();
    const handle = (await page.getByTestId("sheet-row-resize-1").boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 30, { steps: 3 });
    await page.mouse.up();
    expect(await height("A1")).toBe(grown + 30);
    await page.getByTestId("sheet-row-resize-1").dblclick();
    expect(await height("A1")).toBe(grown);

    let { path } = await downloadResult(page, "spreadsheet.xlsx");
    let saved = readXlsx(new Uint8Array(readFileSync(path)), { styles: true, heights: true }).sheets[0]!;
    expect(saved.styles?.[0]).toEqual([{ wrap: true }, { valign: "top" }]);
    expect(saved.heights).toEqual([grown * 0.75]);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "spreadsheet.ods"));
    saved = readOds(new Uint8Array(readFileSync(path)), { styles: true, heights: true }).sheets[0]!;
    expect(saved.styles?.[0]).toEqual([{ wrap: true }, { valign: "top" }]);
    expect(saved.heights).toEqual([grown * 0.75]);
  });

  test("freezes rows and columns, keeping them in view while the rest scrolls, and keeps them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    // Sixty rows of six columns: a header row and a name column.
    await paste(page, ["Name\tJan\tFeb\tMar\tApr\tMay", ...Array.from({ length: 59 }, (_, i) => `P${i + 1}\t${i}\t${i + 1}\t${i + 2}\t${i + 3}\t${i + 4}`)].join("\n"));
    // The pasted range is selected and scrolled to its far corner.
    await expect(cell(page, "F60")).toHaveText("62");
    await clickCell(page, "B2");
    await page.getByTestId("sheet-freeze").selectOption("panes");
    await expect(page.getByTestId("sheet-frozen-rows")).toBeVisible();
    await expect(page.getByTestId("sheet-frozen-cols")).toBeAttached();
    await expect(page.getByTestId("sheet-freeze").locator("option").first()).toHaveText("Freeze (B2)");

    // Scrolled down and right, the header row, the name column and their numbers and letters stay put.
    const grid = page.getByTestId("sheet-grid");
    await grid.evaluate(async (el) => {
      el.scrollTop = 600;
      el.scrollLeft = 300;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    const box = (await grid.boundingBox())!;
    const at = async (name: string) => (await cell(page, name).boundingBox())!;
    expect(Math.round((await at("A1")).x - box.x)).toBe(0);
    expect(Math.round((await at("A1")).y - box.y)).toBe(0);
    // The header row scrolls sideways with its columns, the name column up and down with its rows.
    expect(Math.round((await at("E1")).y - box.y)).toBe(0);
    expect(Math.round((await at("E1")).x - box.x)).toBe(4 * 112 - 300);
    expect(Math.round((await at("A30")).x - box.x)).toBe(0);
    expect(Math.round((await at("A30")).y - box.y)).toBe(29 * 28 - 600);
    const rowHead = (await page.locator('[data-row="1"]').boundingBox())!;
    expect(Math.round(rowHead.y - box.y)).toBe(0);
    const colHead = (await page.locator('[data-col="A"]').boundingBox())!;
    expect(Math.round(colHead.x - box.x)).toBe(0);

    // Clicks in the frozen bands find their cells without the scroll.
    await grid.click({ position: { x: 40, y: 14 } });
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1");
    await grid.click({ position: { x: 112 + 10, y: 14 } });
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("D1");
    await grid.click({ position: { x: 40, y: 28 + 10 } });
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A23");
    // Moving down from a frozen row goes on into the rows under it, scrolled out from under the band.
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A2");
    await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBe(0);

    let { path } = await downloadResult(page, "spreadsheet.xlsx");
    expect(readXlsx(new Uint8Array(readFileSync(path)), { freeze: true }).sheets[0]!.freeze).toEqual({ rows: 1, cols: 1 });
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "spreadsheet.ods"));
    expect(readOds(new Uint8Array(readFileSync(path)), { freeze: true }).sheets[0]!.freeze).toEqual({ rows: 1, cols: 1 });

    // Unfrozen, then just the top row.
    await page.getByTestId("sheet-freeze").selectOption("none");
    await expect(page.getByTestId("sheet-frozen-rows")).toHaveCount(0);
    await page.getByTestId("sheet-freeze").selectOption("row");
    await expect(page.getByTestId("sheet-frozen-rows")).toBeVisible();
    await expect(page.getByTestId("sheet-frozen-cols")).toHaveCount(0);

    // A file's frozen panes are kept when it opens.
    const xlsx = writeXlsx([{ name: "Sheet1", rows: [["a"], ["b"], ["c"]], freeze: { rows: 2, cols: 0 } }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "frozen.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A1")).toHaveText("a");
    await expect(page.getByTestId("sheet-frozen-rows")).toHaveCSS("height", "56px");
    await expect(page.getByTestId("sheet-frozen-cols")).toHaveCount(0);
  });

  test("sets text sizes and fonts from the toolbar, growing rows for larger text, and keeps them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await page.keyboard.type("Big title");
    await page.keyboard.press("Enter");
    await clickCell(page, "A1");
    const height = async (name: string) => Math.round((await cell(page, name).boundingBox())!.height);
    expect(await height("A1")).toBe(28);

    // 24 points are 32 pixels, and the row grows to fit them, in one step of undo.
    await page.getByTestId("sheet-font-size").selectOption("24");
    await expect(cell(page, "A1")).toHaveCSS("font-size", "32px");
    await expect(page.getByTestId("sheet-font-size")).toHaveValue("24");
    expect(await height("A1")).toBe(46);
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "A1")).toHaveCSS("font-size", "14px");
    expect(await height("A1")).toBe(28);
    await page.getByTestId("sheet-redo").click();
    expect(await height("A1")).toBe(46);
    await page.getByTestId("sheet-font").selectOption("Georgia");
    await expect(cell(page, "A1")).toHaveCSS("font-family", /^"?Georgia"?, /);

    let { path } = await downloadResult(page, "spreadsheet.xlsx");
    let saved = readXlsx(new Uint8Array(readFileSync(path)), { styles: true, heights: true }).sheets[0]!;
    expect(saved.styles).toEqual([[{ size: 24, font: "Georgia" }]]);
    expect(saved.heights).toEqual([34.5]);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "spreadsheet.ods"));
    saved = readOds(new Uint8Array(readFileSync(path)), { styles: true, heights: true }).sheets[0]!;
    expect(saved.styles).toEqual([[{ size: 24, font: "Georgia" }]]);
    expect(saved.heights).toEqual([34.5]);

    // Back to the default size the row keeps its height until it is fitted again.
    await page.getByTestId("sheet-font-size").selectOption("");
    await expect(cell(page, "A1")).toHaveCSS("font-size", "14px");
    expect(await height("A1")).toBe(46);
    await page.getByTestId("sheet-row-resize-1").dblclick();
    expect(await height("A1")).toBe(28);

    // A file's sizes and fonts show, and the menus offer a size and font they don't list.
    const xlsx = writeXlsx([{ name: "Sheet1", rows: [["a", "b"]], styles: [[{ size: 13 }, { font: "Tahoma" }]] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "fonts.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A1")).toHaveCSS("font-size", `${Math.round((13 * 4) / 3)}px`);
    await clickCell(page, "A1");
    await expect(page.getByTestId("sheet-font-size")).toHaveValue("13");
    await clickCell(page, "B1");
    await expect(page.getByTestId("sheet-font")).toHaveValue("Tahoma");
  });

  test("spills long text over the empty cells beside it, as Excel does, by its alignment", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const box = async (name: string) => (await cell(page, name).boundingBox())!;
    const column = async (letter: string) => (await page.locator(`[data-col="${letter}"]`).boundingBox())!;
    await clickCell(page, "A1");
    await page.keyboard.type("A long heading that runs on and on");
    await page.keyboard.press("Enter");
    // Left-aligned text runs on to the right, over B1 and beyond.
    expect(Math.round((await box("A1")).width)).toBeGreaterThan(224);
    expect(Math.round((await box("A1")).x)).toBe(Math.round((await column("A")).x));

    // A cell with content stops it; emptied again, the text runs on again.
    await clickCell(page, "B1");
    await page.keyboard.type("x");
    await page.keyboard.press("Enter");
    expect(Math.round((await box("A1")).width)).toBe(112);
    await clickCell(page, "B1");
    await page.keyboard.press("Delete");
    await expect.poll(async () => Math.round((await box("A1")).width)).toBeGreaterThan(224);

    // Right-aligned text runs on to the left.
    await clickCell(page, "D3");
    await page.keyboard.type("Right-aligned long text here");
    await page.keyboard.press("Enter");
    await clickCell(page, "D3");
    await page.getByTestId("sheet-align-right").click();
    const right = await box("D3");
    expect(right.x).toBeLessThan((await column("D")).x - 20);
    expect(Math.round(right.x + right.width)).toBe(Math.round((await column("D")).x + 112));

    // Centred text runs on both ways, keeping its centre.
    await clickCell(page, "C5");
    await page.keyboard.type("Centred text that is rather long");
    await page.keyboard.press("Enter");
    await clickCell(page, "C5");
    await page.getByTestId("sheet-align-center").click();
    const centred = await box("C5");
    const col = await column("C");
    expect(centred.width).toBeGreaterThan(112);
    expect(Math.abs(centred.x + centred.width / 2 - (col.x + col.width / 2))).toBeLessThan(1);

    // Wrapped text stays in its cell.
    await clickCell(page, "A1");
    await page.getByTestId("sheet-wrap").click();
    expect(Math.round((await box("A1")).width)).toBe(112);
  });

  test("links cells to web pages and places in the workbook, opens them with Ctrl+click, and keeps them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    // Opening a web link is recorded instead of opening a tab.
    await page.evaluate(() => {
      const w = window as unknown as { opened: string[] };
      w.opened = [];
      window.open = ((url?: string | URL) => {
        w.opened.push(String(url));
        return null;
      }) as typeof window.open;
    });
    const opened = () => page.evaluate(() => (window as unknown as { opened: string[] }).opened);
    await clickCell(page, "A1");
    await paste(page, "Site\tJump\n1\t2\n3\t4\tend");
    await clickCell(page, "A1");
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByTestId("sheet-link")).toBeVisible();
    // The grid's Ctrl+K isn't the site's search shortcut.
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await expect(page.getByTestId("sheet-link-address")).toBeFocused();
    await page.getByTestId("sheet-link-address").fill("tulyra.example/docs");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("sheet-link")).toHaveCount(0);
    await expect(cell(page, "A1")).toHaveAttribute("data-link", "https://tulyra.example/docs");
    await expect(cell(page, "A1")).toHaveAttribute("title", /https:\/\/tulyra\.example\/docs/);
    expect(await cell(page, "A1").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");

    // A place in the workbook; text that isn't a link is refused.
    await clickCell(page, "B1");
    await page.getByTestId("sheet-link-open-panel").click();
    await page.getByTestId("sheet-link-address").fill("not a link");
    await page.getByTestId("sheet-link-apply").click();
    await expect(page.getByTestId("sheet-link-error")).toBeVisible();
    await page.getByTestId("sheet-link-address").fill("#Sheet1!C3");
    await page.getByTestId("sheet-link-apply").click();
    await expect(cell(page, "B1")).toHaveAttribute("data-link", "#Sheet1!C3");

    // Ctrl+click opens a web link in a new tab and selects a place.
    await cell(page, "A1").click({ modifiers: ["ControlOrMeta"] });
    expect(await opened()).toEqual(["https://tulyra.example/docs"]);
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("B1");
    await cell(page, "B1").click({ modifiers: ["ControlOrMeta"] });
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("C3");
    await clickCell(page, "A1");
    await page.getByTestId("sheet-link-open-panel").click();
    await expect(page.getByTestId("sheet-link-address")).toHaveValue("https://tulyra.example/docs");
    await page.getByTestId("sheet-link-go").click();
    expect(await opened()).toEqual(["https://tulyra.example/docs", "https://tulyra.example/docs"]);
    await page.getByTestId("sheet-link-close").click();

    let { path } = await downloadResult(page, "spreadsheet.xlsx");
    let saved = readXlsx(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!;
    expect([saved.styles?.[0]?.[0]?.link, saved.styles?.[0]?.[1]?.link]).toEqual(["https://tulyra.example/docs", "#Sheet1!C3"]);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "spreadsheet.ods"));
    saved = readOds(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!;
    expect([saved.styles?.[0]?.[0]?.link, saved.styles?.[0]?.[1]?.link]).toEqual(["https://tulyra.example/docs", "#Sheet1!C3"]);

    // Remove link takes it away.
    await clickCell(page, "A1");
    await page.getByTestId("sheet-link-open-panel").click();
    await page.getByTestId("sheet-link-remove").click();
    await expect(cell(page, "A1")).not.toHaveAttribute("data-link");
    expect(await cell(page, "A1").evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("none");

    // A "/" typed into a cell is the cell's, not the search's.
    await clickCell(page, "D1");
    await page.keyboard.press("/");
    await expect(page.getByTestId("sheet-cell-input")).toHaveValue("/");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // A file's links open with it; unsafe ones are dropped.
    const xlsx = writeXlsx([{ name: "Sheet1", rows: [["Docs", "Bad"]], styles: [[{ link: "https://tulyra.example/" }, { link: "javascript:alert(1)" }]] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "links.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A1")).toHaveAttribute("data-link", "https://tulyra.example/");
    await expect(cell(page, "B1")).toHaveText("Bad");
    await expect(cell(page, "B1")).not.toHaveAttribute("data-link");
  });

  test("hides rows and columns and shows them again, stepping over them with the keys, and keeps them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await paste(page, "a\tb\tc\n1\t2\t3\n4\t5\t6\n7\t8\t9");
    await clickCell(page, "A2");
    await page.keyboard.press("Shift+ArrowDown");
    await page.getByTestId("sheet-hide").selectOption("rows");
    await expect(page.locator('[data-row="2"]')).toHaveCount(0);
    await expect(page.locator('[data-row="3"]')).toHaveCount(0);
    await expect(cell(page, "A2")).toHaveCount(0);
    await expect(page.getByTestId("sheet-hidden-rows-2")).toBeAttached();
    // The selection moves to the next row shown, which now sits right under row 1.
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A4");
    expect(Math.round((await cell(page, "A4").boundingBox())!.y - (await cell(page, "A1").boundingBox())!.y)).toBe(28);
    await page.keyboard.press("ArrowUp");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A4");

    // A hidden column is stepped over too.
    await clickCell(page, "B1");
    await page.getByTestId("sheet-hide").selectOption("cols");
    await expect(page.locator('[data-col="B"]')).toHaveCount(0);
    await expect(page.getByTestId("sheet-hidden-cols-B")).toBeAttached();
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("C1");
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1");
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("C1");

    let { path } = await downloadResult(page, "spreadsheet.xlsx");
    let saved = readXlsx(new Uint8Array(readFileSync(path)), { hidden: true }).sheets[0]!;
    expect([saved.hiddenRows, saved.hiddenCols]).toEqual([[1, 2], [1]]);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "spreadsheet.ods"));
    saved = readOds(new Uint8Array(readFileSync(path)), { hidden: true }).sheets[0]!;
    expect([saved.hiddenRows, saved.hiddenCols]).toEqual([[1, 2], [1]]);

    // A double-click on the mark shows the rows again; the menu shows all the rest.
    await page.getByTestId("sheet-hidden-rows-2").dblclick();
    await expect(cell(page, "A2")).toHaveText("1");
    await expect(page.getByTestId("sheet-hidden-rows-2")).toHaveCount(0);
    await page.getByTestId("sheet-hide").selectOption("show-all");
    await expect(page.locator('[data-col="B"]')).toBeAttached();
    await expect(page.getByTestId("sheet-hidden-cols-B")).toHaveCount(0);

    // A file's hidden rows stay hidden when it opens.
    const xlsx = writeXlsx([{ name: "Sheet1", rows: [["a"], ["b"], ["c"]], hiddenRows: [1] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "hidden.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A3")).toHaveText("c");
    await expect(cell(page, "A2")).toHaveCount(0);
    await expect(page.getByTestId("sheet-hidden-rows-2")).toBeAttached();
  });

  test("formats cells: bold, italic and the rest from buttons and keys, colours, fills and alignment, kept in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    // An XLSX with formatting opens with it.
    const xlsx = writeXlsx(
      [
        {
          name: "Sheet1",
          rows: [
            ["Item", "Qty"],
            ["Tea", "3"],
            ["Coffee", "10"],
          ],
          styles: [[{ fill: "FFFF00" }], [undefined, { color: "C00000" }]],
        },
      ],
      { numbers: true, header: false },
    );
    await page.getByTestId("file-input").setInputFiles({ name: "stock.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A1")).toHaveText("Item");
    await expect(cell(page, "B2")).toHaveCSS("color", "rgb(192, 0, 0)");
    await clickCell(page, "A1");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.getByTestId("sheet-bold")).toHaveAttribute("aria-pressed", "false");
    await page.keyboard.press("Control+b");
    await expect(page.getByTestId("sheet-bold")).toHaveAttribute("aria-pressed", "true");
    await expect(cell(page, "B1")).toHaveCSS("font-weight", "700");
    await page.getByTestId("sheet-fill-open").click();
    await page.getByTestId("sheet-swatch-DDEBF7").click();
    await expect(page.getByTestId("sheet-color-panel")).toBeHidden();
    await page.getByTestId("sheet-align-center").click();
    await expect(page.getByTestId("sheet-align-center")).toHaveAttribute("aria-pressed", "true");
    await expect(cell(page, "B1")).toHaveCSS("text-align", "center");
    await clickCell(page, "A3");
    await page.getByTestId("sheet-italic").click();
    await page.getByTestId("sheet-underline").click();
    await page.getByTestId("sheet-strike").click();
    await expect(cell(page, "A3")).toHaveCSS("font-style", "italic");
    await expect(cell(page, "A3")).toHaveCSS("text-decoration-line", "underline line-through");
    await page.getByTestId("sheet-color-open").click();
    await page.getByTestId("sheet-color-custom").fill("#1f4e79");
    await expect(cell(page, "A3")).toHaveCSS("color", "rgb(31, 78, 121)");
    // Formatting moves with its row when rows are inserted above it, and undo takes it back.
    await clickCell(page, "A1");
    await page.getByTestId("sheet-insert-rows").click();
    await expect(cell(page, "A4")).toHaveCSS("font-style", "italic");
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "A3")).toHaveCSS("font-style", "italic");
    // Clearing formatting on B2 takes its colour away.
    await clickCell(page, "B2");
    await page.getByTestId("sheet-clear-format").click();
    await expect(cell(page, "B2")).not.toHaveCSS("color", "rgb(192, 0, 0)");

    const look = [
      [
        { bold: true, fill: "DDEBF7", align: "center" },
        { bold: true, fill: "DDEBF7", align: "center" },
      ],
      [],
      [{ italic: true, underline: true, strike: true, color: "1F4E79" }],
    ];
    let { path } = await downloadResult(page, "stock.xlsx");
    expect(readXlsx(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!.styles).toEqual(look);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "stock.ods"));
    expect(readOds(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!.styles).toEqual(look);
    // The cells are white paper in the dark theme too.
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await expect(page.getByTestId("sheet-grid")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  });

  test("shows numbers in their formats, changes formats and decimal places, and keeps them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const xlsx = writeXlsx([{ name: "Sheet1", rows: [["Share", "Sales"], ["0.256", "15300"]], styles: [[], [{ numFmt: "0.00%" }, { numFmt: '#,##0,"K"' }]] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "sales.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A2")).toHaveText("25.60%");
    await expect(cell(page, "B2")).toHaveText("15K");
    // The formula bar shows the number itself; a format the menu doesn't list shows as custom.
    await clickCell(page, "B2");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("15300");
    await expect(page.getByTestId("sheet-numfmt")).toHaveValue('#,##0,"K"');
    await expect(page.getByTestId("sheet-numfmt").locator("option:checked")).toHaveText('Custom: #,##0,"K"');

    await clickCell(page, "C1");
    await page.keyboard.type("1234.5");
    await page.keyboard.press("Enter");
    await clickCell(page, "C1");
    await page.getByTestId("sheet-numfmt").selectOption("#,##0.00");
    await expect(cell(page, "C1")).toHaveText("1,234.50");
    await page.getByTestId("sheet-more-decimals").click();
    await expect(cell(page, "C1")).toHaveText("1,234.500");
    await page.getByTestId("sheet-fewer-decimals").click();
    await page.getByTestId("sheet-fewer-decimals").click();
    await expect(cell(page, "C1")).toHaveText("1,234.5");
    // A cell in General starts from the decimals its number shows.
    await clickCell(page, "D1");
    await page.keyboard.type("4.5");
    await page.keyboard.press("Enter");
    await clickCell(page, "D1");
    await page.getByTestId("sheet-more-decimals").click();
    await expect(cell(page, "D1")).toHaveText("4.50");
    await page.getByTestId("sheet-numfmt").selectOption('"$"#,##0.00');
    await expect(cell(page, "D1")).toHaveText("$4.50");
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "D1")).toHaveText("4.50");
    await page.getByTestId("sheet-numfmt").selectOption("");
    await expect(cell(page, "D1")).toHaveText("4.5");

    const codes = (styles: ({ numFmt?: string } | undefined)[][] | undefined) => styles?.map((row) => row.map((st) => st?.numFmt));
    let { path } = await downloadResult(page, "sales.xlsx");
    expect(codes(readXlsx(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!.styles)).toEqual([
      [undefined, undefined, "#,##0.0"],
      ["0.00%", '#,##0,"K"'],
    ]);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "sales.ods"));
    expect(codes(readOds(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!.styles)).toEqual([
      [undefined, undefined, "#,##0.0"],
      ["0.00%", '#,##0,"K"'],
    ]);
  });

  test("shows dates and times in their formats, month names in the page's language, and keeps them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await page.keyboard.type("2024-03-01");
    await page.keyboard.press("Tab");
    await page.keyboard.type("14:30:00");
    await page.keyboard.press("Tab");
    await page.keyboard.type("=A1+1");
    await page.keyboard.press("Enter");
    await expect(cell(page, "C1")).toHaveText("45353");

    await clickCell(page, "A1");
    await page.getByTestId("sheet-numfmt").selectOption("d mmmm yyyy");
    await expect(cell(page, "A1")).toHaveText("1 March 2024");
    await expect(page.getByTestId("sheet-formula")).toHaveValue("2024-03-01");
    // Decimal places don't change a date.
    await page.getByTestId("sheet-more-decimals").click();
    await expect(cell(page, "A1")).toHaveText("1 March 2024");
    await clickCell(page, "B1");
    await page.getByTestId("sheet-numfmt").selectOption("h:mm AM/PM");
    await expect(cell(page, "B1")).toHaveText("2:30 PM");
    await clickCell(page, "C1");
    await page.getByTestId("sheet-numfmt").selectOption("dd.mm.yyyy");
    await expect(cell(page, "C1")).toHaveText("02.03.2024");

    const codes = (styles: ({ numFmt?: string } | undefined)[][] | undefined) => styles?.map((row) => row.map((st) => st?.numFmt));
    let { path } = await downloadResult(page, "dates.xlsx");
    const xlsx = readXlsx(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!;
    expect(xlsx.rows).toEqual([["2024-03-01", "14:30:00", "2024-03-02"]]);
    expect(codes(xlsx.styles)).toEqual([["d mmmm yyyy", "h:mm AM/PM", "dd.mm.yyyy"]]);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "dates.ods"));
    expect(codes(readOds(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!.styles)).toEqual([["d mmmm yyyy", "h:mm AM/PM", "dd.mm.yyyy"]]);

    // Opened in Turkish, the month is named in Turkish.
    await page.goto("/tr/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles(path);
    await expect(cell(page, "A1")).toHaveText("1 Mart 2024");
    await expect(cell(page, "B1")).toHaveText("2:30 PM");
  });

  test("merges cells keeping the top-left value, steps over them as Excel does, and keeps them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const xlsx = writeXlsx([{ name: "Sheet1", rows: [["Report", "", ""], ["Item", "Q1", "Q2"], ["Tea", "4", "5"], ["Coffee", "7", "8"]], merges: [{ top: 0, left: 0, bottom: 0, right: 2 }] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "report.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(xlsx) });
    await expect(cell(page, "A1")).toHaveAttribute("aria-colspan", "3");
    await expect(cell(page, "B1")).toHaveCount(0);
    const a1 = (await cell(page, "A1").boundingBox())!;
    const a2 = (await cell(page, "A2").boundingBox())!;
    expect(Math.abs(a1.width - a2.width * 3)).toBeLessThan(2);

    // A click inside a merged cell selects it, arrow keys step over it, and a selection grows over it.
    await clickCell(page, "B1");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1");
    await expect(page.getByTestId("sheet-merge")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("D1");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1");
    await page.keyboard.press("Shift+ArrowDown");
    await expect(page.getByTestId("sheet-namebox")).toHaveValue("A1:C2");

    // Merging keeps the top-left value, centred; undo brings the others back.
    await clickCell(page, "B3");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByTestId("sheet-merge").click();
    await expect(cell(page, "B3")).toHaveAttribute("aria-rowspan", "2");
    await expect(cell(page, "B3")).toHaveText("4");
    await expect(cell(page, "B3")).toHaveCSS("text-align", "center");
    await expect(cell(page, "C4")).toHaveCount(0);
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "C4")).toHaveText("8");
    await page.getByTestId("sheet-redo").click();
    await expect(cell(page, "C4")).toHaveCount(0);

    // Rows with merged cells can't be sorted.
    await clickCell(page, "A2");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByTestId("sheet-sort-open").click();
    await expect(page.getByTestId("sheet-sort-merged")).toBeVisible();
    await expect(page.getByTestId("sheet-sort-asc")).toBeDisabled();
    await page.getByTestId("sheet-sort-cancel").click();

    // Inserted rows move the merged cells with them.
    await clickCell(page, "A1");
    await page.getByTestId("sheet-insert-rows").click();
    await expect(cell(page, "A2")).toHaveAttribute("aria-colspan", "3");
    await expect(cell(page, "A2")).toHaveText("Report");

    const ranges = (sheet: { merges?: MergedRange[] }) => sheet.merges?.map(rangeRef);
    let { path } = await downloadResult(page, "merged.xlsx");
    expect(ranges(readXlsx(new Uint8Array(readFileSync(path)), { merges: true }).sheets[0]!)).toEqual(["A2:C2", "B4:C5"]);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "merged.ods"));
    expect(ranges(readOds(new Uint8Array(readFileSync(path)), { merges: true }).sheets[0]!)).toEqual(["A2:C2", "B4:C5"]);

    // A merged cell split again.
    await clickCell(page, "C2");
    await page.getByTestId("sheet-merge").click();
    await expect(cell(page, "A2")).not.toHaveAttribute("aria-colspan");
    await expect(page.getByTestId("sheet-merge")).toHaveAttribute("aria-pressed", "false");
  });

  test("draws borders from the borders panel in a line and colour, and keeps them in XLSX and ODS", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await paste(page, "Item\tQty\nTea\t4\nCoffee\t7");
    // The pasted cells stay selected: start again from the first one.
    await clickCell(page, "A1");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByTestId("sheet-border-open").click();
    await page.getByTestId("sheet-border-all").click();
    await expect(page.getByTestId("sheet-border-panel")).toHaveCount(0);
    await expect(page.locator('[data-edge="B3-borderRight"]')).toHaveCSS("border-left-width", "1px");

    // A medium blue line under the header row.
    await clickCell(page, "A1");
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByTestId("sheet-border-open").click();
    await page.getByTestId("sheet-border-line").selectOption("medium");
    await page.getByTestId("sheet-border-color").selectOption("0070C0");
    await page.getByTestId("sheet-border-bottom").click();
    const under = page.locator('[data-edge="B1-borderBottom"]');
    await expect(under).toHaveCSS("border-top-width", "2px");
    await expect(under).toHaveCSS("border-top-color", "rgb(0, 112, 192)");

    // No border takes the cell's own lines away; Ctrl+Z brings them back.
    await clickCell(page, "B3");
    await page.getByTestId("sheet-border-open").click();
    await page.getByTestId("sheet-border-none").click();
    await expect(page.locator('[data-edge="B3-borderRight"]')).toHaveCount(0);
    await page.getByTestId("sheet-undo").click();
    await expect(page.locator('[data-edge="B3-borderRight"]')).toHaveCount(1);

    const thin = { borderTop: "thin", borderBottom: "thin", borderLeft: "thin", borderRight: "thin" };
    const header = { ...thin, borderBottom: "medium 0070C0" };
    const expected = [[header, header], [thin, thin], [thin, thin]];
    let { path } = await downloadResult(page, "borders.xlsx");
    expect(readXlsx(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!.styles).toEqual(expected);
    await page.getByTestId("sheet-format").selectOption("ods");
    ({ path } = await downloadResult(page, "borders.ods"));
    expect(readOds(new Uint8Array(readFileSync(path)), { styles: true }).sheets[0]!.styles).toEqual(expected);
  });

  test("has no serious accessibility problems while editing", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await page.keyboard.type("12");
    await page.keyboard.press("Enter");
    await page.keyboard.type("=A1/0");
    await page.keyboard.press("Enter");
    await clickCell(page, "A1");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("F2");
    await expect(page.getByTestId("sheet-cell-input")).toBeFocused();
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    let results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
    await page.keyboard.press("Escape");
    await page.getByTestId("sheet-fill-open").click();
    await expect(page.getByTestId("sheet-color-panel")).toBeVisible();
    results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(serious.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`)).toEqual([]);
    await page.getByTestId("sheet-border-open").click();
    await expect(page.getByTestId("sheet-border-panel")).toBeVisible();
    results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.help} (${v.nodes.length})`)).toEqual([]);
  });

  test("opens CSV formulas as Excel does, and refuses files that aren't spreadsheets", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "prices.csv", mimeType: "text/csv", buffer: Buffer.from("item;price;double\nTea;3,5;=B2*2\n'note;007;\n") });
    await expect(page.getByTestId("sheet-tab-0")).toHaveText("prices");
    await expect(cell(page, "C2")).toHaveText("7");
    await expect(cell(page, "A3")).toHaveText("'note");
    await expect(cell(page, "B3")).toHaveText("007");
    await clickCell(page, "B2");
    await page.keyboard.type("4.5");
    await page.keyboard.press("Enter");
    await expect(cell(page, "C2")).toHaveText("9");
    await page.getByTestId("file-input").setInputFiles({ name: "photo.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0, 0]) });
    await expect(page.getByTestId("sheet-error")).toBeVisible();
    await page.getByTestId("file-input").setInputFiles({ name: "image.png", mimeType: "image/png", buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0]) });
    await expect(page.getByTestId("sheet-error")).toHaveText(/image\.png isn't a spreadsheet this editor can open/);
  });
  test("writes, shows and removes notes on cells, keeping them in XLSX and ODS files and when one is opened", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await page.keyboard.type("Total");
    await page.keyboard.press("Enter");
    await clickCell(page, "A1");
    await page.getByTestId("sheet-note-open").click();
    await expect(page.getByTestId("sheet-note-draft")).toBeFocused();
    await page.keyboard.type("Check this");
    await page.keyboard.press("Enter");
    await page.keyboard.type("before Friday");
    await page.getByTestId("sheet-note-apply").click();
    await expect(page.getByTestId("sheet-active-note")).toHaveText("Note on A1: Check this\nbefore Friday");
    await expect(page.locator('[data-note="A1"]')).toHaveAttribute("title", "Check this\nbefore Friday");
    // An empty cell can have one too, from the keyboard.
    await clickCell(page, "B3");
    await expect(page.getByTestId("sheet-active-note")).toHaveCount(0);
    await page.keyboard.press("Shift+F2");
    await page.keyboard.type("Empty");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByTestId("sheet-note")).toHaveCount(0);
    await expect(page.locator('[data-note="B3"]')).toHaveCount(1);
    // Clearing the formatting keeps it.
    await page.getByTestId("sheet-clear-format").click();
    await expect(page.locator('[data-note="B3"]')).toHaveCount(1);
    // From the top of the page, so that no button is half under the site's sticky header.
    await page.evaluate(() => window.scrollTo(0, 0));
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations).toEqual([]);

    const xlsx = readFileSync((await downloadResult(page, "notes.xlsx")).path);
    const note = (s: { styles?: ({ note?: string } | undefined)[][] }, r: number, c: number) => s.styles?.[r]?.[c]?.note;
    const saved = readXlsx(new Uint8Array(xlsx), { styles: true }).sheets[0]!;
    expect([note(saved, 0, 0), note(saved, 2, 1)]).toEqual(["Check this\nbefore Friday", "Empty"]);
    await page.getByTestId("sheet-format").selectOption("ods");
    const ods = readOds(new Uint8Array(readFileSync((await downloadResult(page, "notes.ods")).path)), { styles: true }).sheets[0]!;
    expect([note(ods, 0, 0), note(ods, 2, 1)]).toEqual(["Check this\nbefore Friday", "Empty"]);

    await clickCell(page, "B3");
    await page.getByTestId("sheet-note-open").click();
    await page.getByTestId("sheet-note-remove").click();
    await expect(page.locator("[data-note]")).toHaveCount(1);
    page.on("dialog", (d) => void d.accept());
    await page.getByTestId("file-input").setInputFiles({ name: "notes.xlsx", mimeType: XLSX_MIME, buffer: xlsx });
    await expect(page.locator("[data-note]")).toHaveCount(2);
    await clickCell(page, "B3");
    await expect(page.getByTestId("sheet-active-note")).toHaveText("Note on B3: Empty");
  });

  test("prints the sheet, the selection or every sheet on the paper chosen, from the button and Ctrl+P", async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { prints: number }).prints = 0;
      window.print = () => {
        (window as unknown as { prints: number }).prints++;
      };
    });
    const prints = () => page.evaluate(() => (window as unknown as { prints: number }).prints);
    const done = () => page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await page.goto("/tr/tools/spreadsheet-editor/");
    const copy = page.getByTestId("sheet-print-copy");
    await page.getByTestId("sheet-print").click();
    await expect(page.getByTestId("sheet-print-note")).toHaveText("Yazdırılacak bir şey yok.");
    expect(await prints()).toBe(0);

    await clickCell(page, "A1");
    await page.keyboard.type("Ad");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Tutar");
    await page.keyboard.press("Enter");
    await clickCell(page, "B2");
    // The cell being typed is kept and printed.
    await page.keyboard.type("=2*21");
    await page.keyboard.press("ControlOrMeta+p");
    expect(await prints()).toBe(1);
    await expect(copy.locator("td")).toHaveText(["Ad", "Tutar", "", "42"]);
    expect(await copy.locator("style").textContent()).toBe("@page{size:210mm 297mm;margin:12.7mm 12.7mm 12.7mm 12.7mm}");
    await expect(copy).toBeHidden();
    await page.emulateMedia({ media: "print" });
    await expect(copy).toBeVisible();
    await expect(page.getByTestId("sheet-grid")).toBeHidden();
    await page.emulateMedia({ media: "screen" });
    await done();
    await expect(copy).toHaveCount(0);

    await clickCell(page, "B2");
    await page.getByTestId("sheet-print-what").selectOption("selection");
    await page.getByTestId("sheet-paper").selectOption("letter");
    await page.getByTestId("sheet-orientation").selectOption("landscape");
    await page.getByTestId("sheet-grid-lines").check();
    await page.getByTestId("sheet-print").click();
    await expect(copy.locator("td")).toHaveText(["42"]);
    await expect(copy.locator("td")).toHaveAttribute("style", /border-top:1px solid #bfbfbf/);
    expect(await copy.locator("style").textContent()).toContain("size:279.4mm 215.9mm");
    await done();

    await page.getByTestId("sheet-add").click();
    await clickCell(page, "A1");
    await page.keyboard.type("Second");
    await page.keyboard.press("Enter");
    await page.getByTestId("sheet-print-what").selectOption("book");
    await page.getByTestId("sheet-print").click();
    await expect(copy.locator("table")).toHaveCount(2);
    await expect(copy.locator("table").last().locator("td")).toHaveText(["Second"]);
    expect(await prints()).toBe(3);
    await done();

    // Long text in the last column is printed whole, over the empty columns beside it.
    await clickCell(page, "A1");
    await page.keyboard.type("A longer note that goes on over the next cells");
    await page.keyboard.press("Enter");
    await page.getByTestId("sheet-print-what").selectOption("sheet");
    await page.getByTestId("sheet-print").click();
    await page.emulateMedia({ media: "print" });
    expect(await copy.locator("td div").evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  });

  test("shows a file's pictures, adds, moves, resizes and deletes them, and saves them", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const png = await page.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 80;
      c.height = 40;
      c.getContext("2d")!.fillRect(0, 0, 80, 40);
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
      return [...new Uint8Array(await blob.arrayBuffer())];
    });
    const bytes = Uint8Array.from(png);
    const file = writeXlsx([{ name: "S", rows: [["Logo"]], pictures: [{ row: 1, col: 1, dx: 4, dy: 6, width: 80, height: 40, bytes, alt: "Our logo" }] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "logo.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    const first = page.getByTestId("sheet-picture-0");
    await expect(first).toBeVisible();
    await expect.poll(() => first.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(80);
    const list = page.getByTestId("sheet-picture-list");
    await expect(list).toContainText("1. B2 – Our logo");

    // From the keyboard: a new width keeps the proportions, and the picture moves to the active cell.
    await clickCell(page, "C4");
    await list.selectOption("0");
    const width = page.getByTestId("sheet-picture-width");
    await width.fill("160");
    await width.press("Enter");
    await expect(page.getByTestId("sheet-picture-height")).toHaveValue("80");
    await page.getByTestId("sheet-picture-here").click();
    await expect(list).toContainText("1. C4 – Our logo");
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    await page.getByTestId("sheet-picture-input").setInputFiles({ name: "own.png", mimeType: "image/png", buffer: Buffer.from(bytes) });
    const second = page.getByTestId("sheet-picture-1");
    await expect(second).toBeVisible();
    await page.getByTestId("sheet-picture-delete").click();
    await expect(second).toHaveCount(0);
    await page.getByTestId("sheet-undo").click();
    await expect(second).toBeVisible();

    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "logo.xlsx")).path)), { pictures: true }).sheets[0]!;
    expect(saved.pictures!.map(({ bytes: b, ...p }) => ({ ...p, same: Buffer.compare(Buffer.from(b), Buffer.from(bytes)) === 0 }))).toEqual([
      { row: 3, col: 2, dx: 0, dy: 0, width: 160, height: 80, alt: "Our logo", same: true },
      { row: 3, col: 2, dx: 0, dy: 0, width: 80, height: 40, same: true },
    ]);
    await page.getByTestId("sheet-format").selectOption("xls");
    await expect(page.getByTestId("sheet-picture-note")).toBeVisible();
  });

  test("drags a picture with the mouse and deletes it with the Delete key", async ({ page, isMobile }) => {
    test.skip(isMobile, "pictures are dragged with a mouse");
    await page.goto("/en/tools/spreadsheet-editor/");
    const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
    const file = writeXlsx([{ name: "S", rows: [["a"]], pictures: [{ row: 0, col: 1, dx: 0, dy: 0, width: 60, height: 60, bytes: new Uint8Array(gif) }] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "p.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    const picture = page.getByTestId("sheet-picture-0");
    await picture.scrollIntoViewIfNeeded();
    const drag = async (target: ReturnType<typeof page.getByTestId>, dx: number, dy: number) => {
      const at = (await target.boundingBox())!;
      const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 4 });
      await page.mouse.up();
    };
    const before = (await picture.boundingBox())!;
    await drag(picture, 50, 30);
    const after = (await picture.boundingBox())!;
    expect([Math.round(after.x - before.x), Math.round(after.y - before.y)]).toEqual([50, 30]);
    await expect(page.getByTestId("sheet-picture-list")).toContainText("1. B2");
    await drag(page.getByTestId("sheet-picture-size"), 40, 40);
    await expect(page.getByTestId("sheet-picture-width")).toHaveValue("100");
    await page.keyboard.press("Delete");
    await expect(picture).toHaveCount(0);
    await expect(page.locator('[data-cell="A1"]')).toHaveText("a");
  });

  test("makes a chart of a table, changes it with its cells and saves it", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await page.getByTestId("sheet-chart-add").click();
    await expect(page.getByText("Select cells with numbers to make a chart.")).toBeVisible();
    const csv = "Month,Tea,Coffee\nJan,5,8\nFeb,7,4\nMar,6,9\n";
    await page.getByTestId("file-input").setInputFiles({ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await clickCell(page, "B2");
    await page.getByTestId("sheet-chart-add").click();
    const chart = page.getByTestId("sheet-picture-0");
    await expect(chart.locator("svg")).toContainText("Coffee");
    await expect(chart.locator("svg")).toContainText("Mar");
    await expect(page.getByTestId("sheet-chart-range")).toHaveValue("A1:C4");

    const title = page.getByTestId("sheet-chart-title");
    await title.fill("Drinks <2026>");
    await title.press("Enter");
    await expect(chart.locator("svg")).toContainText("Drinks <2026>");
    await page.getByTestId("sheet-chart-labels").selectOption("value");
    await page.getByTestId("sheet-chart-type").selectOption("bar");
    const range = page.getByTestId("sheet-chart-range");
    await range.fill("nothing");
    await range.press("Enter");
    await expect(range).toHaveValue("A1:C4");
    await range.fill("A1:B4");
    await range.press("Enter");
    await expect(chart.locator("svg")).not.toContainText("Coffee");
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    // The chart follows its cells.
    await clickCell(page, "B2");
    await page.keyboard.type("1234");
    await page.keyboard.press("Enter");
    await expect(chart.locator("svg")).toContainText("1,234");

    await page.getByTestId("sheet-format").selectOption("xlsx");
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "sales.xlsx")).path)), { pictures: true }).sheets[0]!;
    expect(saved.pictures!.map((p) => p.chart)).toEqual([
      { type: "bar", title: "Drinks <2026>", legend: "b", labels: "value", series: [{ values: "=sales!$B$2:$B$4", name: "=sales!$B$1", cats: "=sales!$A$2:$A$4", color: "0072B2" }] },
    ]);
  });

  test("respects a protected sheet, lifts it with its password and protects one", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const file = writeXlsx([{ name: "S", rows: [["Name", "here"]], styles: [[undefined, { unlocked: true }]], protection: { password: { kind: "short", hash: "CBEB" } } }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "lock.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    const cell = (name: string) => page.locator(`[data-cell="${name}"]`);
    const blocked = page.getByTestId("sheet-blocked");
    const grid = page.getByTestId("sheet-grid");
    await clickCell(page, "A1");
    await page.keyboard.type("x");
    await expect(blocked).toBeVisible();
    await page.keyboard.press("Delete");
    await expect(cell("A1")).toHaveText("Name");
    await clickCell(page, "B1");
    await page.keyboard.type("Ada");
    await page.keyboard.press("Enter");
    await expect(cell("B1")).toHaveText("Ada");
    await expect(blocked).toHaveCount(0);
    const lock = page.getByTestId("sheet-protect");
    await lock.click();
    const password = page.getByTestId("sheet-protect-password");
    await password.fill("wrong");
    await password.press("Enter");
    await expect(page.getByTestId("sheet-protect-status")).toHaveText("That isn’t the password.");
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByTestId("sheet-format").selectOption("ods");
    await expect(page.getByTestId("sheet-protect-note")).toBeVisible();
    await page.getByTestId("sheet-format").selectOption("xlsx");
    await expect(page.getByTestId("sheet-protect-note")).toHaveCount(0);
    await password.fill("test");
    await password.press("Enter");
    await expect(page.getByTestId("sheet-protect-panel")).toHaveCount(0);
    await clickCell(page, "A1");
    await page.keyboard.type("Changed");
    await page.keyboard.press("Enter");
    await expect(cell("A1")).toHaveText("Changed");
    // Protected again, with another cell left open.
    await clickCell(page, "A1");
    await lock.click();
    await page.getByTestId("sheet-protect-open").check();
    await page.getByTestId("sheet-protect-apply").click();
    await expect(grid).toBeFocused();
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "lock.xlsx")).path)), { hidden: true, styles: true }).sheets[0]!;
    expect([saved.rows, saved.protection, saved.styles]).toEqual([[["Changed", "Ada"]], {}, [[{ unlocked: true }, { unlocked: true }]]]);
  });

  test("rotates text, shows it upright and saves it", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const file = writeXlsx([{ name: "S", rows: [["A rotated heading", "b", "c"]], styles: [[{ rotate: 30 }]] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "turn.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    const direction = page.getByTestId("sheet-rotate");
    await expect(direction).toHaveValue("30");
    const box = async () => (await page.locator('[data-cell="A1"] span span').boundingBox())!;
    await direction.selectOption("90");
    await expect(page.locator('[data-cell="A1"]')).toHaveText("A rotated heading");
    const upright = await box();
    expect(upright.height).toBeGreaterThan(upright.width * 3);
    // The row holds all of it.
    expect((await page.locator('[data-cell="A1"]').boundingBox())!.height).toBeGreaterThanOrEqual(upright.height);
    await clickCell(page, "B1");
    await direction.selectOption("stacked");
    await clickCell(page, "C1");
    await direction.selectOption("-45");
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "turn.xlsx")).path)), { styles: true, heights: true }).sheets[0]!;
    expect(saved.styles).toEqual([[{ rotate: 90 }, { rotate: "stacked" }, { rotate: -45 }]]);
    expect(saved.heights![0]).toBeGreaterThan(60);
    await direction.selectOption("0");
    await expect(page.locator('[data-cell="C1"] span')).toHaveCount(0);
  });

  test("groups rows and columns, closes them and saves them", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const rows = [["Head", "x", "y"], ["a", "1", "2"], ["b", "3", "4"], ["Sum", "4", "6"]];
    const file = writeXlsx([{ name: "S", rows, outline: { rows: [0, 1, 1] }, hiddenRows: [1, 2] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "group.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    const cell = (name: string) => page.locator(`[data-cell="${name}"]`);
    const button = page.getByTestId("sheet-group-row-4");
    await expect(button).toHaveText("+");
    await expect(cell("A2")).toHaveCount(0);
    await button.click();
    await expect(button).toHaveText("−");
    await expect(cell("A2")).toHaveText("a");
    // Closing a group moves the selection out of it.
    await clickCell(page, "A3");
    await button.click();
    await expect(cell("A3")).toHaveCount(0);
    await expect(cell("A4")).toHaveAttribute("aria-selected", "true");
    const menu = page.getByTestId("sheet-group");
    await menu.selectOption("row:2");
    await clickCell(page, "A3");
    await menu.selectOption("row:add");
    await menu.selectOption("row:2");
    await expect(cell("A2")).toHaveText("a");
    await expect(cell("A3")).toHaveCount(0);
    await clickCell(page, "B1");
    await menu.selectOption("col:add");
    await page.getByTestId("sheet-group-col-C").click();
    await expect(cell("B1")).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    const want = { rows: [0, 1, 2], cols: [0, 1] };
    const { sheets } = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "group.xlsx")).path)), { hidden: true });
    expect([sheets[0]!.outline, sheets[0]!.hiddenRows, sheets[0]!.hiddenCols]).toEqual([want, [2], [1]]);
    await page.getByTestId("sheet-format").selectOption("xls");
    const xls = readXls(new Uint8Array(readFileSync((await downloadResult(page, "group.xls")).path)), { styles: true }).sheets[0]!;
    expect([xls.outline, xls.hiddenRows, xls.hiddenCols]).toEqual([want, [2], [1]]);
  });

  test("indents cells and saves them", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const file = writeXlsx([{ name: "S", rows: [["Total"], ["5"], ["Right"]], styles: [[{ align: "left", indent: 1 }], [], [{ align: "right" }]] }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "in.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    const cell = (name: string) => page.locator(`[data-cell="${name}"]`);
    await expect(cell("A1")).toHaveCSS("padding-left", "15px");
    const [more, less] = [page.getByTestId("sheet-indent-more"), page.getByTestId("sheet-indent-less")];
    await clickCell(page, "A1");
    await more.click();
    await expect(cell("A1")).toHaveCSS("padding-left", "24px");
    // A number is aligned left for its indent; without one, going back changes nothing.
    await clickCell(page, "A2");
    await less.click();
    await expect(cell("A2")).toHaveCSS("text-align", "right");
    await more.click();
    await more.click();
    await less.click();
    await expect(cell("A2")).toHaveCSS("text-align", "left");
    await expect(cell("A2")).toHaveCSS("padding-left", "15px");
    await clickCell(page, "A3");
    await more.click();
    await expect(cell("A3")).toHaveCSS("padding-right", "15px");
    const want = [[{ align: "left", indent: 2 }], [{ align: "left", indent: 1 }], [{ align: "right", indent: 1 }]];
    expect(readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "in.xlsx")).path)), { styles: true }).sheets[0]!.styles).toEqual(want);
    await page.getByTestId("sheet-align-center").click();
    await expect(cell("A3")).toHaveCSS("padding-right", "6px");
  });

  test("edits, prints and saves page headers and footers", async ({ page }) => {
    await page.addInitScript(() => {
      window.print = () => {};
    });
    await page.goto("/en/tools/spreadsheet-editor/");
    const running = { attrs: {}, parts: [["oddHeader", '&L&"Arial,Bold"Tom && Co&R&D']] as [string, string][] };
    const file = writeXlsx([{ name: "S", rows: [["a"], ["b"]], page: { running } }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "run.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    await page.getByTestId("sheet-running").locator("summary").click();
    await expect(page.getByTestId("sheet-header-left")).toHaveValue("Tom & Co");
    await expect(page.getByTestId("sheet-header-right")).toHaveValue("{date}");
    await page.getByTestId("sheet-header-center").fill("{sheet} of {file}");
    await page.getByTestId("sheet-header-center").press("Enter");
    await expect(page.getByTestId("sheet-header-center")).toBeFocused();
    await page.getByTestId("sheet-page-numbers").click();
    await expect(page.getByTestId("sheet-footer-center")).toHaveValue("{page} / {pages}");
    await page.getByTestId("sheet-skip-first").check();
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByTestId("sheet-print").click();
    const css = await page.getByTestId("sheet-print-copy").locator("style").textContent();
    expect(css).toContain('@top-center{content:"S of run.xlsx"');
    expect(css).toContain('@bottom-center{content:counter(page) " / " counter(pages)');
    expect(css).toContain("@page:first{@top-left{content:none}");
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    // The part that wasn't changed keeps its formatting.
    const want = { attrs: { differentFirst: "1" }, parts: [["oddHeader", '&L&"Arial,Bold"Tom && Co&C&A of &F&R&D'], ["oddFooter", "&C&P / &N"]] };
    expect(readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "run.xlsx")).path)), { page: true }).sheets[0]!.page!.running).toEqual(want);
    await page.getByTestId("sheet-format").selectOption("ods");
    const ods = readOds(new Uint8Array(readFileSync((await downloadResult(page, "run.ods")).path)), { page: true }).sheets[0]!.page!.running;
    expect(ods).toEqual({ ...want, parts: [["oddHeader", "&LTom && Co&C&A of &F&R&D"], want.parts[1]] });
    await page.getByTestId("sheet-format").selectOption("xls");
    await expect(page.getByTestId("sheet-page-note")).toContainText(".xls");
    await page.getByTestId("sheet-undo").click();
    await expect(page.getByTestId("sheet-skip-first")).not.toBeChecked();
    await expect(page.getByTestId("sheet-page-note")).toHaveCount(0);
  });

  test("prints with a file's settings and saves changed ones", async ({ page }) => {
    await page.addInitScript(() => {
      window.print = () => {};
    });
    await page.goto("/en/tools/spreadsheet-editor/");
    const rows = [["Head"], ["one"], ["two"], ["three"]];
    const margins = { left: 0.5, right: 0.5, top: 1, bottom: 1, header: 0.3, footer: 0.3 };
    const file = writeXlsx([{ name: "S", rows, page: { paper: "a5", landscape: true, margins, titleRows: [0, 0], areas: [{ top: 2, left: 0, bottom: 3, right: 0 }] } }], { numbers: true, header: false });
    await page.getByTestId("file-input").setInputFiles({ name: "page.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    await expect(page.getByTestId("sheet-print-area")).toHaveText("Print area: A3:A4");
    await expect(page.getByTestId("sheet-paper")).toHaveValue("a5");
    await expect(page.getByTestId("sheet-orientation")).toHaveValue("landscape");
    await expect(page.getByTestId("sheet-print-titles")).toHaveValue("1:1");
    const copy = page.getByTestId("sheet-print-copy");
    await page.getByTestId("sheet-print").click();
    await expect(copy.locator("thead td")).toHaveText(["Head"]);
    await expect(copy.locator("tbody td")).toHaveText(["two", "three"]);
    expect(await copy.locator("style").textContent()).toContain("margin:25.4mm 12.7mm 25.4mm 12.7mm");
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));

    await clickCell(page, "A2");
    await page.getByTestId("sheet-print-area-set").click();
    await expect(page.getByTestId("sheet-print-area")).toHaveText("Print area: A2");
    const titles = page.getByTestId("sheet-print-titles");
    await titles.fill("x");
    await titles.press("Enter");
    await expect(titles).toHaveAttribute("aria-invalid", "true");
    await page.evaluate(() => window.scrollTo(0, 0));
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations).toEqual([]);
    await titles.fill("1:2");
    await titles.press("Enter");
    await page.getByTestId("sheet-paper").selectOption("a4");
    await expect(page.getByTestId("sheet-print-size")).toHaveValue("0");
    await page.getByTestId("sheet-print-size").selectOption("75");
    await page.getByTestId("sheet-print-size").selectOption("1x1");
    await page.getByTestId("sheet-print-cols").fill("a");
    await page.getByTestId("sheet-print-cols").press("Enter");
    await expect(page.getByTestId("sheet-print-cols")).toHaveValue("A:A");
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "page.xlsx")).path)), { page: true }).sheets[0]!.page;
    expect(saved).toEqual({ paper: "a4", landscape: true, margins, titleRows: [0, 1], titleCols: [0, 0], fit: { wide: 1, tall: 1 }, areas: [{ top: 1, left: 0, bottom: 1, right: 0 }] });
    await expect(page.getByTestId("sheet-page-note")).toHaveCount(0);
    await page.getByTestId("sheet-format").selectOption("ods");
    await expect(page.getByTestId("sheet-page-note")).toHaveCount(0);
    const ods = readOds(new Uint8Array(readFileSync((await downloadResult(page, "page.ods")).path)), { page: true }).sheets[0]!.page;
    expect(ods).toEqual(saved);
    await page.getByTestId("sheet-format").selectOption("xls");
    const xls = readXls(new Uint8Array(readFileSync((await downloadResult(page, "page.xls")).path)), { page: true }).sheets[0]!.page;
    expect(xls).toEqual(saved);
    await page.getByTestId("sheet-format").selectOption("csv");
    await expect(page.getByTestId("sheet-page-note")).toBeVisible();
    await page.getByTestId("sheet-print-area-clear").click();
    await expect(page.getByTestId("sheet-print-area")).toHaveText("Prints all cells in use.");
  });

  test("shows, follows and saves conditional formatting", async ({ page }) => {
    const box = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
    const file = writeXlsx(
      [
        {
          name: "Marks",
          rows: [["Score", "Done"], ["3", "10"], ["8", "20"], ["", ""]],
          conditional: [
            { type: "cellIs", attrs: { operator: "greaterThan" }, ranges: [box(1, 0, 3, 0)], formulas: ["=5"], look: { fill: "FFC7CE", color: "9C0006", bold: true } },
            { type: "dataBar", attrs: {}, ranges: [box(1, 1, 3, 1)], formulas: [], steps: [{ type: "min" }, { type: "max" }], colors: ["638EC6"] },
          ],
        },
      ],
      { numbers: true, header: false },
    );
    await page.goto("/en/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "marks.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    const grid = page.getByTestId("sheet-grid");
    await expect(grid.locator("[data-fill]")).toHaveCount(1);
    await expect(grid.locator('[data-fill="A3"]')).toHaveCSS("background-color", "rgb(255, 199, 206)");
    await expect(grid.locator('[data-cell="A3"]')).toHaveCSS("color", "rgb(156, 0, 6)");
    const width = async (cell: string) => (await grid.locator(`[data-bar="${cell}"]`).boundingBox())!.width;
    expect((await width("B3")) / (await width("B2"))).toBeCloseTo(9, 0);

    // The rules follow what is typed.
    await clickCell(page, "A4");
    await page.keyboard.type("6");
    await page.keyboard.press("Enter");
    await expect(grid.locator("[data-fill]")).toHaveCount(2);
    await expect(page.getByTestId("sheet-conditional-note")).toHaveCount(0);
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "marks.xlsx")).path)), { styles: true, conditional: true }).sheets[0]!;
    expect(saved.rows[3]![0]).toBe("6");
    expect(saved.conditional).toMatchObject([{ type: "cellIs", formulas: ["=5"], look: { fill: "FFC7CE", color: "9C0006", bold: true } }, { type: "dataBar", colors: ["638EC6"] }]);
    await page.getByTestId("sheet-format").selectOption("ods");
    await expect(page.getByTestId("sheet-conditional-note")).toHaveCount(0);
    const ods = readOds(new Uint8Array(readFileSync((await downloadResult(page, "marks.ods")).path)), { styles: true, conditional: true }).sheets[0]!;
    expect(ods.conditional).toMatchObject([{ type: "cellIs", formulas: ["=5"], look: { fill: "FFC7CE", color: "9C0006", bold: true } }, { type: "dataBar", colors: ["638EC6"] }]);
    // XLS keeps the comparison, not the data bar, and says so.
    await page.getByTestId("sheet-format").selectOption("xls");
    await expect(page.getByTestId("sheet-conditional-note")).toContainText("In .xls files only rules");
    const xls = readXls(new Uint8Array(readFileSync((await downloadResult(page, "marks.xls")).path)), { styles: true, conditional: true }).sheets[0]!;
    expect(xls.conditional).toMatchObject([{ type: "cellIs", formulas: ["=5"], look: { fill: "FFC7CE", color: "9C0006", bold: true } }]);
    await page.getByTestId("sheet-format").selectOption("csv");
    await expect(page.getByTestId("sheet-conditional-note")).toContainText("saved without it");
  });

  test("copying, cutting and filling take formatting, merged cells and rules along", async ({ page }) => {
    const box = (top: number, left: number, bottom: number, right: number) => ({ top, left, bottom, right });
    const file = writeXlsx(
      [
        {
          name: "S",
          rows: [["Head", "", ""], ["7", "2", ""], ["1", "9", ""]],
          styles: [[{ bold: true }], [{ italic: true }]],
          merges: [box(0, 0, 0, 1)],
          conditional: [{ type: "cellIs", attrs: { operator: "greaterThan" }, ranges: [box(1, 0, 2, 0)], formulas: ["=5"], look: { fill: "FFC7CE" } }],
        },
      ],
      { numbers: true, header: false },
    );
    await page.goto("/en/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "s.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(file) });
    const grid = page.getByTestId("sheet-grid");
    await expect(grid.locator('[data-fill="A2"]')).toHaveCount(1);
    await clickCell(page, "A1");
    await page.keyboard.press("Shift+ArrowDown");
    const text = await copy(page);
    await clickCell(page, "A5");
    await paste(page, text);
    await expect(page.getByTestId("sheet-merged-A5")).toHaveCount(1);
    await expect(cell(page, "A5")).toHaveCSS("font-weight", "700");
    await expect(cell(page, "A6")).toHaveCSS("font-style", "italic");
    await expect(grid.locator('[data-fill="A6"]')).toHaveCount(1);
    // One step of undo takes all of it back.
    await page.getByTestId("sheet-undo").click();
    await expect(page.getByTestId("sheet-merged-A5")).toHaveCount(0);
    await expect(cell(page, "A5")).toHaveText("");
    // Values only (Ctrl+Shift+V).
    await clickCell(page, "A1");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("ControlOrMeta+c");
    await clickCell(page, "A5");
    // Playwright's own keys don't paste with Shift on a Mac: the browser's command is sent along with them.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: (process.platform === "darwin" ? 4 : 2) | 8, commands: ["PasteAndMatchStyle"] });
    await expect(cell(page, "A6")).toHaveText("7");
    await expect(grid).toBeFocused();
    await expect(cell(page, "A6")).toHaveCSS("font-style", "normal");
    await expect(page.getByTestId("sheet-merged-A5")).toHaveCount(0);
    await expect(grid.locator('[data-fill="A6"]')).toHaveCount(0);
    // Fill down.
    await clickCell(page, "A2");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Control+d");
    await expect(cell(page, "A3")).toHaveCSS("font-style", "italic");
    // Cutting takes the look away.
    await clickCell(page, "A2");
    await grid.evaluate((el) => el.dispatchEvent(new ClipboardEvent("cut", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true })));
    await expect(cell(page, "A2")).toHaveText("");
    await expect(grid.locator('[data-fill="A2"]')).toHaveCount(0);
    await clickCell(page, "C2");
    await paste(page, "7");
    await expect(cell(page, "C2")).toHaveCSS("font-style", "italic");
    await expect(grid.locator('[data-fill="C2"]')).toHaveCount(1);
  });

  test("fills series by the selection's corner and with the button", async ({ page, isMobile }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await paste(page, "1\tMon\t=A1*2\n3\tTue\t=A2*2");
    // The button: the selection's empty rows go on from its filled ones.
    await clickCell(page, "A1");
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowDown");
    for (let i = 0; i < 2; i++) await page.keyboard.press("Shift+ArrowRight");
    await page.getByTestId("sheet-fill-series").click();
    await expect(cell(page, "A5")).toHaveText("9");
    await expect(cell(page, "B5")).toHaveText("Fri");
    await expect(cell(page, "C5")).toHaveText("18");
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "A3")).toHaveCount(0);
    const handle = page.getByTestId("sheet-fill-handle");
    if (isMobile) return expect(handle).toBeHidden();
    // Dragging the corner down by two rows.
    await clickCell(page, "A1");
    await page.keyboard.press("Shift+ArrowDown");
    const at = (await handle.boundingBox())!;
    await page.mouse.move(at.x + 5, at.y + 5);
    await page.mouse.down();
    await page.mouse.move(at.x - 20, at.y + 45, { steps: 4 });
    await page.mouse.up();
    await expect(cell(page, "A3")).toHaveText("5");
    await expect(cell(page, "A4")).toHaveText("7");
    await expect(cell(page, "A5")).toHaveCount(0);
    // A double click fills down beside the filled cells.
    await clickCell(page, "B1");
    await page.keyboard.press("Shift+ArrowDown");
    await handle.dblclick();
    await expect(cell(page, "B4")).toHaveText("Thu");
    await expect(cell(page, "B5")).toHaveCount(0);
    await expect(page.getByTestId("sheet-cell-input")).toHaveCount(0);
  });

  test("drop-down lists and rules for entries, saved in XLSX", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "B2");
    await page.getByTestId("sheet-dv-open").click();
    await expect(page.getByTestId("sheet-dv-type")).toBeFocused();
    await page.getByTestId("sheet-dv-save").click();
    await expect(page.getByTestId("sheet-dv-error")).toBeVisible();
    await page.getByTestId("sheet-dv-a").fill("Low, Medium, High");
    await page.getByTestId("sheet-dv-prompt").fill("How urgent is it?");
    await page.getByTestId("sheet-dv-save").click();
    await expect(page.getByTestId("sheet-dv")).toHaveCount(0);
    await expect(page.getByTestId("sheet-hint")).toHaveText("How urgent is it?");
    const list = page.getByTestId("sheet-list");
    await expect(list).toHaveAccessibleName("Choose for B2");
    await page.keyboard.press("Alt+ArrowDown");
    await expect(list).toBeFocused();
    await page.keyboard.press("Escape");
    await list.selectOption("Medium");
    await expect(cell(page, "B2")).toContainText("Medium");
    await expect(page.getByTestId("sheet-grid")).toBeFocused();
    // Another value: refused, with the cell left open; leaving it brings the old value back.
    await page.keyboard.type("Never");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("sheet-refused")).toHaveText("“Never” can't be entered in B2. Choose an item from the list.");
    await expect(page.getByTestId("sheet-cell-input")).toHaveValue("Never");
    await clickCell(page, "D5");
    await expect(cell(page, "B2")).toHaveText("Medium");
    await expect(list).toHaveCount(0);
    // Limits, for several cells.
    await page.keyboard.press("Shift+ArrowDown");
    await page.getByTestId("sheet-dv-open").click();
    await page.getByTestId("sheet-dv-type").selectOption("whole");
    await page.getByTestId("sheet-dv-a").fill("1");
    await page.getByTestId("sheet-dv-b").fill("10");
    await page.getByTestId("sheet-dv-other").selectOption("keep");
    await page.getByTestId("sheet-dv-save").click();
    await page.keyboard.type("12");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("sheet-refused")).toHaveText("“12” was entered in D5, against its rule. Allowed: whole numbers, between 1 – 10.");
    await expect(cell(page, "D5")).toHaveText("12");
    await page.keyboard.type("7");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("sheet-refused")).toHaveCount(0);
    const { path } = await downloadResult(page, "spreadsheet.xlsx");
    expect(readXlsx(new Uint8Array(readFileSync(path)), { validations: true }).sheets[0]!.validations).toMatchObject([
      { type: "list", formulas: ['="Low,Medium,High"'], prompt: "How urgent is it?" },
      { type: "whole", operator: "between", formulas: ["=1", "=10"], lenient: "warning", ranges: [{ top: 4, left: 3, bottom: 5, right: 3 }] },
    ]);
    await page.getByTestId("sheet-format").selectOption("ods");
    await expect(page.getByTestId("sheet-validation-note")).toHaveCount(0);
    const ods = readOds(new Uint8Array(readFileSync((await downloadResult(page, "spreadsheet.ods")).path)), { validations: true });
    expect(ods.sheets[0]!.validations).toEqual(readXlsx(new Uint8Array(readFileSync(path)), { validations: true }).sheets[0]!.validations);
    await page.getByTestId("sheet-format").selectOption("xls");
    await expect(page.getByTestId("sheet-validation-note")).toHaveCount(0);
    const xls = readXls(new Uint8Array(readFileSync((await downloadResult(page, "spreadsheet.xls")).path)), { validations: true });
    expect(xls.sheets[0]!.validations).toEqual(ods.sheets[0]!.validations);
    await page.getByTestId("sheet-format").selectOption("csv");
    await expect(page.getByTestId("sheet-validation-note")).toBeVisible();
  });

  test("gives cells names, uses them in formulas and saves them", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const rows = [["1"], ["2"], ["4"]];
    await page.getByTestId("file-input").setInputFiles({ name: "names.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(writeXlsx([{ name: "S", rows }], { numbers: true, header: false })) });
    await expect(cell(page, "A3")).toHaveText("4");
    const box = page.getByTestId("sheet-namebox");
    await box.fill("A1:A3");
    await box.press("Enter");
    // A new name in the box is given to the selected cells, and the panel shows it.
    await box.fill("Sales");
    await box.press("Enter");
    const list = page.getByTestId("sheet-names-list").getByRole("listitem");
    await expect(list).toHaveText(["Sales =S!$A$1:$A$3"]);
    await expect(box).toHaveValue("Sales");
    await page.getByTestId("sheet-names-name").fill("Tax rate");
    await page.getByTestId("sheet-names-cells").fill("0.5");
    await page.getByTestId("sheet-names-save").click();
    await expect(page.getByTestId("sheet-names").getByRole("alert")).toContainText("no spaces");
    await page.getByTestId("sheet-names-name").fill("Rate");
    await page.getByTestId("sheet-names-save").click();
    await expect(list).toHaveText(["Rate =0.5", "Sales =S!$A$1:$A$3"]);
    await page.evaluate(() => window.scrollTo(0, 0));
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations).toEqual([]);
    await page.getByTestId("sheet-names").press("Escape");
    await expect(page.getByTestId("sheet-names")).toHaveCount(0);
    await clickCell(page, "C1");
    await page.keyboard.type("=SUM(Sales)*Rate");
    await page.keyboard.press("Enter");
    await expect(cell(page, "C1")).toHaveText("3.5");
    await box.fill("sales");
    await box.press("Enter");
    await expect(box).toHaveValue("Sales");
    const read = { names: true, formulas: true };
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "names.xlsx")).path)), read);
    expect([saved.names, saved.sheets[0]!.formulas![0]![2]]).toEqual([[{ name: "Rate", formula: "=0.5" }, { name: "Sales", formula: "=S!$A$1:$A$3" }], "=SUM(Sales)*Rate"]);
    await page.getByTestId("sheet-format").selectOption("xls");
    // Formulas are kept in XLS with their names.
    await expect(page.getByTestId("sheet-names-note")).toHaveCount(0);
    await expect(page.getByTestId("sheet-xls-left")).toHaveCount(0);
    const old = readXls(new Uint8Array(readFileSync((await downloadResult(page, "names.xls")).path)), read);
    expect([old.names, old.sheets[0]!.formulas![0]![2]]).toEqual([saved.names, "=SUM(Sales)*Rate"]);
    await clickCell(page, "D1");
    await page.keyboard.type("=IFERROR(A1,0)");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("sheet-xls-left")).toContainText(": 1.");
    await page.getByTestId("sheet-names-open").click();
    await page.getByRole("button", { name: "Remove the name Rate" }).click();
    await expect(cell(page, "C1")).toHaveText("#NAME?");
  });

  test("moves, copies, colours and hides sheets", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const sheets = [{ name: "Secret", rows: [["9"]], state: "hidden" as const }, { name: "One", rows: [["1"]] }, { name: "Two", rows: [["2"]] }];
    await page.getByTestId("file-input").setInputFiles({ name: "tabs.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(writeXlsx(sheets, { numbers: true, header: false })) });
    const tabs = page.locator('[data-testid^="sheet-tab-"]:not(select)');
    await expect(tabs).toHaveText(["One", "Two"]);
    // The first visible sheet is the one shown.
    await expect(cell(page, "A1")).toHaveText("1");
    await expect(page.getByTestId("sheet-move-left")).toBeDisabled();
    await page.getByTestId("sheet-move-right").click();
    await expect(tabs).toHaveText(["Two", "One"]);
    await expect(cell(page, "A1")).toHaveText("1");
    await page.getByTestId("sheet-copy").click();
    await expect(tabs).toHaveText(["Two", "One", "One (2)"]);
    await page.getByTestId("sheet-tab-color").selectOption({ label: "Blue" });
    await page.evaluate(() => window.scrollTo(0, 0));
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations).toEqual([]);
    await page.getByTestId("sheet-tab-1").click();
    await page.getByTestId("sheet-hide-sheet").click();
    await expect(tabs).toHaveText(["One", "One (2)"]);
    await page.getByTestId("sheet-hide-sheet").click();
    await expect(page.getByTestId("sheet-hide-sheet")).toBeDisabled();
    await expect(page.getByTestId("sheet-delete")).toBeDisabled();
    await expect(page.getByTestId("sheet-show")).toContainText("Hidden sheets: 3");
    await page.getByTestId("sheet-show").selectOption({ label: "Secret" });
    await expect(tabs).toHaveText(["Secret", "One (2)"]);
    await expect(cell(page, "A1")).toHaveText("9");
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "tabs.xlsx")).path)), { hidden: true, styles: true }).sheets;
    expect(saved.map((s) => [s.name, s.state, s.tabColor])).toEqual([["Secret", undefined, undefined], ["Two", "hidden", undefined], ["One", "hidden", undefined], ["One (2)", undefined, "0070C0"]]);
  });

  test("removes rows that repeat others in the chosen columns", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await clickCell(page, "A1");
    await paste(page, "Name\tCity\tQty\nAnn\tRome\t1\nBob\tOslo\t2\nann\tRome\t1\nAnn\tParis\t4");
    await clickCell(page, "B3");
    await page.getByTestId("sheet-duplicates-open").click();
    await expect(page.getByTestId("sheet-duplicates")).toContainText("Duplicate rows of A1:C5");
    await expect(page.getByTestId("sheet-duplicates-header")).toBeFocused();
    await expect(page.getByTestId("sheet-duplicates-header")).toBeChecked();
    await expect(page.getByTestId("sheet-duplicates-found")).toHaveText("Rows that repeat one above them: 1 of 4");
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    for (const name of ["Name (A)", "City (B)", "Qty (C)"]) await page.getByLabel(name).uncheck();
    await expect(page.getByTestId("sheet-duplicates-found")).toHaveText("Tick at least one column.");
    await expect(page.getByTestId("sheet-duplicates-remove")).toBeDisabled();
    await page.getByLabel("Name (A)").check();
    await expect(page.getByTestId("sheet-duplicates-found")).toContainText("2 of 4");
    await page.getByTestId("sheet-duplicates-remove").click();
    await expect(page.getByTestId("sheet-duplicates")).toHaveCount(0);
    await expect(cell(page, "A3")).toHaveText("Bob");
    await expect(cell(page, "A4")).toHaveCount(0);
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "B5")).toHaveText("Paris");
    // Sorting takes the panel's place.
    await clickCell(page, "B3");
    await page.getByTestId("sheet-duplicates-open").click();
    await page.getByTestId("sheet-sort-open").click();
    await expect(page.getByTestId("sheet-duplicates")).toHaveCount(0);
    await expect(page.getByTestId("sheet-sort")).toBeVisible();
    await page.getByTestId("sheet-duplicates-open").click();
    await expect(page.getByTestId("sheet-sort")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sheet-duplicates")).toHaveCount(0);
    // Their range belongs to this sheet: another one closes them.
    await page.getByTestId("sheet-sort-open").click();
    await expect(page.getByTestId("sheet-sort")).toBeVisible();
    await page.getByTestId("sheet-add").click();
    await expect(page.getByTestId("sheet-sort")).toHaveCount(0);
  });

  test("filters rows, leaves hidden ones alone and saves the filter in XLSX", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const rows = [["Name", "Qty"], ["apple", "5"], ["pear", "12"], ["apple", "7"], ["fig", "12"]];
    await page.getByTestId("file-input").setInputFiles({ name: "fruit.xlsx", mimeType: XLSX_MIME, buffer: Buffer.from(writeXlsx([{ name: "S", rows }], { numbers: true, header: false })) });
    await expect(cell(page, "A5")).toHaveText("fig");
    await clickCell(page, "A2");
    await page.getByTestId("sheet-filter-open").click();
    const values = page.getByTestId("sheet-filter-values");
    await expect(values.getByRole("listitem")).toHaveText(["apple2", "fig1", "pear1"]);
    await page.getByTestId("sheet-filter-none").click();
    await page.getByTestId("sheet-filter-apply").click();
    await expect(page.getByTestId("sheet-filter-error")).toHaveText("Tick at least one value.");
    await values.getByLabel("apple").check();
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByTestId("sheet-filter-apply").click();
    await expect(page.getByTestId("sheet-filter-status")).toContainText("Filtered: 2 of 4 rows shown");
    await expect(cell(page, "A3")).toHaveCount(0);
    await expect(cell(page, "A4")).toHaveText("apple");

    // Only the shown rows are copied, one below the other.
    await clickCell(page, "A2");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("ControlOrMeta+c");
    await clickCell(page, "D1");
    await page.keyboard.press("ControlOrMeta+v");
    await expect(cell(page, "D1")).toHaveText("apple");
    await expect(cell(page, "E2")).toHaveText("7");
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "D1")).toHaveText("");

    // Clearing the shown cells leaves the hidden ones.
    await clickCell(page, "B2");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Delete");
    await page.getByTestId("sheet-filter-show").click();
    await expect(page.getByTestId("sheet-filter-status")).toHaveCount(0);
    await expect(cell(page, "B3")).toHaveText("12");
    await expect(cell(page, "B2")).toHaveCount(0);
    await page.getByTestId("sheet-undo").click();
    await page.getByTestId("sheet-undo").click();
    await expect(cell(page, "B4")).toHaveText("7");
    await expect(page.getByTestId("sheet-filter-status")).toBeVisible();

    // Another column by its button, with a condition.
    await page.getByTestId("sheet-filter-show").click();
    await page.getByTestId("sheet-filter-button-B").click();
    await expect(page.getByTestId("sheet-filter-column")).toHaveValue("1");
    await page.getByTestId("sheet-filter-kind").selectOption("greaterThan");
    await page.getByTestId("sheet-filter-apply").click();
    await expect(page.getByTestId("sheet-filter-error")).toHaveText("Enter a value to compare with.");
    // The highest so many; then back to a comparison.
    await page.getByTestId("sheet-filter-kind").selectOption("topValues");
    await expect(page.getByTestId("sheet-filter-count")).toHaveValue("10");
    await page.getByTestId("sheet-filter-count").fill("0");
    await page.getByTestId("sheet-filter-apply").click();
    await expect(page.getByTestId("sheet-filter-error")).toContainText("from 1 to 500");
    await page.getByTestId("sheet-filter-count").fill("1");
    await page.getByTestId("sheet-filter-apply").click();
    await expect(page.getByTestId("sheet-filter-status")).toContainText("2 of 4");
    await page.getByTestId("sheet-filter-button-B").click();
    await expect(page.getByTestId("sheet-filter-kind")).toHaveValue("topValues");
    // Above the average, which ODS files get as a number; the dates of a period: there are none.
    await page.getByTestId("sheet-filter-kind").selectOption("aboveAverage");
    await page.getByTestId("sheet-filter-apply").click();
    await expect(page.getByTestId("sheet-filter-status")).toContainText("2 of 4");
    await expect(page.getByTestId("sheet-filter-period-note")).toHaveCount(0);
    await page.getByTestId("sheet-format").selectOption("ods");
    await expect(page.getByTestId("sheet-filter-period-note")).toBeVisible();
    await page.getByTestId("sheet-filter-button-B").click();
    await expect(page.getByTestId("sheet-filter-kind")).toHaveValue("aboveAverage");
    await page.getByTestId("sheet-filter-kind").selectOption("period");
    await expect(page.getByTestId("sheet-filter-period")).toHaveValue("thisMonth");
    await page.getByTestId("sheet-filter-period").selectOption({ label: "March" });
    await page.getByTestId("sheet-filter-apply").click();
    await expect(page.getByTestId("sheet-filter-status")).toContainText("0 of 4");
    await page.getByTestId("sheet-filter-button-B").click();
    await expect(page.getByTestId("sheet-filter-period")).toHaveValue("M3");
    // By colour: no cell has a fill here.
    await page.getByTestId("sheet-filter-kind").selectOption("font");
    await expect(page.getByTestId("sheet-filter-colors").getByRole("radio")).toHaveCount(1);
    await expect(page.getByLabel("Automatic (black)")).toBeChecked();
    await page.getByTestId("sheet-filter-kind").selectOption("fill");
    await expect(page.getByLabel("No fill")).toBeChecked();
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByTestId("sheet-filter-apply").click();
    await expect(page.getByTestId("sheet-filter-status")).toContainText("4 of 4");
    await page.getByTestId("sheet-filter-button-B").click();
    await expect(page.getByLabel("No fill")).toBeChecked();
    await page.getByTestId("sheet-filter-kind").selectOption("greaterThan");
    await expect(page.getByTestId("sheet-filter-a")).toHaveValue("");
    await page.getByTestId("sheet-filter-a").fill("6");
    await page.getByTestId("sheet-filter-a").press("Enter");
    await expect(page.getByTestId("sheet-filter-status")).toContainText("3 of 4");
    await expect(page.getByTestId("sheet-filter")).toHaveCount(0);

    await page.getByTestId("sheet-format").selectOption("ods");
    await expect(page.getByTestId("sheet-filter-note")).toHaveCount(0);
    const ods = readOds(new Uint8Array(readFileSync((await downloadResult(page, "fruit.ods")).path)), { filter: true, hidden: true }).sheets[0]!;
    expect([ods.filter!.columns, ods.hiddenRows]).toEqual([[{ col: 1, tests: [{ operator: "greaterThan", value: "6" }] }], [1]]);
    await page.getByTestId("sheet-format").selectOption("xls");
    await expect(page.getByTestId("sheet-filter-note")).toHaveCount(0);
    const xls = readXls(new Uint8Array(readFileSync((await downloadResult(page, "fruit.xls")).path)), { filter: true, styles: true }).sheets[0]!;
    expect([xls.filter!.columns, xls.hiddenRows]).toEqual([ods.filter!.columns, [1]]);
    await page.getByTestId("sheet-format").selectOption("csv");
    await expect(page.getByTestId("sheet-filter-note")).toBeVisible();
    await page.getByTestId("sheet-format").selectOption("xlsx");
    await expect(page.getByTestId("sheet-filter-note")).toHaveCount(0);
    const path = (await downloadResult(page, "fruit.xlsx")).path;
    const saved = readXlsx(new Uint8Array(readFileSync(path)), { filter: true, hidden: true }).sheets[0]!;
    expect(saved.filter).toEqual({ range: { top: 0, left: 0, bottom: 4, right: 1 }, columns: [{ col: 1, tests: [{ operator: "greaterThan", value: "6" }] }] });
    expect(saved.hiddenRows).toEqual([1]);

    // Deleting the shown rows keeps the hidden one; the opened filter works as before.
    await page.getByTestId("file-input").setInputFiles(path);
    await expect(page.getByTestId("sheet-filter-status")).toContainText("3 of 4");
    await clickCell(page, "A3");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.getByTestId("sheet-delete-rows").click();
    await page.getByTestId("sheet-filter-open").click();
    await page.getByTestId("sheet-filter-remove").click();
    await expect(cell(page, "A2")).toHaveText("apple");
    await expect(cell(page, "B2")).toHaveText("5");
    // The active cell is drawn, empty as it is.
    await expect(cell(page, "A3")).toHaveText("");
    await expect(cell(page, "B3")).toHaveCount(0);
  });

  test("adds, changes and removes conditional formatting rules", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    const grid = page.getByTestId("sheet-grid");
    await clickCell(page, "A1");
    for (const v of ["1", "5", "9"]) {
      await page.keyboard.type(v);
      await page.keyboard.press("Enter");
    }
    await page.getByTestId("sheet-cf-open").click();
    await expect(page.getByTestId("sheet-cf-condition")).toBeFocused();
    await page.getByTestId("sheet-cf-range").fill("A1:A3");
    await page.getByTestId("sheet-cf-save").click();
    await expect(page.getByTestId("sheet-cf-error")).toHaveText("Enter a number, a date such as 2026-01-31, text or a formula.");
    await page.getByTestId("sheet-cf-a").fill("4");
    await page.getByTestId("sheet-cf-look").selectOption("green");
    await page.getByTestId("sheet-cf-a").press("Enter");
    const rules = page.getByTestId("sheet-cf-rules").getByRole("listitem");
    await expect(rules).toHaveText(["123greater than 4, A1:A3"]);
    await expect(grid.locator("[data-fill]")).toHaveCount(2);
    await expect(grid.locator('[data-fill="A2"]')).toHaveCSS("background-color", "rgb(198, 239, 206)");
    await page.evaluate(() => window.scrollTo(0, 0));
    expect((await new AxeBuilder({ page }).include('[data-testid="sheet-cf"]').analyze()).violations).toEqual([]);

    await page.getByTestId("sheet-cf-edit-0").click();
    await expect(page.getByTestId("sheet-cf-a")).toHaveValue("4");
    await page.getByTestId("sheet-cf-a").fill("8");
    await page.getByTestId("sheet-cf-save").click();
    await expect(rules).toHaveText(["123greater than 8, A1:A3"]);
    await expect(grid.locator("[data-fill]")).toHaveCount(1);

    await page.getByTestId("sheet-cf-condition").selectOption("bar");
    await page.getByTestId("sheet-cf-range").fill("A1:A3");
    await page.getByTestId("sheet-cf-save").click();
    await expect(rules).toHaveCount(2);
    await expect(grid.locator("[data-bar]")).toHaveCount(3);
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "spreadsheet.xlsx")).path)), { styles: true, conditional: true }).sheets[0]!;
    expect(saved.conditional!.map((r) => r.type)).toEqual(["dataBar", "cellIs"]);

    await page.getByTestId("sheet-cf-remove-0").click();
    await expect(grid.locator("[data-bar]")).toHaveCount(0);

    await page.getByTestId("sheet-cf-condition").selectOption("icons");
    await page.getByTestId("sheet-cf-look").selectOption("3Signs");
    await page.getByTestId("sheet-cf-range").fill("A1:A3");
    await page.getByTestId("sheet-cf-save").click();
    await expect(grid.locator("[data-icon]")).toHaveCount(3);
    await expect(grid.locator('[data-icon="A3 3Signs 3"]')).toBeVisible();
    await expect(cell(page, "A1")).toHaveAccessibleName("A1 1, icon 1 of 3");
    await expect(rules.first().locator("svg[viewBox='0 0 16 16']")).toHaveCount(3);

    // The higher of two rules wins; the arrows change which, and the focus follows.
    await page.getByTestId("sheet-cf-condition").selectOption("greaterThan");
    await page.getByTestId("sheet-cf-a").fill("0");
    await page.getByTestId("sheet-cf-look").selectOption("yellow");
    await page.getByTestId("sheet-cf-range").fill("A1:A3");
    await page.getByTestId("sheet-cf-stop").check();
    await page.getByTestId("sheet-cf-save").click();
    await expect(rules.first()).toContainText("greater than 0, A1:A3 (skips later rules)");
    await expect(grid.locator('[data-fill="A3"]')).toHaveCSS("background-color", "rgb(255, 235, 156)");
    await expect(grid.locator("[data-icon]")).toHaveCount(0);
    await page.getByTestId("sheet-cf-down-0").click();
    await expect(page.getByTestId("sheet-cf-down-1")).toBeFocused();
    await expect(grid.locator("[data-icon]")).toHaveCount(3);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("sheet-cf-up-2")).toBeFocused();
    await expect(page.getByTestId("sheet-cf-down-2")).toBeDisabled();
    await expect(grid.locator('[data-fill="A3"]')).toHaveCSS("background-color", "rgb(198, 239, 206)");
    await page.getByTestId("sheet-cf-close").click();
    await expect(page.getByTestId("sheet-cf")).toHaveCount(0);
  });

  test("shows the conditional formatting of XLS files and saves it as XLSX", async ({ page }) => {
    await page.goto("/en/tools/spreadsheet-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "rules.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from(xlsRulesFile()) });
    await expect(cell(page, "A6")).toHaveText("6");
    await expect(page.getByTestId("sheet-grid").locator("[data-fill]")).toHaveCount(2);
    await expect(page.getByTestId("sheet-grid").locator('[data-fill="A5"]')).toHaveCSS("background-color", "rgb(255, 0, 0)");
    await page.getByTestId("sheet-format").selectOption("xlsx");
    const saved = readXlsx(new Uint8Array(readFileSync((await downloadResult(page, "rules.xlsx")).path)), { styles: true, conditional: true }).sheets[0]!;
    expect(saved.conditional).toMatchObject([{ type: "cellIs", formulas: ["=4"], look: { fill: "FF0000" } }]);
  });
});
