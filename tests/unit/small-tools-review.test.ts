import { describe, expect, it } from "vitest";
import { eitherDay, nextRuns, parseCron } from "@/tools/dev/cron";
import { isoUtc, parseTimeInput } from "@/tools/dev/timestamp";
import { parseSI } from "@/tools/engineering/electrical";
import { buildCsp, cspSnippets, parseCsp, passwordStrength } from "@/tools/security/security";
import { bullets, listItems } from "@/tools/student/resume";
import { parseUserAgent } from "@/tools/web/user-agent";

describe("timestamps", () => {
  const iso = (s: string) => {
    const p = parseTimeInput(s, "s");
    return p.ok ? isoUtc(p.ns) : p.error;
  };
  it("keep their seconds in years with more than four digits, and early years stay early", () => {
    expect([iso("1700000000000"), iso("1700000000.5"), iso("0050-01-01"), iso("0004-02-29"), iso("2023-02-29")]).toEqual(["+055840-11-08T22:13:20Z", "2023-11-14T22:13:20.5Z", "0050-01-01T00:00:00Z", "0004-02-29T00:00:00Z", "invalid"]);
  });
});

describe("cron days", () => {
  const days = (e: string) => {
    const r = parseCron(e);
    return r.ok ? [eitherDay(r.cron), ...nextRuns(r.cron, new Date(Date.UTC(2026, 0, 1)), 3, "utc").map((d) => d.toISOString().slice(5, 10))] : r.error.reason;
  };
  it("must match both fields when one starts with a star, and either one otherwise", () => {
    expect(days("0 0 */2 * 1")).toEqual([false, "01-05", "01-19", "02-09"]);
    expect(days("0 0 13 * 5")).toEqual([true, "01-02", "01-09", "01-13"]);
    expect(days("0 0 1-5-7 * *")).toBe("bad_value");
  });
});

describe("an imported Content-Security-Policy", () => {
  it("keeps every directive, the first of two, and an empty list as nothing allowed", () => {
    const p = parseCsp("default-src 'self'; script-src; script-src-elem 'self'; sandbox allow-scripts; img-src a.com; img-src b.com");
    expect(buildCsp(p).header).toBe("default-src 'self'; script-src 'none'; img-src a.com; script-src-elem 'self'; sandbox allow-scripts");
  });
  it("can't write anything else into a server's configuration", () => {
    for (const bad of ['sandbox a\\" always; return 301 https://evil.example', "sandbox $host", "sandbox {", "made-up x", "report-to a\u0007b", 'img-src https://a.com/\\"x', "img-src https://a.com/$host"]) {
      const r = buildCsp(parseCsp(`default-src 'self'; ${bad}`));
      expect([r.header, r.invalid.length > 0]).toEqual(["default-src 'self'", true]);
    }
    expect(buildCsp({ directives: { "default-src": ["'self'"] }, upgradeInsecure: false, reportUri: '/r\\"x' }).header).toBe("default-src 'self'");
    expect(cspSnippets('a \\" b').nginx).toBe('add_header Content-Security-Policy "a \\\\\\" b" always;');
  });
});

describe("other small tools", () => {
  it("find common passwords typed with Turkish letters", () => {
    for (const p of ["şifre123", "Şifre", "beşiktaş", "ŞİFRE", "ıstanbul"]) expect([p, passwordStrength(p).score, passwordStrength(p).findings.includes("common")]).toEqual([p, 0, true]);
  });
  it("read resistor notation the same in every language", () => {
    expect([parseSI("4k700", "tr"), parseSI("4k7", "tr"), parseSI("2R2", "en"), parseSI("1M205", "ru")]).toEqual([4700, 4700, 2.2, 1205000]);
  });
  it("keep a minus sign in resume lines", () => {
    expect(bullets("-20% cost\n- led\n-Led\n• x\n* y")).toEqual(["-20% cost", "led", "Led", "x", "y"]);
    expect(listItems("- C\n-5 °C")).toEqual(["C", "-5 °C"]);
  });
  it("recognise bots by the end of their name, but not a phone called Cubot", () => {
    const bot = (u: string) => parseUserAgent(u).bot;
    expect([bot("Mozilla/5.0 (compatible; DotBot/1.2)"), bot("Mozilla/5.0 (compatible; SeznamBot/4.0)"), bot("Mozilla/5.0 (Linux; Android 10; CUBOT X20) Chrome/99.0.1.2 Mobile Safari/537.36")]).toEqual(["Bot", "Bot", null]);
  });
});
