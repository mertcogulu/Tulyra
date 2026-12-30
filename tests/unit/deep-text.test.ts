import { describe, expect, it } from "vitest";
import { checkCss, formatCss, minifyCss } from "@/tools/dev/css";
import { formatJs } from "@/tools/dev/js";
import { formatHtml, formatSql } from "@/tools/dev/markup";
import { passwordStrength } from "@/tools/security/security";
import { extractUrls } from "@/tools/text/extract";
import { parseSubtitles } from "@/tools/video/transcode/subtitles";
import { transformText } from "@/tools/text/transform";

const css = { indent: 2 as const, selectorPerLine: true };

describe("text made to be deep or slow", () => {
  it("CSS says so instead of failing", () => {
    const deep = (n: number) => "a{".repeat(n) + "b:c" + "}".repeat(n);
    expect(minifyCss(deep(400), { keepLicense: true, removeEmpty: true })).toBe(deep(400));
    expect(checkCss(deep(20000))?.reason).toBe("too_deep");
    expect(() => formatCss(deep(20000), css)).toThrow(/too_deep/);
  });

  it("indents a hundred levels at most", () => {
    const n = 20000;
    const widest = (s: string) => s.split("\n").reduce((w, l) => Math.max(w, /^ */.exec(l)![0].length), 0);
    expect(widest(formatSql("select (".repeat(n), { indent: 2, keywordCase: "upper" } as never))).toBe(200);
    expect(widest(formatJs("{a;".repeat(n) + "}".repeat(n), { indent: 2 } as never))).toBe(200);
    expect(widest(formatHtml("<div>".repeat(n), { indent: 2, lineWidth: 80 }))).toBe(200);
  });

  it("a long password is judged by its first part", () => {
    const t = performance.now();
    const long = passwordStrength("Kq#9 " + "x".repeat(20000));
    expect(performance.now() - t).toBeLessThan(1500);
    expect(long.segments.at(-1)!.end).toBe(20005);
    expect(long.score).toBeLessThan(4);
    expect(passwordStrength("aB3$".repeat(5000)).findings).toContain("repeat");
  });

  it("addresses and subtitles are found without searching twice", () => {
    const o = { unique: true, sort: false, hostsOnly: false };
    const t = performance.now();
    expect(extractUrls("(see https://a.b/x_(y)" + ")".repeat(50000), o)[0]!.url).toBe("https://a.b/x_(y)");
    parseSubtitles("1".repeat(50000));
    expect(performance.now() - t).toBeLessThan(1500);
    expect(extractUrls("[https://a.b/[1]], https://a.b/{x}). https://a.b/a!?", o).map((h) => h.url)).toEqual(["https://a.b/[1]", "https://a.b/{x}", "https://a.b/a"]);
  });

  it("HTML to text takes no longer than the text is long", () => {
    const text = (s: string) => transformText(s, "strip-html").text;
    for (const s of ["<a b=", "<![CDATA[", "<!doctype ", "<hr ", "<br ", "</p", "<div ", '<a b="', "<a = ", "<!--", "<script>", "<"]) {
      const t = performance.now();
      text(s.repeat(50000));
      text(s.repeat(50000) + ">");
      expect(performance.now() - t, s).toBeLessThan(1500);
    }
    expect(text('<?xml version="1.0"?>\n<!DOCTYPE html>a <? is')).toBe("a <? is");
    expect(text(`<a title="x > y" onclick='() => 1' b = ">">go</a> <br/>1 <img alt="it's">2 <i x=">3`)).toBe('go\n1 2 3');
    expect(text("<p>a</p><![CDATA[<b>]]>c < d <e")).toBe("a\n\nc < d <e");
  });
});
