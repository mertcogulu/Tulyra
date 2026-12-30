import { describe, expect, it } from "vitest";
import { formatHtml, minifyHtml, tokenizeHtml } from "@/tools/dev/markup";

const min = (s: string) => minifyHtml(s, { removeComments: true, minifyStyles: true });
const names = (s: string) => tokenizeHtml(s).flatMap((t) => (t.kind === "open" ? [t.name] : []));

describe("HTML is read as browsers read it", () => {
  it("looks at quotes in end tags too, so text in a value stays text", () => {
    for (const n of ["style", "script", "textarea", "title"]) {
      const s = `<${n}></${n} a="><img src=x onerror=1>">`;
      expect(names(s)).toEqual([n]);
      expect(min(s)).toBe(s);
      expect(formatHtml(s, { indent: 2, lineWidth: 80 }).trim()).toBe(s);
    }
  });
  it("counts a quote only at the start of a value", () => {
    expect(names('<a "><p x="<!--"> <b> <i y="-->">')).toEqual(["a", "p", "b", "i"]);
  });
  it("knows short comments, and text that only looks like one", () => {
    expect(names("<!--><b><!---><i><!-- x --!><u><!-- -->")).toEqual(["b", "i", "u"]);
    expect(names('<title><!--</title><p x="--></title><img onerror=1>">')).toEqual(["title", "p"]);
    expect(names("<script><!--<script></script><p x='--></script><img onerror=1>'>")).toEqual(["script", "img"]);
  });
  it("finds the end of a pre that has its own end tag in a value", () => {
    const s = `<pre><b title="</pre><!--">--><b title="><img src=x onerror=1>"></pre>`;
    expect(min(s)).toBe(s);
  });
  it("leaves an empty comment where the texts around it would become a tag or an entity", () => {
    expect(min("<<!-- x -->img src=x onerror=1>")).toBe("<<!---->img src=x onerror=1>");
    expect(min("&l<!-- x -->t;")).toBe("&l<!---->t;");
    expect(min("a <!-- x -->b")).toBe("a b");
  });
  it("keeps comments with quotes where SVG text elements hold markup", () => {
    const s = '<svg><title><b x="</title><!--">--><i y="><img src=x onerror=1>">';
    expect(min(s)).toContain('<!--">-->');
    expect(min('<svg><title>a</title></svg><!-- "b" --><p>c</p>')).toBe("<svg><title>a</title></svg><p>c</p>");
  });
  it("keeps such comments with self-closing styles, CDATA and pre in SVG too", () => {
    for (const s of ['<svg><style/><b x="</style><!--">--><i y="><img src=x onerror=1>">', '<svg><![CDATA[ > <b x="]]><!--">--><i y="><img src=x onerror=1>">', '<svg><pre><title><b x="</title></pre><!--">--><i y="><img src=x onerror=1>">']) expect(min(s)).toContain('<!--">-->');
    expect(min('<svg><style type="text/css">a{b:c}</style><title>d</title></svg><script>e()</script><!-- "f" --><p>g</p>')).not.toContain("<!--");
  });
  it("keeps plain comments there too", () => {
    const s = '<svg><![CDATA[ > <!-- a -->]<!-- b -->]> <b x="><img src=x onerror=1>">';
    expect(min(s)).toContain("]<!-- b -->]>");
    const tag = '<svg><![CDATA[ > <a ]] > <b x="><img src=x onerror=1>">';
    expect(min(tag)).toContain("<a ]] >");
    expect(formatHtml(tag, { indent: 2, lineWidth: 80 })).toContain("<a ]] >");
    for (const end of ["</a ]] >", "</a]] >", "</a >", "</div\n]]\t>"]) {
      const page = `<svg><![CDATA[ > <p>x${end} <img src=x onerror=1>`;
      for (const out of [min(page), formatHtml(page, { indent: 2, lineWidth: 80 })]) expect(out).toContain(end);
    }
  });
  it("keeps them in a select and a frameset, whose older rules skip such tags", () => {
    for (const n of ["select", "frameset"]) expect(min(`<${n}><title><b x="</title><!--">--><i y="></${n}><img src=x onerror=1>">`)).toContain('<!--">-->');
    expect(min('<select><option>a</option></select><!-- "b" --><p>c</p>')).not.toContain("<!--");
  });
  it("keeps non-breaking spaces in values and a slash at the end of an address", () => {
    expect(min("<a title=x\u00a0onclick=1>y</a>")).toBe("<a title=x\u00a0onclick=1>y</a>");
    expect(min("<a href=foo/>x</a>")).toBe("<a href=foo/>x</a>");
  });
  it("stays quick with many unclosed elements", () => {
    const start = performance.now();
    for (const s of ["<pre>", "<title>", "<script><!--", "</style", "<a x="]) {
      try {
        min(s.repeat(30000));
      } catch {
        // Some of them have no end.
      }
    }
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
