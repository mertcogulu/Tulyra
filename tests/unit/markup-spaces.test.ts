import { describe, expect, it } from "vitest";
import { formatHtml, htmlStats, minifyHtml, renderInline, renderMarkdown } from "@/tools/dev/markup";

const min = (s: string) => minifyHtml(s, { removeComments: true, minifyStyles: true });
const fmt = (s: string) => formatHtml(s, { indent: 2, lineWidth: 60 });

describe("spaces in HTML", () => {
  it("keeps the spaces that part words when minifying", () => {
    expect(min("<p><b>table : </b>The table</p>")).toBe("<p><b>table : </b>The table</p>");
    expect(min("<p><code>int</code> <span> f</span></p>")).toBe("<p><code>int</code> <span> f</span></p>");
    expect(min("<p>one <script>x()</script> two</p>")).toBe("<p>one <script>x()</script>two</p>");
    expect(min("<p>a <my-tag>b</my-tag> c</p>")).toBe("<p>a <my-tag>b</my-tag> c</p>");
    expect(min("<p>a <!-- x -->b</p>")).toBe("<p>a b</p>");
    expect(min("<a> x <div>y</div></a>")).toBe("<a> x<div>y</div></a>");
  });

  it("still drops those beside blocks", () => {
    expect(min("<ul>\n  <li> a </li>\n  <!-- c -->\n  <li>b</li>\n</ul>\n")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(min("<head>\n <meta a>\n <script>x</script>\n</head>")).toBe("<head><meta a><script>x</script></head>");
  });

  it("never folds a non-breaking space", () => {
    expect(min("<p>1.\u00a0 \n Overview</p>")).toBe("<p>1.\u00a0 Overview</p>");
    expect(fmt("<p>\u00a01.\u00a0 \n Overview</p>")).toBe("<p>\u00a01.\u00a0 Overview</p>\n");
  });

  it("adds no space to the text when formatting", () => {
    expect(fmt("<p>a<!-- x -->b<textarea>1\n2</textarea>c</p>")).toBe("<p>\n  a<!-- x -->b<textarea>1\n2</textarea>c\n</p>\n");
    expect(fmt("<p>a<script>x</script>b</p>")).toBe("<p>\n  a<script>x</script>b\n</p>\n");
    expect(fmt("<div>x<a><div>y</div></a>z</div>")).toBe("<div>\n  x<a><div>y</div></a>z\n</div>\n");
    expect(fmt("<div><my-app> <div>y</div> </my-app></div>")).toBe("<div>\n  <my-app>\n    <div>y</div>\n  </my-app>\n</div>\n");
  });

  it("keeps end tags without a start and odd tags as written", () => {
    expect(min("<br><b>x</b></p> y")).toBe("<br><b>x</b></p>y");
    expect(min('<a href="x"|"y">z</a><html{% block a %}>')).toBe('<a href="x"|"y">z</a><html{% block a %}>');
    expect(min("<a  href = 'x'   b>z</a>")).toBe("<a href='x' b>z</a>");
  });
});

const o = { remoteImages: "keep" as const };
const md = (s: string) => renderMarkdown(s, o).html;

describe("HTML with very many parts", () => {
  it("may be nested deeper than any browser reads", () => {
    const n = 50000;
    const s = `${"<b>".repeat(n)}a <i>b</i><pre> x  y </pre>${"</b>".repeat(n)}`;
    expect(min(s)).toBe(s);
    expect(fmt(s).replace(/\n */g, "")).toBe(s);
    expect(htmlStats(s).elements).toBe(n + 2);
    expect(min(`${"<div> ".repeat(n)}x${" </div>".repeat(n)}`)).toBe(`${"<div>".repeat(n)}x${"</div>".repeat(n)}`);
  });

  it("is read in reasonable time", () => {
    for (const s of ["<!---->", "<b>", "</p>", "<b> ", "<a><div>", "<script></script>"]) {
      const t = performance.now();
      min(s.repeat(30000));
      fmt(s.repeat(30000));
      expect(performance.now() - t, s).toBeLessThan(3000);
    }
  }, 60000);
});

describe("Markdown links by name, entities and emphasis", () => {
  it("resolves names defined anywhere", () => {
    expect(md('See [the *site*][S 1], [s  1][] and [S 1].\n\n> [s 1]: https://a.b/?x=1&amp;y "T \\"q\\""\n')).toBe(
      '<p>See <a href="https://a.b/?x=1&amp;y" title="T &quot;q&quot;">the <em>site</em></a>, <a href="https://a.b/?x=1&amp;y" title="T &quot;q&quot;">s  1</a> and <a href="https://a.b/?x=1&amp;y" title="T &quot;q&quot;">S 1</a>.</p>\n<blockquote>\n\n</blockquote>\n',
    );
    expect(md("[![B][img]][to]\n\n[img]: b.png\n[to]: <c d>\n[to]: later")).toBe('<p><a href="c d"><img src="b.png" alt="B"></a></p>\n');
  });

  it("leaves unknown names, footnotes and code alone", () => {
    expect(md("[a][b] [c]")).toBe("<p>[a][b] [c]</p>\n");
    expect(md("x[^1]\n\n[^1]: note")).toBe("<p>x[^1]</p>\n<p>[^1]: note</p>\n");
    expect(md("```\n[a]: b\n```\n[a]")).toBe("<pre><code>[a]: b\n</code></pre>\n<p>[a]</p>\n");
  });

  it("drops unsafe addresses of names too", () => {
    for (const u of ["javascript:alert(1)", "<java\tscript:alert(1)>", "java\\script:x", "vbscript:x", "data:text/html,x"]) expect(md(`[a]\n\n[a]: ${u}`)).not.toMatch(/href="(?!java\\script)/);
    expect(md("[a]\n\n[a]: javascript&#58;alert(1)")).toContain('href="javascript&amp;#58;alert(1)"');
  });

  it("shows headings once, though names are gathered first", () => {
    expect(renderMarkdown("# A\n\n# A\n\n[x]: y", o).headings.map((h) => h.id)).toEqual(["a", "a-1"]);
  });

  it("passes entities on and escapes other ampersands", () => {
    expect(renderInline("&copy; 2024 &lt;b&gt; &#8364; AT&T & &;", o)).toBe("&copy; 2024 &lt;b&gt; &#8364; AT&amp;T &amp; &amp;;");
    expect(renderInline("`&copy;`", o)).toBe("<code>&amp;copy;</code>");
  });

  it("pairs marks as CommonMark does", () => {
    const cases: [string, string][] = [
      ["***a** b*", "<em><strong>a</strong> b</em>"],
      ["***a* b**", "<strong><em>a</em> b</strong>"],
      ["*a **b***", "<em>a <strong>b</strong></em>"],
      ["**a*", "*<em>a</em>"],
      ["*_a_ b*", "<em><em>a</em> b</em>"],
      ["snake_case_name a*b*c", "snake_case_name a<em>b</em>c"],
      ["*foo**bar**baz*", "<em>foo<strong>bar</strong>baz</em>"],
      ["~~*a*~~ ~b~", "<del><em>a</em></del> ~b~"],
      ["*a `*` b*", "<em>a <code>*</code> b</em>"],
      ["* a*", "* a*"],
    ];
    for (const [a, b] of cases) expect(renderInline(a, o), a).toBe(b);
  });

  it("has no links inside links", () => {
    expect(renderInline("[a [b](c) d](e)", o)).toBe('[a <a href="c">b</a> d](e)');
    expect(renderInline("[see https://x.y/z](e)", o)).toBe('<a href="e">see https://x.y/z</a>');
    expect(renderInline("https://x.y/a_(b)_c). www.x.y, next", o)).toBe('<a href="https://x.y/a_(b)_c">https://x.y/a_(b)_c</a>). <a href="https://www.x.y">www.x.y</a>, next');
  });

  it("reads tabs in lists, and tables right after text", () => {
    expect(md("1. a\n\n\t```\n\tx\n\t```\n")).toBe("<ol>\n<li><p>a</p>\n<pre><code>x\n</code></pre></li>\n</ol>\n");
    expect(md("Fields:\n| a | b |\n|---|---|\n| 1 | 2 |")).toContain("<p>Fields:</p>\n<table>");
  });

  it("reads addresses with brackets, escapes and titles", () => {
    const link = (s: string) => /href="([^"]*)"(?: title="([^"]*)")?/.exec(renderInline(s, o))?.slice(1);
    expect(link("[a](b_(c_(d)))")).toEqual(["b_(c_(d))", undefined]);
    expect(link("[a](b\\)c\\(\\x 'it\\'s')")).toEqual(["b)c(\\x", "it's"]);
    expect(link('[a]( <b c> (t "u") )')).toEqual(["b c", "t &quot;u&quot;"]);
    expect(link("[a]()")).toEqual(["", undefined]);
    for (const s of ["[a](b c)", "[a](b", "[a](b 'c)", "[a](<b\nc>)", "[a](b(c)", "[a](b\\)"]) expect(link(s), s).toBeUndefined();
  });

  it("isn't stopped by text made to be slow", () => {
    const n = 20000;
    for (const s of ["\\!", "\\", "\\(\\)", "(\\)", "(a)", "(", " ", "<", "\\a(b)", '"', " '"]) {
      for (const text of [`[a](${s.repeat(n)}`, `[a]: ${s.repeat(n)}\nx`, `[a](${s}`.repeat(n), `[a](b ${s}`.repeat(n)]) {
        const t = performance.now();
        md(text);
        expect(performance.now() - t, text.slice(0, 20)).toBeLessThan(1500);
      }
    }
  }, 60000);

  it("nests lists and quotes up to a limit", () => {
    const n = 50000;
    const deep = md("- ".repeat(n) + "a");
    expect(deep.match(/<ul>/g)).toHaveLength(100);
    expect(deep).toContain("- - a");
    expect(md("> ".repeat(n) + "a").match(/<blockquote>/g)).toHaveLength(100);
    const t = performance.now();
    md(Array.from({ length: 1000 }, (_, i) => "  ".repeat(i) + "- a").join("\n"));
    expect(performance.now() - t).toBeLessThan(3000);
  });

  it("takes no longer than the text is long", () => {
    const n = 30000;
    for (const s of ["*a ", "a**b*", "[", "[a](", "![", "`", "`a``", "_a*", "](<", "~~a", " ", "[a](b \"", "h", "&a", "]", "*a_ ", "\\", "[a]: b\n", "[a", "www."]) {
      const t = performance.now();
      md(s.repeat(n) + "[x]: y");
      expect(performance.now() - t, s).toBeLessThan(2000);
    }
  }, 60000);
});
