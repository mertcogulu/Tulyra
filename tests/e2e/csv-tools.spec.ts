import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { assertNoFileUpload, recordRequests } from "./helpers";

test.describe("CSV tools", () => {
  test("CSV to JSON: example, options, problems, file and download without uploading", async ({ page, baseURL }) => {
    const requests = recordRequests(page);
    await page.goto("/en/tools/csv-to-json/");
    await expect(page.getByTestId("csv-summary")).toHaveText("2 rows · 4 columns · delimiter: Comma (,)");
    expect(JSON.parse(await page.getByTestId("csv-output").inputValue())).toEqual([
      { id: 1, name: "Ada Lovelace", city: "London", active: true },
      { id: 2, name: "Doe, Jane", city: "Paris", active: false },
    ]);
    await page.getByTestId("csv-infer").uncheck();
    await page.getByTestId("csv-pretty").uncheck();
    await expect(page.getByTestId("csv-output")).toHaveValue('[{"id":"1","name":"Ada Lovelace","city":"London","active":"true"},{"id":"2","name":"Doe, Jane","city":"Paris","active":"false"}]\n');

    await page.getByTestId("csv-input").fill('a;b\n1;"never closed\n2;3');
    await expect(page.getByTestId("csv-summary")).toContainText("Semicolon (;)");
    await expect(page.getByTestId("csv-problems")).toContainText("Line 2: a quoted field is never closed");

    const path = join(tmpdir(), "people-tulyra.csv");
    await writeFile(path, "﻿name,age\r\nAyşe,30\r\n");
    await page.getByTestId("text-file-input").setInputFiles(path);
    await expect(page.getByTestId("csv-summary")).toHaveText("1 row · 2 columns · delimiter: Comma (,)");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("csv-download").click()]);
    expect(download.suggestedFilename()).toBe("people-tulyra.json");
    expect(JSON.parse(await readFile((await download.path())!, "utf8"))).toEqual([{ name: "Ayşe", age: "30" }]);
    assertNoFileUpload(requests, new URL(baseURL!).origin);
  });

  test("reads a CSV file as Excel saves it in Turkey", async ({ page }) => {
    await page.goto("/tr/tools/csv-to-json/");
    // "Şehir;Kişi / Iğdır;3" in Windows-1254.
    const buffer = Buffer.from("\xdeehir;Ki\xfei\r\nI\xf0d\xfdr;3\r\n", "latin1");
    await page.getByTestId("text-file-input").setInputFiles({ name: "iller.csv", mimeType: "text/csv", buffer });
    await expect(page.getByTestId("csv-output")).toHaveValue(/"Şehir": "Iğdır",\s+"Kişi": 3/);
  });

  test("JSON to CSV: flattening, delimiter, formula protection, errors", async ({ page }) => {
    await page.goto("/en/tools/json-to-csv/");
    await expect(page.getByTestId("csv-output")).toHaveValue('id,name,address.city\n1,Ada Lovelace,London\n2,"Doe, Jane",Paris\n');
    await page.getByTestId("csv-flatten").uncheck();
    await expect(page.getByTestId("csv-output")).toHaveValue('id,name,address\n1,Ada Lovelace,"{""city"":""London""}"\n2,"Doe, Jane","{""city"":""Paris""}"\n');
    await page.getByTestId("csv-input").fill('[{"x":"=HYPERLINK(1)","y":"a;b"}]');
    await page.getByTestId("csv-out-delim").selectOption("tab");
    await page.getByTestId("csv-protect").check();
    await expect(page.getByTestId("csv-output")).toHaveValue("x\ty\n'=HYPERLINK(1)\ta;b\n");
    await page.getByTestId("csv-input").fill("[1, {");
    await expect(page.getByTestId("csv-error")).toContainText("not valid JSON");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      (async () => {
        await page.getByTestId("csv-input").fill('[["a","b"]]');
        await page.getByTestId("csv-download").click();
      })(),
    ]);
    expect(download.suggestedFilename()).toBe("converted.tsv");
    // The download starts with a UTF-8 BOM so Excel reads it as UTF-8.
    expect(await readFile((await download.path())!, "utf8")).toBe("﻿a\tb\n");
  });

  test("keeps long numbers and the order of year columns both ways", async ({ page }) => {
    await page.goto("/en/tools/json-to-csv/");
    await page.getByTestId("csv-input").fill('[{"order":12345678901234567890,"2024":1.50,"2023":2}]');
    await expect(page.getByTestId("csv-output")).toHaveValue("order,2024,2023\n12345678901234567890,1.50,2\n");
    await page.goto("/en/tools/csv-to-json/");
    await page.getByTestId("csv-pretty").uncheck();
    await page.getByTestId("csv-input").fill("city,2024,2023\nVan,1,2,extra\n");
    await expect(page.getByTestId("csv-output")).toHaveValue('[{"city":"Van","2024":1,"2023":2,"column_4":"extra"}]\n');
  });

  test("nests years and long numbers, and explains JSON with too many levels", async ({ page }) => {
    await page.goto("/en/tools/flatten-nested-json/");
    await page.getByTestId("fj-mode").selectOption("unflatten");
    const input = page.locator("textarea").first();
    await input.fill('{"sales.2024":12345678901234567890,"tags.0":"a"}');
    await expect(page.locator("textarea").last()).toHaveValue(/"2024": 12345678901234567890\n\s+\},\n\s+"tags": \[\n\s+"a"/);
    await page.getByTestId("fj-mode").selectOption("flatten");
    await input.fill("[".repeat(20000) + "]".repeat(20000));
    await expect(page.getByTestId("fj-error")).toHaveText("This JSON is nested too deeply.");
  });

  test("TSV to CSV, CSV to TSV and the delimiter converter", async ({ page }) => {
    await page.goto("/en/tools/tsv-to-csv/");
    await expect(page.getByTestId("csv-output")).toHaveValue('id,name,city\n1,Ada Lovelace,London\n2,"Doe, Jane",Paris\n');
    await page.goto("/en/tools/csv-to-tsv/");
    await expect(page.getByTestId("csv-output")).toHaveValue("id\tname\tcity\n1\tAda Lovelace\tLondon\n2\tDoe, Jane\tParis\n");
    await page.goto("/tr/tools/csv-delimiter-converter/");
    await expect(page.getByTestId("csv-output")).toHaveValue("id;name;price\n1;Coffee;3,50\n2;Tea;2,80\n");
    await page.getByTestId("csv-crlf").check();
    // A textarea always shows line breaks as LF, so check the downloaded bytes.
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("csv-download").click()]);
    expect(await readFile((await download.path())!, "utf8")).toBe("\uFEFFid;name;price\r\n1;Coffee;3,50\r\n2;Tea;2,80\r\n");
    await expect(page.getByTestId("csv-summary")).toHaveText("3 satır · 3 sütun · ayraç: Virgül (,)");
  });
});
