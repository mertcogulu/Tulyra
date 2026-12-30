import { describe, expect, it } from "vitest";
import { runRegex } from "@/tools/regex/regex";
import { cleanToken } from "@/tools/security/jwt";
import { extractPhones } from "@/tools/text/extract";

describe("tokens as they are copied", () => {
  it.each(["a.b.c", "Bearer a.b.c", '"Bearer a.b.c"', "'Authorization: Bearer a.b.c'", '"a.b.c",', "Authorization: Bearer 'a.b.c'", "a.b\n.c"])("%s", (t) => expect(cleanToken(t)).toBe("a.b.c"));
});

describe("names of groups", () => {
  it("come from groups only", () => {
    const names = (p: string) => runRegex(p, "g", "x", null).groupNames;
    expect(names("(?<year>\\d+)-(?<month>\\d+)")).toEqual(["year", "month"]);
    expect(names("\\(?<a>")).toEqual([]);
    expect(names("[(?<b>]")).toEqual([]);
    expect(runRegex("(a)(?:b)(?<c>c)", "", "", null).groupCount).toBe(2);
  });
});

describe("phone numbers in texts", () => {
  const find = (t: string) => extractPhones(t, { unique: false, sort: false }).map((h) => h.normalized);
  it.each([
    ["0532 123 45 67 0533 765 43 21", ["05321234567", "05337654321"]],
    ["(0532 123 45 67)", ["05321234567"]],
    ["(0532) 123 45 67", ["05321234567"]],
    ["Ali\t05321234567\t34000", ["05321234567"]],
    ["05321234567  34", ["05321234567"]],
    ["0532\u00a0123\u00a045\u00a067", ["05321234567"]],
    ["+90 532–123–45–67", ["+905321234567"]],
    ["12.05.2024 0532 123 45 67", ["05321234567"]],
    ["+90 532 123 45 67/+90 533 765 43 21", ["+905321234567", "+905337654321"]],
    ["23.12.2026 14:30, 1.234.567, 192.168.1.10, 2024-05-12", []],
  ])("%s", (t, want) => expect(find(t)).toEqual(want));
  it("takes long rows of digits in time", () => {
    const start = performance.now();
    find("1 ".repeat(100_000));
    find("1".repeat(200_000));
    find("0532 123 45 67 ".repeat(10_000));
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
