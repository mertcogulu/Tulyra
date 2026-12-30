import { describe, expect, it } from "vitest";
import { checkCss, formatCss, minifyCss } from "@/tools/dev/css";
import { formatJs } from "@/tools/dev/js";
import { formatHtml, formatSql } from "@/tools/dev/markup";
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
