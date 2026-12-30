import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { docxToText, readDocx, type Paragraph, type Table } from "../../tools/office/docx";
import { writeDocx } from "../../tools/office/docx-writer";
import type { SheetChart } from "../../tools/office/sheet-charts";
import { readOdt } from "../../tools/office/odt";
import { assertNoFileUpload, downloadResult, recordRequests } from "./helpers";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
// 2×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==", "base64");

async function paste(page: Page, html: string, text: string) {
  await page.getByTestId("doc-editor").evaluate(
    (el, [h, t]) => {
      const data = new DataTransfer();
      data.setData("text/html", h!);
      data.setData("text/plain", t!);
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    [html, text],
  );
}
/** A run's text and the formatting it has, without the keys a reader sets to false. */
const runs = (p: Paragraph) => p.runs.map((r) => Object.fromEntries(Object.entries(r).filter(([k, v]) => v || k === "text")));
const paragraphs = (blocks: (Paragraph | Table)[]) => blocks.filter((b): b is Paragraph => b.type === "p" && b.runs.length > 0);

test.describe("Document editor", () => {
  test("keeps merged cells whole when rows and columns change, and saves them", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    const cell = (text: string, span = 1, down = 1) => ({ blocks: [{ type: "p" as const, heading: 0, runs: [{ text }] }], span, ...(down > 1 ? { down } : {}) });
    const file = writeDocx([{ type: "table", rows: [{ cells: [cell("A", 1, 2), cell("B", 2)] }, { cells: [cell("C"), cell("D")] }] }], new Map(), { font: "Arial", size: 11 });
    const open = () => page.getByTestId("file-input").setInputFiles({ name: "merged.docx", mimeType: DOCX_MIME, buffer: Buffer.from(file) });
    const shape = () => editor.locator("table").evaluate((t: HTMLTableElement) => [...t.rows].map((r) => [...r.cells].map((c) => `${c.innerText.trim() || "-"}${c.colSpan > 1 ? `>${c.colSpan}` : ""}${c.rowSpan > 1 ? `v${c.rowSpan}` : ""}`).join(" ")));
    const change = async (text: string, button: string) => {
      await editor.locator("td", { hasText: text }).click();
      await page.getByTestId(`doc-${button}`).click();
    };
    await open();
    await expect.poll(shape).toEqual(["Av2 B>2", "C D"]);
    await change("B", "addRow");
    await expect.poll(shape).toEqual(["Av3 B>2", "- -", "C D"]);
    await change("C", "addCol");
    await expect.poll(shape).toEqual(["Av3 B>3", "- - -", "C - D"]);
    await change("B", "delRow");
    await expect.poll(shape).toEqual(["Av2 - - -", "C - D"]);
    await change("D", "delCol");
    await expect.poll(shape).toEqual(["Av2 - -", "C -"]);
    const saved = readDocx(new Uint8Array(readFileSync((await downloadResult(page, "merged.docx")).path)));
    const table = saved.blocks.find((b): b is Table => b.type === "table")!;
    expect(table.rows.map((r) => r.cells.map((c) => c.down ?? 1))).toEqual([[2, 1, 1], [1, 1]]);
  });

  test("shows the text of text boxes after their paragraph", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const rtf = String.raw`{\rtf1\ansi\pard Before{\shp{\*\shpinst{\sp{\sn shapeType}{\sv 202}}{\shptxt\pard\qc In {\b the box}\par}}{\shprslt{\*\do\dptxbx{\dptxbxtext\pard In the box\par}}}} it\par After\par}`;
    await page.getByTestId("file-input").setInputFiles({ name: "box.rtf", mimeType: "application/rtf", buffer: Buffer.from(rtf) });
    await expect(page.getByTestId("doc-editor").locator("p")).toHaveText(["Before it", "In the box", "After"]);
    await expect(page.getByTestId("doc-editor").locator("p").nth(1)).toHaveCSS("text-align", "center");
  });

  test("keeps the charts of a file, resized and saved as DOCX and ODT", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const chart: SheetChart = { type: "column", title: "Drinks", legend: "b", series: [{ values: "={5,7,6}", name: "Tea", cats: '={"Jan","Feb","Mar"}', color: "0072B2" }] };
    const file = writeDocx([{ type: "p", heading: 0, runs: [{ text: "Sales " }, { text: "", image: { path: "", alt: "Sales", width: 384, height: 192, chart } }] }], new Map(), { font: "Arial", size: 11 });
    await page.getByTestId("file-input").setInputFiles({ name: "sales.docx", mimeType: DOCX_MIME, buffer: Buffer.from(file) });
    const img = page.getByTestId("doc-editor").locator("img");
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(384);
    await img.click();
    await expect(page.getByTestId("doc-picture-own")).toHaveCount(0);
    await page.getByTestId("doc-picture-width").fill("5.08");
    await page.getByTestId("doc-picture-save").click();
    for (const [ext, read] of [["docx", readDocx], ["odt", readOdt]] as const) {
      await page.getByTestId("doc-format").selectOption(ext);
      const saved = read(new Uint8Array(readFileSync((await downloadResult(page, `sales.${ext}`)).path)));
      const image = saved.blocks.flatMap((b) => (b.type === "p" ? b.runs : [])).find((r) => r.image)!.image!;
      expect(image).toMatchObject({ alt: "Sales", chart });
      expect([image.width, image.height].map((v) => Math.round(v!))).toEqual([192, 96]);
    }
  });

  test("keeps the size of a picture, and changes it and its description", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const file = writeDocx([{ type: "p", heading: 0, runs: [{ text: "Leaf " }, { text: "", image: { path: "leaf", alt: "Leaf", width: 192, height: 48 } }] }], new Map([["leaf", new Uint8Array(PNG)]]), { font: "Arial", size: 11 });
    await page.getByTestId("file-input").setInputFiles({ name: "leaf.docx", mimeType: DOCX_MIME, buffer: Buffer.from(file) });
    const img = page.getByTestId("doc-editor").locator("img");
    await expect.poll(() => img.evaluate((i) => [i.clientWidth, i.clientHeight])).toEqual([192, 48]);
    await img.click();
    await expect(page.getByTestId("doc-picture-width")).toHaveValue("5.08");
    await page.getByTestId("doc-picture-width").fill("2.54");
    await page.getByTestId("doc-picture-alt").fill('Green "leaf"');
    await page.getByTestId("doc-picture-save").click();
    await expect(page.getByTestId("doc-picture-panel")).toHaveCount(0);
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => [i.clientWidth, i.clientHeight, i.alt])).toEqual([96, 24, 'Green "leaf"']);
    const image = async () => {
      const saved = readDocx(new Uint8Array(readFileSync((await downloadResult(page, "leaf.docx")).path)));
      return saved.blocks.flatMap((b) => (b.type === "p" ? b.runs : [])).find((r) => r.image)!.image;
    };
    expect(await image()).toMatchObject({ width: 96, height: 24, alt: 'Green "leaf"' });
    // One step of undo; the picture's own size takes the file's away.
    await page.getByTestId("doc-editor").focus();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => img.evaluate((i) => i.clientWidth)).toBe(192);
    await img.click();
    await page.getByTestId("doc-picture-own").click();
    await page.getByTestId("doc-picture-save").click();
    await expect.poll(() => img.evaluate((i) => i.clientWidth)).toBe(2);
    expect(await image()).not.toHaveProperty("width");
  });

  test("typing and formatting a document, then saving a DOCX that keeps it, uploading nothing", async ({ page, baseURL }) => {
    const requests = recordRequests(page);
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    await editor.click();
    await page.getByTestId("doc-style").selectOption("h1");
    await page.keyboard.type("Report");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("doc-style")).toHaveValue("p");
    await page.keyboard.type("Plain and ");
    await page.getByTestId("doc-bold").click();
    await expect(page.getByTestId("doc-bold")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.type("bold");
    await page.getByTestId("doc-bold").click();
    await page.keyboard.type(" text.");
    await page.keyboard.press("Enter");
    await page.getByTestId("doc-bullets").click();
    await page.keyboard.type("One");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Two");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Visit ");
    await page.getByTestId("doc-link").click();
    await page.getByTestId("doc-link-url").fill("javascript:alert(1)");
    await page.getByTestId("doc-link-apply").click();
    await expect(page.getByTestId("doc-link-error")).toHaveText("Enter a web address (https://\u2026) or an email address.");
    await page.getByTestId("doc-link-url").fill("example.com");
    await page.getByTestId("doc-link-url").press("Enter");
    await expect(editor.locator("a")).toHaveAttribute("href", "https://example.com");

    await page.getByTestId("doc-table").click();
    await page.getByTestId("doc-table-rows").fill("2");
    await page.getByTestId("doc-table-cols").fill("2");
    await page.getByTestId("doc-table-insert").click();
    await expect(editor.locator("td")).toHaveCount(4);
    await editor.locator("td").nth(0).click();
    await page.keyboard.type("Name");
    await editor.locator("td").nth(1).click();
    await page.keyboard.type("Value");
    await page.getByTestId("doc-addRow").click();
    await expect(editor.locator("tr")).toHaveCount(3);
    await expect(page.getByTestId("doc-stats")).toHaveText("12 words \u00b7 66 characters");

    const { path, name } = await downloadResult(page, "document.docx");
    expect(name).toBe("document.docx");
    const doc = readDocx(new Uint8Array(readFileSync(path)));
    const paras = paragraphs(doc.blocks);
    expect(paras[0]).toMatchObject({ heading: 1, runs: [{ text: "Report" }] });
    expect(runs(paras[1]!)).toEqual([{ text: "Plain and " }, { text: "bold", bold: true }, { text: " text." }]);
    expect(paras.slice(2, 4).map((p) => [p.list?.ordered, p.runs.map((r) => r.text).join("")])).toEqual([
      [false, "One"],
      [false, "Two"],
    ]);
    expect(runs(paras[4]!)).toEqual([{ text: "Visit " }, { text: "https://example.com", href: "https://example.com" }]);
    const table = doc.blocks.find((b): b is Table => b.type === "table")!;
    expect(table.rows.map((r) => r.cells.map((c) => paragraphs(c.blocks).map((p) => p.runs[0]!.text).join("")))).toEqual([
      ["Name", "Value"],
      ["", ""],
      ["", ""],
    ]);
    assertNoFileUpload(requests, new URL(baseURL!).origin);
  });

  test("opens a DOCX with a picture, then saves it as ODT and as a web page", async ({ page }) => {
    const docx = Buffer.from(
      writeDocx(
        [
          { type: "p", heading: 2, runs: [{ text: "Quarterly notes" }] },
          { type: "p", heading: 0, align: "center", runs: [{ text: "Centred " }, { text: "italic", italic: true }, { text: "", image: { path: "chart", alt: "Chart" } }] },
          { type: "p", heading: 0, list: { ordered: true, level: 0, numId: "1" }, runs: [{ text: "First" }] },
          { type: "p", heading: 0, list: { ordered: true, level: 1, numId: "1" }, runs: [{ text: "Nested" }] },
        ],
        new Map([["chart", new Uint8Array(PNG)]]),
        { font: "Arial", size: 11, title: "Notes 2026" },
      ),
    );
    await page.goto("/en/tools/docx-visual-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "notes.docx", mimeType: DOCX_MIME, buffer: docx });
    await expect(page.getByTestId("doc-opened")).toHaveText("notes.docx opened.");
    const editor = page.getByTestId("doc-editor");
    await expect(editor.locator("h2")).toHaveText("Quarterly notes");
    await expect(editor.locator("p").first()).toHaveAttribute("style", "text-align: center");
    await expect(editor.locator("img")).toHaveAttribute("alt", "Chart");
    await expect(editor.locator("ol ol li")).toHaveText("Nested");
    await expect(page.getByTestId("doc-title")).toHaveValue("Notes 2026");

    // Add to the end of the heading, then save as ODT.
    await editor.locator("h2").click();
    await editor.locator("h2").evaluate((h) => {
      const range = document.createRange();
      range.selectNodeContents(h);
      range.collapse(false);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    });
    await page.keyboard.type(" (draft)");
    await page.getByTestId("doc-format").selectOption("odt");
    const odt = await downloadResult(page, "notes.odt");
    expect(odt.name).toBe("notes.odt");
    const back = readOdt(new Uint8Array(readFileSync(odt.path)));
    expect(back.title).toBe("Notes 2026");
    expect(docxToText(back, { listMarkers: true })).toBe("Quarterly notes (draft)\nCentred italic\n1. First\n  1. Nested\n");
    expect(back.media).toHaveLength(1);

    await page.getByTestId("doc-format").selectOption("html");
    const html = await downloadResult(page, "notes.html");
    expect(html.name).toBe("notes.html");
    const page2 = readFileSync(html.path, "utf8");
    expect(page2).toContain("<title>Notes 2026</title>");
    expect(page2).toContain("<h2>Quarterly notes (draft)</h2>");
    expect(page2).toContain('<p style="text-align: center">Centred <i>italic</i><img src="data:image/png;base64,');
    expect(page2).toContain("<ol><li>First<ol><li>Nested</li></ol></li></ol>");
  });

  test("Turkish page: pasting from a word processor keeps the structure and drops the rest, then saves text", async ({ page }) => {
    await page.goto("/tr/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    await editor.click();
    await paste(
      page,
      '<html><head><style>.x{color:red}</style></head><body><h1 class="MsoTitle" style="color:red">Toplantı notları</h1><p style="font-family:Calibri" onclick="alert(1)">Katılımcılar: <b>Ayşe</b> ve <i>Mehmet</i>.</p><ol><li>Bütçe</li><li>Takvim</li></ol><script>alert(1)</script><p><a href="javascript:alert(1)">tehlikeli</a> <a href="https://example.com/rapor">rapor</a></p></body></html>',
      "Toplantı notları",
    );
    await expect(editor.locator("h1")).toHaveText("Toplantı notları");
    const html = await editor.innerHTML();
    expect(html).not.toMatch(/style=|class=|onclick|script|javascript/);
    await expect(editor.locator("a")).toHaveCount(1);
    await expect(editor.locator("ol li")).toHaveCount(2);
    await expect(page.getByTestId("doc-stats")).toHaveText("10 kelime \u00b7 71 karakter");

    // Undo removes the paste.
    await page.getByTestId("doc-undo").click();
    await expect(editor.locator("h1")).toHaveCount(0);
    await page.getByTestId("doc-redo").click();
    await expect(editor.locator("h1")).toHaveText("Toplantı notları");

    await page.getByTestId("doc-format").selectOption("txt");
    const { path, name } = await downloadResult(page, "belge.txt");
    expect(name).toBe("belge.txt");
    expect(readFileSync(path, "utf8")).toBe("Toplantı notları\nKatılımcılar: Ayşe ve Mehmet.\n1. Bütçe\n2. Takvim\ntehlikeli rapor\n");
  });

  test("finds and replaces text with Ctrl+F and Ctrl+H, across formatting, keeping it", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    await editor.click();
    await paste(page, "<h1>The cat report</h1><p>One <b>ca</b>t, two cats and a Cat.</p><ul><li>concatenate</li></ul>", "");
    await page.keyboard.press("ControlOrMeta+f");
    const query = page.getByTestId("doc-find-query");
    const status = page.getByTestId("doc-find-status");
    await expect(query).toBeFocused();
    await query.fill("cat");
    // The caret is at the end, so the first match after it is the first of all.
    await expect(status).toHaveText("1 of 5");
    await query.press("Enter");
    await expect(status).toHaveText("2 of 5");
    await query.press("Shift+Enter");
    await query.press("Shift+Enter");
    await expect(status).toHaveText("5 of 5");
    await page.getByTestId("doc-find-case").check();
    await expect(status).toHaveText("4 of 4");
    await page.getByTestId("doc-find-case").uncheck();
    await page.getByTestId("doc-find-whole").check();
    await expect(status).toHaveText("1 of 3");
    await query.fill("dog");
    await expect(status).toHaveText("No matches");
    await query.fill("cat");
    // Escape goes back to the document with the match selected.
    await query.press("Escape");
    await expect(page.getByTestId("doc-find-bar")).toHaveCount(0);
    await expect(editor).toBeFocused();
    expect(await page.evaluate(() => document.getSelection()!.toString())).toBe("cat");

    await page.keyboard.press("ControlOrMeta+h");
    await expect(status).toHaveText("1 of 3");
    await page.getByTestId("doc-replace-with").fill("dog");
    await page.getByTestId("doc-replace").click();
    await expect(editor.locator("h1")).toHaveText("The dog report");
    await expect(status).toHaveText("1 of 2");
    await page.getByTestId("doc-replace-all").click();
    await expect(status).toHaveText("Replaced 2");
    const text = async () => (await editor.innerText()).replace(/\u00a0/g, " ");
    expect(await text()).toContain("One dog, two cats and a dog.");
    // The match that ran across bold and plain text became bold, like its first letter.
    await expect(editor.locator("b")).toHaveText("dog");
    // Each replacement is a step of undo: the last one made (the first match) comes back first.
    await page.getByTestId("doc-undo").click();
    expect(await text()).toContain("One cat, two cats and a dog.");
    await expect(status).toHaveText("1 of 1");
    await page.getByTestId("doc-find-close").click();
    await expect(page.getByTestId("doc-find-bar")).toHaveCount(0);

    const { path } = await downloadResult(page, "document.docx");
    const saved = docxToText(readDocx(new Uint8Array(readFileSync(path)))).replace(/\u00a0/g, " ");
    expect(saved).toContain("The dog report");
    expect(saved).toContain("One cat, two cats and a dog.");
    expect(saved).toContain("concatenate");
  });

  test("colours and highlights text, keeping them in the saved DOCX and when it is opened again, on a white page in either theme", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    await editor.click();
    await page.keyboard.type("Plain red marked blue.");
    /** Selects the first occurrence of a word on the page. */
    const select = (word: string) =>
      editor.evaluate((el, w) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = n.textContent!.indexOf(w);
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(n, at);
          r.setEnd(n, at + w.length);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(r);
          return;
        }
      }, word);

    await select("red");
    await page.getByTestId("doc-color").click();
    await expect(page.getByTestId("doc-color-panel")).toBeVisible();
    await page.getByTestId("doc-swatch-C00000").click();
    await expect(page.getByTestId("doc-color-panel")).toBeHidden();
    await expect(editor.getByText("red", { exact: true })).toHaveCSS("color", "rgb(192, 0, 0)");
    await select("marked");
    await page.getByTestId("doc-highlight").click();
    await expect(page.getByTestId("doc-color-none")).toHaveText("No highlight");
    await page.getByTestId("doc-swatch-FFFF00").click();
    await expect(editor.getByText("marked", { exact: true })).toHaveCSS("background-color", "rgb(255, 255, 0)");
    // A colour of one's own, applied when the picker closes.
    await select("blue");
    await page.getByTestId("doc-color").click();
    await page.getByTestId("doc-color-custom").fill("#1f4e79");
    await expect(editor.getByText("blue", { exact: true })).toHaveCSS("color", "rgb(31, 78, 121)");
    // Automatic takes a colour away again.
    await select("Plain");
    await page.getByTestId("doc-color").click();
    await page.getByTestId("doc-swatch-C00000").click();
    await select("Plain");
    await page.getByTestId("doc-color").click();
    await page.getByTestId("doc-color-none").click();

    const { path } = await downloadResult(page, "document.docx");
    const saved = readFileSync(path);
    const doc = readDocx(new Uint8Array(saved));
    expect(runs(paragraphs(doc.blocks)[0]!)).toEqual([
      { text: "Plain " },
      { text: "red", color: "C00000" },
      { text: " " },
      { text: "marked", highlight: "FFFF00" },
      { text: " " },
      { text: "blue", color: "1F4E79" },
      { text: "." },
    ]);

    await page.reload();
    await page.getByTestId("file-input").setInputFiles({ name: "colours.docx", mimeType: DOCX_MIME, buffer: saved });
    await expect(page.getByTestId("doc-opened")).toHaveText("colours.docx opened.");
    await expect(editor.getByText("red", { exact: true })).toHaveCSS("color", "rgb(192, 0, 0)");
    await expect(editor.getByText("marked", { exact: true })).toHaveCSS("background-color", "rgb(255, 255, 0)");
    // The page stays white paper with dark text in the dark theme.
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await expect(editor).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(editor.getByText("Plain", { exact: false })).toHaveCSS("color", "rgb(21, 21, 28)");
  });

  test("sizes text from the size menu, keeping the sizes in the saved DOCX and taking an opened file's own size", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    await editor.click();
    await page.keyboard.type("Body text with a big word and small print.");
    // The page is drawn in the document's size (11 points).
    await expect(editor).toHaveCSS("font-size", /^14\.66/);
    const select = (word: string) =>
      editor.evaluate((el, w) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = n.textContent!.indexOf(w);
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(n, at);
          r.setEnd(n, at + w.length);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(r);
          return;
        }
      }, word);
    const menu = page.getByTestId("doc-font-size");
    await expect(menu.locator("option").nth(3)).toHaveText("Document size (11 pt)");
    await select("big");
    await menu.selectOption("6");
    await expect(editor.getByText("big", { exact: true })).toHaveCSS("font-size", "32px");
    await select("small print");
    await menu.selectOption("1");
    await expect(editor.getByText("small print", { exact: true })).toHaveCSS("font-size", /^10\.66/);
    // The menu shows the size of the text at the caret.
    await select("big");
    await expect(menu.locator("option").first()).toHaveText("24 pt");

    const { path } = await downloadResult(page, "document.docx");
    const saved = readFileSync(path);
    expect(runs(paragraphs(readDocx(new Uint8Array(saved)).blocks)[0]!)).toEqual([{ text: "Body text with a " }, { text: "big", size: 24 }, { text: " word and " }, { text: "small print", size: 8 }, { text: "." }]);

    // A file written in 12 points opens in its own size, with its larger text kept.
    const twelve = writeDocx([{ type: "p", heading: 0, runs: [{ text: "Twelve point body text, " }, { text: "twenty", size: 20 }] }], new Map(), { font: "Calibri", size: 12 });
    await page.reload();
    await page.getByTestId("file-input").setInputFiles({ name: "twelve.docx", mimeType: DOCX_MIME, buffer: Buffer.from(twelve) });
    await expect(page.getByTestId("doc-size")).toHaveValue("12");
    await expect(editor).toHaveCSS("font-size", "16px");
    await expect(editor.getByText("twenty", { exact: true })).toHaveCSS("font-size", /^26\.66/);
  });

  test("sets fonts from the font menu, keeping them in the saved DOCX and taking an opened file's own font", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    await editor.click();
    await page.keyboard.type("Body text with a Georgia word.");
    const select = (word: string) =>
      editor.evaluate((el, w) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const at = n.textContent!.indexOf(w);
          if (at < 0) continue;
          const r = document.createRange();
          r.setStart(n, at);
          r.setEnd(n, at + w.length);
          getSelection()!.removeAllRanges();
          getSelection()!.addRange(r);
          return;
        }
      }, word);
    const menu = page.getByTestId("doc-font-name");
    await expect(menu.locator("option").nth(1)).toHaveText("Document font (Calibri)");
    await select("Georgia");
    await menu.selectOption("Georgia");
    await expect(editor.getByText("Georgia", { exact: true })).toHaveCSS("font-family", "Georgia");
    await expect(menu.locator("option").first()).toHaveText("Georgia");

    const { path } = await downloadResult(page, "document.docx");
    expect(runs(paragraphs(readDocx(new Uint8Array(readFileSync(path))).blocks)[0]!)).toEqual([{ text: "Body text with a " }, { text: "Georgia", font: "Georgia" }, { text: " word." }]);

    // A file written in a font the menus don't list opens in it, with text in other fonts kept.
    const garamond = writeDocx([{ type: "p", heading: 0, runs: [{ text: "Garamond body text, " }, { text: "Arial", font: "Arial" }] }], new Map(), { font: "Garamond", size: 11 });
    await page.reload();
    await page.getByTestId("file-input").setInputFiles({ name: "garamond.docx", mimeType: DOCX_MIME, buffer: Buffer.from(garamond) });
    await expect(page.getByTestId("doc-font")).toHaveValue("Garamond");
    await expect(editor).toHaveCSS("font-family", "Garamond, sans-serif");
    await expect(editor.getByText("Arial", { exact: true })).toHaveCSS("font-family", "Arial");
    // The document's font, chosen for text in another font, follows the document.
    await select("Arial");
    await menu.selectOption("inherit");
    await expect(editor.getByText("Arial", { exact: true })).toHaveCSS("font-family", "Garamond, sans-serif");
    const { path: again } = await downloadResult(page, "garamond.docx");
    const doc = readDocx(new Uint8Array(readFileSync(again)));
    expect(doc.font).toBe("Garamond");
    expect(runs(paragraphs(doc.blocks)[0]!)).toEqual([{ text: "Garamond body text, Arial" }]);
  });

  test("starts new pages with Ctrl+Enter and the toolbar, keeping them in DOCX, ODT and HTML files and when one is opened", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    await editor.click();
    await page.keyboard.type("Cover");
    await page.keyboard.press("ControlOrMeta+Enter");
    const marks = editor.locator("hr");
    await expect(marks).toHaveCount(1);
    // The caret is on the new page, and the mark is labelled.
    await page.keyboard.type("Chapter one");
    await expect(editor.locator("hr + p")).toHaveText("Chapter one");
    expect(await marks.first().evaluate((el) => getComputedStyle(el, "::after").content)).toBe('"Page break"');
    await page.keyboard.press("Enter");
    await page.keyboard.type("Middle text");
    // The caret at a paragraph's start or end (Home and End don't move it on every system).
    const caret = (p: ReturnType<typeof editor.locator>, end: boolean) =>
      p.evaluate((el, atEnd) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(!atEnd);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
      }, end);
    await caret(editor.locator("p").last(), false);
    await page.getByTestId("doc-page-break").click();
    await expect(marks).toHaveCount(2);
    await page.keyboard.type("The ");
    await expect(editor.locator("hr + p").nth(1)).toHaveText("The Middle text");
    // In a list, the break goes after it.
    await caret(editor.locator("p").last(), true);
    await page.keyboard.press("Enter");
    await page.getByTestId("doc-bullets").click();
    await page.keyboard.type("Item");
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.type("After the list");
    await expect(editor.locator("li")).toHaveText(["Item"]);
    await expect(marks).toHaveCount(3);
    expect(await marks.last().evaluate((hr) => [hr.previousElementSibling!.textContent, hr.nextElementSibling!.textContent])).toEqual(["Item", "After the list"]);
    await expect(page.getByTestId("doc-stats")).toHaveText("10 words \u00b7 49 characters");

    const blocks = (bs: (Paragraph | Table)[]) => bs.map((b) => [b.type === "p" ? b.runs.map((r) => r.text).join("") : "[table]", !!b.pageBreak]);
    const expected = [
      ["Cover", false],
      ["Chapter one", true],
      ["The Middle text", true],
      ["Item", false],
      ["After the list", true],
    ];
    const { path } = await downloadResult(page, "document.docx");
    const saved = readFileSync(path);
    expect(blocks(readDocx(new Uint8Array(saved)).blocks)).toEqual(expected);
    await page.getByTestId("doc-format").selectOption("odt");
    const odt = await downloadResult(page, "document.odt");
    expect(blocks(readOdt(new Uint8Array(readFileSync(odt.path))).blocks)).toEqual(expected);
    await page.getByTestId("doc-format").selectOption("html");
    const html = readFileSync((await downloadResult(page, "document.html")).path, "utf8");
    expect(html.split('<hr style="break-after: page">').length - 1).toBe(3);

    // Backspace at the start of a page removes its break, and an opened file shows its breaks.
    await caret(editor.locator("hr + p").nth(1), false);
    await page.keyboard.press("Backspace");
    await expect(marks).toHaveCount(2);
    await expect(editor.locator("hr + p")).toHaveText(["Chapter one", "After the list"]);
    await expect(editor.locator("hr + p + p")).toHaveText(["The Middle text"]);
    await page.reload();
    await page.getByTestId("file-input").setInputFiles({ name: "pages.docx", mimeType: DOCX_MIME, buffer: saved });
    await expect(page.getByTestId("doc-opened")).toHaveText("pages.docx opened.");
    await expect(marks).toHaveCount(3);
    await expect(editor.locator("hr + p")).toHaveText(["Chapter one", "The Middle text", "After the list"]);
  });

  test("chooses the paper, orientation and margins, keeping an opened file's own, for DOCX, ODT and HTML", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    const paper = page.getByTestId("doc-paper");
    const orientation = page.getByTestId("doc-orientation");
    const margins = page.getByTestId("doc-margins");
    await expect(paper).toHaveValue("a4");
    await expect(orientation).toHaveValue("portrait");
    await expect(margins).toHaveValue("normal");
    await expect(paper.locator("option:checked")).toHaveText("A4 (210 × 297 mm)");
    await page.getByTestId("doc-editor").click();
    await page.keyboard.type("Pages");
    await paper.selectOption("letter");
    await orientation.selectOption("landscape");
    await margins.selectOption("narrow");
    const letter = { width: 792, height: 612, top: 36, right: 36, bottom: 36, left: 36 };
    const docx = await downloadResult(page, "document.docx");
    expect(readDocx(new Uint8Array(readFileSync(docx.path))).page).toEqual(letter);
    await page.getByTestId("doc-format").selectOption("odt");
    expect(readOdt(new Uint8Array(readFileSync((await downloadResult(page, "document.odt")).path))).page).toEqual(letter);
    await page.getByTestId("doc-format").selectOption("html");
    // Printed, the page's own margins are the only ones.
    const html = readFileSync((await downloadResult(page, "document.html")).path, "utf8");
    expect(html).toContain("@media print{body{max-width:none;margin:0;padding:0}");
    expect(html).toContain("@page{size:279.4mm 215.9mm;margin:12.7mm 12.7mm 12.7mm 12.7mm}");

    // A file's own paper and margins are kept, shown as they are, and turn with the paper.
    const own = { width: 500, height: 700, top: 56.7, right: 42.5, bottom: 56.7, left: 85 };
    const file = writeDocx([{ type: "p", heading: 0, runs: [{ text: "Own page" }] }], new Map(), { font: "Calibri", size: 11, page: own });
    await page.getByTestId("file-input").setInputFiles({ name: "own.docx", mimeType: DOCX_MIME, buffer: Buffer.from(file) });
    await expect(page.getByTestId("doc-opened")).toHaveText("own.docx opened.");
    await page.getByTestId("doc-format").selectOption("docx");
    await expect(paper).toHaveValue("file");
    await expect(paper.locator("option:checked")).toHaveText("As in the file (176 × 247 mm)");
    await expect(orientation).toHaveValue("portrait");
    await expect(margins).toHaveValue("file");
    await expect(margins.locator("option:checked")).toHaveText("As in the file (top 20, right 15, bottom 20, left 30 mm)");
    expect(readDocx(new Uint8Array(readFileSync((await downloadResult(page, "document.docx")).path))).page).toEqual(own);
    await paper.selectOption("a5");
    await orientation.selectOption("landscape");
    await expect(paper).toHaveValue("a5");
    await expect(paper.locator('option[value="file"]')).toHaveCount(0);
    await expect(margins.locator("option:checked")).toHaveText("As in the file (top 30, right 20, bottom 15, left 20 mm)");
    expect(readDocx(new Uint8Array(readFileSync((await downloadResult(page, "document.docx")).path))).page).toEqual({ width: 595.3, height: 419.5, top: 85, right: 56.7, bottom: 42.5, left: 56.7 });
    await margins.selectOption("wide");
    await expect(margins.locator('option[value="file"]')).toHaveCount(0);
    expect(readDocx(new Uint8Array(readFileSync((await downloadResult(page, "document.docx")).path))).page).toEqual({ width: 595.3, height: 419.5, top: 72, right: 144, bottom: 72, left: 144 });
  });

  test("prints the document alone on its paper, from the button and Ctrl+P", async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { prints: number }).prints = 0;
      window.print = () => {
        (window as unknown as { prints: number }).prints++;
      };
    });
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    await editor.click();
    await page.keyboard.type("First page");
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.type("Second page");
    await page.getByTestId("doc-paper").selectOption("a5");
    await page.getByTestId("doc-orientation").selectOption("landscape");
    const copy = page.getByTestId("doc-print-copy");
    await expect(copy).toHaveCount(0);
    await page.getByTestId("doc-print").click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { prints: number }).prints)).toBe(1);
    await expect(copy.locator("p")).toHaveText(["First page", "Second page"]);
    await expect(copy.locator("hr")).toHaveCount(1);
    expect(await copy.locator("style").textContent()).toBe("@page{size:210mm 148mm;margin:25.4mm 25.4mm 25.4mm 25.4mm}");
    // On screen the copy is hidden; printed, it is all there is.
    await expect(copy).toBeHidden();
    await page.emulateMedia({ media: "print" });
    await expect(copy).toBeVisible();
    await expect(editor).toBeHidden();
    await expect(page.locator("header").first()).toBeHidden();
    expect(await copy.locator("hr").evaluate((hr) => getComputedStyle(hr, "::after").content)).toBe("none");
    await page.emulateMedia({ media: "screen" });
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await expect(copy).toHaveCount(0);
    await editor.click();
    await page.keyboard.press("ControlOrMeta+p");
    await expect.poll(() => page.evaluate(() => (window as unknown as { prints: number }).prints)).toBe(2);
    await expect(copy.locator("p")).toHaveText(["First page", "Second page"]);
  });

  test("adds a header, a footer and page numbers, keeping them in DOCX and ODT files, HTML and print", async ({ page }) => {
    await page.addInitScript(() => {
      window.print = () => undefined;
    });
    await page.goto("/en/tools/docx-visual-editor/");
    await page.getByTestId("doc-editor").click();
    await page.keyboard.type("Body text");
    await page.getByTestId("doc-header-left").fill("Annual report");
    await page.getByTestId("doc-page-numbers").click();
    await expect(page.getByTestId("doc-footer-center")).toHaveValue("{page} / {pages}");
    await page.getByTestId("doc-skip-first").check();

    const running = { header: { left: "Annual report" }, footer: { center: "{page} / {pages}" }, skipFirst: true };
    const docx = readFileSync((await downloadResult(page, "running.docx")).path);
    expect(readDocx(new Uint8Array(docx)).running).toEqual(running);
    await page.getByTestId("doc-format").selectOption("odt");
    const odt = readFileSync((await downloadResult(page, "running.odt")).path);
    expect(readOdt(new Uint8Array(odt)).running).toEqual(running);
    await page.getByTestId("doc-format").selectOption("html");
    const html = readFileSync((await downloadResult(page, "running.html")).path, "utf8");
    expect(html).toContain('@top-left{content:"Annual report"');
    expect(html).toContain('@bottom-center{content:counter(page) " / " counter(pages)');
    expect(html).toContain("@page:first{");
    await page.getByTestId("doc-print").click();
    await expect.poll(() => page.getByTestId("doc-print-copy").locator("style").textContent()).toContain('@top-left{content:"Annual report"');
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));

    // Plain text has no pages, so nothing to set.
    await page.getByTestId("doc-format").selectOption("txt");
    await expect(page.getByTestId("doc-running")).toHaveCount(0);
    await page.getByTestId("doc-format").selectOption("docx");

    // A file without them clears them; one with them brings its own.
    page.on("dialog", (d) => void d.accept());
    await page.getByTestId("file-input").setInputFiles({ name: "plain.txt", mimeType: "text/plain", buffer: Buffer.from("Plain") });
    await expect(page.getByTestId("doc-editor")).toHaveText("Plain");
    await expect(page.getByTestId("doc-header-left")).toHaveValue("");
    await expect(page.getByTestId("doc-skip-first")).not.toBeChecked();
    await page.getByTestId("file-input").setInputFiles({ name: "own.docx", mimeType: DOCX_MIME, buffer: docx });
    await expect(page.getByTestId("doc-header-left")).toHaveValue("Annual report");
    await expect(page.getByTestId("doc-footer-center")).toHaveValue("{page} / {pages}");
    await expect(page.getByTestId("doc-skip-first")).toBeChecked();
  });

  test("adds and changes comments, saving them in DOCX and ODT but not in web pages, text and print", async ({ page }) => {
    await page.addInitScript(() => {
      window.print = () => undefined;
    });
    await page.goto("/en/tools/docx-visual-editor/");
    const comment = { author: "Ann", date: "2026-03-04T05:06:07" };
    const file = writeDocx([{ type: "p", heading: 0, runs: [{ text: "Draft" }, { text: "", note: { text: "Too short?", comment } }] }], new Map(), { font: "Arial", size: 11 });
    await page.getByTestId("file-input").setInputFiles({ name: "draft.docx", mimeType: DOCX_MIME, buffer: Buffer.from(file) });
    const editor = page.getByTestId("doc-editor");
    const list = page.getByTestId("doc-notes").getByRole("listitem");
    await expect(list).toHaveText(["#1Ann: Too short?"]);

    // Changing a comment keeps its writer; a new one has none.
    await list.getByRole("button").click();
    await expect(page.getByTestId("doc-note-kind")).toHaveValue("comment");
    await page.getByTestId("doc-note-text").fill("Longer, please");
    await page.getByTestId("doc-note-apply").click();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" text");
    await page.getByTestId("doc-note").click();
    await page.getByTestId("doc-note-text").fill("Mine");
    await page.getByTestId("doc-note-kind").selectOption("comment");
    await page.getByTestId("doc-note-apply").click();
    await expect(list).toHaveText(["#1Ann: Longer, please", "#2Mine"]);

    const expected = [{ text: "Draft" }, { text: "", note: { text: "Longer, please", comment } }, { text: " text" }, { text: "", note: { text: "Mine", comment: {} } }];
    expect(runs(paragraphs(readDocx(new Uint8Array(readFileSync((await downloadResult(page, "draft.docx")).path))).blocks)[0]!)).toEqual(expected);
    await page.getByTestId("doc-format").selectOption("odt");
    expect(runs(paragraphs(readOdt(new Uint8Array(readFileSync((await downloadResult(page, "draft.odt")).path))).blocks)[0]!)).toEqual(expected);
    for (const kind of ["html", "txt"]) {
      await page.getByTestId("doc-format").selectOption(kind);
      const saved = readFileSync((await downloadResult(page, `draft.${kind}`)).path, "utf8");
      expect(saved).toContain("Draft text");
      expect(saved).not.toMatch(/Longer|Mine|Ann/);
    }
    await page.getByTestId("doc-print").click();
    await expect(page.getByTestId("doc-print-copy")).toHaveText("Draft text");
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  });

  test("adds, changes and removes footnotes and endnotes, keeping them in DOCX, ODT, HTML, text and print", async ({ page }) => {
    await page.addInitScript(() => {
      window.print = () => undefined;
    });
    await page.goto("/en/tools/docx-visual-editor/");
    const editor = page.getByTestId("doc-editor");
    const list = page.getByTestId("doc-notes").getByRole("listitem");
    await editor.click();
    await page.keyboard.type("Water boils at 100 degrees");
    await expect(page.getByTestId("doc-notes")).toHaveCount(0);

    // From the toolbar, then from the keyboard; typing goes on after the number.
    await page.getByTestId("doc-note").click();
    await expect(page.getByTestId("doc-note-text")).toBeFocused();
    await expect(page.getByTestId("doc-note-apply")).toBeDisabled();
    await page.getByTestId("doc-note-text").fill("At sea level");
    await page.getByTestId("doc-note-apply").click();
    await expect(page.getByTestId("doc-note-panel")).toHaveCount(0);
    await page.keyboard.type(" and freezes at 0");
    await page.keyboard.press("ControlOrMeta+Alt+KeyF");
    await page.getByTestId("doc-note-text").fill("Celsius");
    await page.getByTestId("doc-note-kind").selectOption("end");
    await page.keyboard.press("Tab");
    await page.getByTestId("doc-note-text").press("ControlOrMeta+Enter");
    await page.keyboard.type(".");
    await expect(list).toHaveText(["1At sea level", "iCelsius"]);
    await expect(editor).toHaveText("Water boils at 100 degrees and freezes at 0.");
    await expect(page.getByTestId("doc-stats")).toHaveText("9 words · 44 characters");

    // A click on the number, or on the note in the list, opens it; undo takes a change back.
    await editor.locator("img[data-note]").first().click();
    await expect(page.getByTestId("doc-note-text")).toHaveValue("At sea level");
    await page.getByTestId("doc-note-text").fill("At sea level\nLess on a mountain");
    await page.getByTestId("doc-note-apply").click();
    await expect(list.first()).toHaveText("1At sea level\nLess on a mountain");
    await page.getByTestId("doc-undo").click();
    await expect(list.first()).toHaveText("1At sea level");
    await page.getByTestId("doc-redo").click();
    await expect(list.first()).toHaveText("1At sea level\nLess on a mountain");

    const expected = [
      { text: "Water boils at 100 degrees" },
      { text: "", note: { text: "At sea level\nLess on a mountain" } },
      { text: " and freezes at 0" },
      { text: "", note: { text: "Celsius", end: true } },
      { text: "." },
    ];
    const docx = readFileSync((await downloadResult(page, "document.docx")).path);
    expect(runs(paragraphs(readDocx(new Uint8Array(docx)).blocks)[0]!)).toEqual(expected);
    await page.getByTestId("doc-format").selectOption("odt");
    const odt = readFileSync((await downloadResult(page, "document.odt")).path);
    expect(runs(paragraphs(readOdt(new Uint8Array(odt)).blocks)[0]!)).toEqual(expected);
    await page.getByTestId("doc-format").selectOption("html");
    const html = readFileSync((await downloadResult(page, "document.html")).path, "utf8");
    expect(html).toContain('<li id="footnote-1">At sea level<br>Less on a mountain <a href="#footnote-1-ref">');
    await page.getByTestId("doc-format").selectOption("txt");
    expect(readFileSync((await downloadResult(page, "document.txt")).path, "utf8")).toBe("Water boils at 100 degrees[1] and freezes at 0[i].\n\n[1] At sea level\nLess on a mountain\n[i] Celsius\n");
    await page.getByTestId("doc-print").click();
    await expect(page.getByTestId("doc-print-copy").locator("sup")).toHaveText(["1", "i"]);
    await expect(page.getByTestId("doc-print-copy").locator("section li")).toHaveCount(2);
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));

    // Between letters and in a list, the number goes exactly where the caret is, and the others count on.
    await page.getByTestId("doc-format").selectOption("docx");
    await editor.evaluate((el) => {
      el.innerHTML = "<p>Water and</p><ul><li>Point</li></ul>";
    });
    const noteAt = async (selector: string, offset: number, text: string) => {
      await editor.evaluate((el, [sel, at]) => document.getSelection()!.collapse(el.querySelector(sel as string)!.firstChild, at as number), [selector, offset] as const);
      await page.getByTestId("doc-note").click();
      await page.getByTestId("doc-note-text").fill(text);
      await page.getByTestId("doc-note-kind").selectOption("foot");
      await page.getByTestId("doc-note-apply").click();
    };
    await noteAt("li", 2, "In the list");
    await noteAt("p", 3, "In the word");
    await expect(list).toHaveText(["1In the word", "2In the list"]);
    await expect.poll(() => editor.locator("img[data-note]").evaluateAll((all) => all.map((i) => i.getAttribute("alt")))).toEqual(["1", "2"]);
    const placed = readDocx(new Uint8Array(readFileSync((await downloadResult(page, "document.docx")).path)));
    expect(paragraphs(placed.blocks).map((p) => p.runs.map((r) => (r.note ? `[${r.note.text}]` : r.text)).join(""))).toEqual(["Wat[In the word]er and", "Po[In the list]int"]);

    await page.getByTestId("doc-notes").getByRole("button", { name: "In the word" }).click();
    await page.getByTestId("doc-note-remove").click();
    await expect(list).toHaveText(["1In the list"]);
    await expect(editor).toHaveText("Water andPoint");

    // A note alone in a table's cell goes without the table.
    await editor.evaluate((el) => {
      el.innerHTML = "<table><tbody><tr><td><br></td><td>B</td></tr></tbody></table>";
    });
    await noteAt("tr", 0, "In a cell");
    await expect(editor.locator("td").first().locator("img[data-note]")).toHaveCount(1);
    await page.getByTestId("doc-notes").getByRole("button").first().click();
    await page.getByTestId("doc-note-remove").click();
    await expect(page.getByTestId("doc-notes")).toHaveCount(0);
    await expect(editor.locator("td")).toHaveCount(2);

    // Opened again, the notes are there.
    page.on("dialog", (d) => void d.accept());
    await page.getByTestId("file-input").setInputFiles({ name: "notes.docx", mimeType: DOCX_MIME, buffer: docx });
    await expect(list).toHaveText(["1At sea level\nLess on a mountain", "iCelsius"]);
    await page.getByTestId("doc-notes").getByRole("button").first().click();
    await expect(page.getByTestId("doc-note-panel")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations).toEqual([]);
    await page.getByTestId("doc-note-text").press("Escape");
    await expect(page.getByTestId("doc-note-panel")).toHaveCount(0);
  });

  test("is accessible while a document is being edited", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    await page.getByTestId("doc-editor").click();
    await page.keyboard.type("Hello");
    await page.getByTestId("doc-table").click();
    await page.getByTestId("doc-table-insert").click();
    await page.getByTestId("doc-editor").locator("td").first().click();
    await expect(page.getByTestId("doc-addRow")).toBeVisible();
    await page.getByTestId("doc-link").click();
    let results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations).toEqual([]);
    await page.getByTestId("doc-color").click();
    await expect(page.getByTestId("doc-color-panel")).toBeVisible();
    results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations).toEqual([]);
    await page.getByTestId("doc-find").click();
    await page.getByTestId("doc-find-query").fill("Hello");
    await expect(page.getByTestId("doc-find-status")).toHaveText("1 of 1");
    results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations).toEqual([]);
  });

  test("refuses files that aren't documents", async ({ page }) => {
    await page.goto("/en/tools/docx-visual-editor/");
    await page.getByTestId("file-input").setInputFiles({ name: "broken.docx", mimeType: DOCX_MIME, buffer: Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0, 0]) });
    await expect(page.getByTestId("doc-error")).toContainText("broken.docx");
    await page.getByTestId("file-input").setInputFiles({ name: "image.png", mimeType: "image/png", buffer: PNG });
    await expect(page.getByTestId("doc-error")).toHaveText("image.png isn't a document this editor can open (DOCX, ODT, DOC, RTF, HTML, Markdown or text).");
  });
});
