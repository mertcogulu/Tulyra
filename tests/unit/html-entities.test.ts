import { describe, expect, it } from "vitest";
import { decodeEntities, parseHtmlTables } from "@/tools/data/inspect";
import { decodeEntities as decodeXhtml } from "@/tools/office/xml";
import { decodeHtmlEntities, namedCharacter } from "@/tools/text/html-entities";
import { transformText } from "@/tools/text/transform";

describe("merged cells of HTML tables", () => {
  it("may stand in tags with a > of their own", () => {
    expect(parseHtmlTables(`<table title="a > b"><tr><td alt='>' colspan=2>x<td>y<tr><td>1<td>2<td>3</table>`)[0]!.rows).toEqual([["x", "", "y"], ["1", "2", "3"]]);
  });

  it("end at the last row", () => {
    expect(parseHtmlTables("<table><tr><td rowspan=5>a<td>b<tr><td>c</table>")[0]!.rows).toEqual([["a", "b"], ["", "c"]]);
    expect(parseHtmlTables("<table><tr><td>a<td rowspan=2 colspan=2>b<td>c<tr><td>d<td>e</table>")[0]!.rows).toEqual([["a", "b", "", "c"], ["d", "", "", "e"]]);
  });

  it("can't fill the memory", () => {
    const t = performance.now();
    parseHtmlTables(`<table>${"<tr><td rowspan=1000 colspan=1000>x".repeat(3000)}</table>`);
    parseHtmlTables(`<table><tr>${"<td colspan=1000>x".repeat(900)}${"<tr><td>y".repeat(30000)}</table>`);
    expect(parseHtmlTables(`<table><tr>${"<td>x".repeat(100000)}</table>`)[0]!.rows[0]).toHaveLength(100000);
    expect(performance.now() - t).toBeLessThan(4000);
  });
});

describe("character names of HTML", () => {
  it("knows the letters of Turkish and its neighbours", () => {
    expect(decodeHtmlEntities("&Ccedil;&ouml;&uuml;&Uuml; &gbreve;&inodot;&Idot;&scedil;&Scedil; &scaron;&lstrok;&szlig; &alpha;&Omega;")).toBe("ÇöüÜ ğıİşŞ šłß αΩ");
  });

  it("tells names apart by case, and accepts capitals where nothing else is meant", () => {
    expect([namedCharacter("prime"), namedCharacter("Prime"), namedCharacter("NBSP"), namedCharacter("nosuch")]).toEqual(["′", "″", "\u00a0", null]);
  });

  it("leaves unknown and impossible references as written", () => {
    expect(decodeHtmlEntities("&foo; &#0; &#xD800; &#x110000; & &; &amp;lt; &#8364;&#x20AC;")).toBe("&foo; &#0; &#xD800; &#x110000; & &; &lt; €€");
  });

  it("is used by every tool that reads HTML", () => {
    expect(transformText("<p>&Ccedil;ay &amp; &scedil;eker</p>", "strip-html").text).toContain("Çay & şeker");
    expect(parseHtmlTables("<table><tr><td>&Uuml;r&uuml;n&nbsp;1</td></tr></table>")[0]!.rows).toEqual([["Ürün 1"]]);
    expect(decodeEntities("&frac12;&deg;")).toBe("½°");
    expect(decodeXhtml("&gbreve;&Scaron;&frac12;")).toBe("ğŠ½");
  });
});
