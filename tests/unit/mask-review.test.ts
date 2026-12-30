import { describe, expect, it } from "vitest";
import { DEFAULT_EMAIL_OPTIONS, DEFAULT_PHONE_OPTIONS, findPhones, maskEmails, maskPhones } from "@/tools/privacy/mask";
import { parseNumberList } from "@/tools/math/stats";
import { parseNumber } from "@/tools/units/units";

const phones = (t: string) => maskPhones(t, DEFAULT_PHONE_OPTIONS).text;

describe("masking leaves no number readable", () => {
  it.each([
    "Ali,05321234567,34",
    "1,05321234567,34000,x",
    "Tel.0532 123 45 67",
    "Ayşe-0532 123 45 67",
    "0532\u00a0123\u00a045\u00a067",
    "0532  123  45  67",
    "0212/123 45 67",
    "+90–532–123–45–67",
    "0532 123 45 67 0533 765 43 67",
    "532 123 45 67 533 765 43 67",
    "a;+90 532 123 45 67;b",
    "05321234567/05331234567",
    "0532 123 45 67/0533 765 43 67",
    "05321234567–05331234567",
    "05321234567  05451234567",
    "+90 532 123 45 67 0533 765 43 67",
    "0090 532 123 45 67/0533 765 43 67",
    "532-123-45-67-533-123-45-67",
    "8 912 123 45 67 8 912 765 45 67",
    "12 34 51 23 67 45 65 12 34 51 23 67",
  ])("%s", (t) => {
    const out = phones(t);
    expect(out).not.toMatch(/123|765|45/);
    expect(out.replace(/[\d*]/g, "")).toBe(t.replace(/\d/g, ""));
    expect(out).toContain("67");
  });

  it.each(["1 234 567,89 TL", "1.234.567,89", "1,234,567.89", "3.14159265358", "12/05/2024", "2024/05/12", "12.05.2024 14:30", "01.02.2024 05.03.2024", "2010-2024", "192.168.1.100,8080", "978-3-16-148410-0", "TR330006100519786457841326", "AB1234567890"])("leaves %s alone", (t) => {
    expect(phones(t)).toBe(t);
  });

  it("counts numbers that stand side by side", () => {
    expect(findPhones("0532 123 45 67 0533 765 43 21, 0212/123 45 67")).toEqual(["0532 123 45 67", "0533 765 43 21", "0212/123 45 67"]);
  });

  it("masks addresses whatever follows them", () => {
    expect(maskEmails("a.li@x.com- b@y.org1 cd@site.xn--p1ai ef@mail-x.com-y.org", DEFAULT_EMAIL_OPTIONS)).toEqual({ text: "a***@x.com- *@y.org1 c*@site.xn--p1ai e*@mail-x.com-y.org", count: 4 });
  });
});

describe("several groups of three", () => {
  it("are thousands in any language, but not in a list with decimal commas", () => {
    for (const l of ["en", "tr", "ru"]) expect([parseNumber("1.234.567", l), parseNumber("-1,234,567", l)]).toEqual([1234567, -1234567]);
    expect(parseNumber("1.234.56", "tr")).toBeNaN();
    expect(parseNumberList("100,200,300 5", "tr")).toEqual({ values: [5], bad: ["100,200,300"], tooMany: false });
    expect(parseNumberList("100,200,300", "en").values).toEqual([100, 200, 300]);
  });
});
