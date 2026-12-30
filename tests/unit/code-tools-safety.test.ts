import { describe, expect, it } from "vitest";
import { formatCss, minifyCss } from "@/tools/dev/css";
import { formatSql, minifyHtml } from "@/tools/dev/markup";
import { formatYaml } from "@/tools/dev/yaml";

const css = (s: string) => minifyCss(s, { keepLicense: true, removeEmpty: true });
const html = (s: string) => minifyHtml(s, { removeComments: true, minifyStyles: true });

describe("CSS: comments between two parts of a selector", () => {
  it("leaves an empty comment where the parts would become something new", () => {
    expect(css("a/* x */b{c:d}")).toBe("a/**/b{c:d}");
    expect(css(".a/* x */.b{c:d}")).toBe(".a.b{c:d}");
    expect(css("a /* x */ b{c:d}")).toBe("a b{c:d}");
  });
  it("doesn't start a comment that never ends", () => {
    expect(css("a//**/* b{c:d} e{f:g}")).toBe("a//**/* b{c:d}e{f:g}");
    expect(formatCss("a//**/* b{c:d}", { indent: 2, selectorPerLine: true })).toBe("a//**/* b {\n  c: d;\n}\n");
  });
});

describe("HTML minifier", () => {
  it("never ends a style earlier than it was", () => {
    for (const s of ["a</**//style><img src=x>{b:c}", "a<//**/style><img src=x>{b:c}", "a{b:</**//style><img src=x>}"]) {
      const out = html(`<style>${s}</style>`);
      expect(out.match(/<\/style/gi)).toHaveLength(1);
      expect(out.endsWith("</style>")).toBe(true);
    }
  });
  it("ends a script or style where browsers do", () => {
    expect(html("<style>a { b: c }</style foo><p>x  y</p>")).toBe("<style>a{b:c}</style foo><p>x y</p>");
    expect(html("<script>a  b</script/><p>x  y</p>")).toBe("<script>a  b</script/><p>x y</p>");
    expect(html("<style>a > b { c: '</styles>' }</style>")).toBe("<style>a>b{c:'</styles>'}</style>");
  });
});

describe("YAML formatter", () => {
  const yaml = (s: string) => formatYaml(s, { indent: 2, indentSequences: true });
  it("keeps the spaces at the end of lines in blocks, and drops them elsewhere", () => {
    expect(yaml("a:   |\n    one  \n    two\nb: 1   \n")).toBe("a: |\n  one  \n  two\nb: 1\n");
  });
  it("adds no line break to a block that ends the file without one", () => {
    expect(yaml("a: |\n    one")).toBe("a: |\n  one");
    expect(yaml("a:  1")).toBe("a: 1\n");
  });
});

describe("SQL formatter", () => {
  it("stays quick with many dollar tags without a partner", () => {
    const tags = Array.from({ length: 40000 }, (_, i) => `$a${i}$`).join(" ");
    const start = performance.now();
    formatSql(tags, { indent: 2, keywordCase: "upper" });
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
