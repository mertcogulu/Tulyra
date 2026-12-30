import { describe, expect, it } from "vitest";
import { parseDeck, serializeDeck } from "@/tools/student/cards";
import { cite, emptySource, runsToText, sortBibliography } from "@/tools/student/study";

describe("decks from Anki", () => {
  it("follows the header lines", () => {
    const text = ['#separator:tab', '#html:true', '#guid column:1', '#deck column:2', '#tags column:5', 'g1\tMy deck\t<b>What</b>&nbsp;is 1 &lt; 2?\t"yes<br>it is <img src=""a.png"">"\tmaths easy', "g2\tMy deck\t<div>a</div><div>b</div>\tc [sound:x.mp3]\t"].join("\n");
    expect(parseDeck(text).cards).toEqual([
      { front: "What is 1 < 2?", back: "yes\nit is [🖼]" },
      { front: "a\nb", back: "c [♪]" },
    ]);
    expect(parseDeck("#separator:Pipe\n#html:false\na, b|<c>").cards).toEqual([{ front: "a, b", back: "<c>" }]);
  });

  it("keeps cards as they are without a header, and reads its own files", () => {
    expect(parseDeck("<b>\tbold").cards).toEqual([{ front: "<b>", back: "bold" }]);
    const cards = [{ front: "#1 hit", back: "x" }, { front: "#tag: y", back: "z" }];
    for (const f of ["tsv", "csv"] as const) {
      const text = serializeDeck(cards, f);
      expect(text.startsWith('"#1 hit"')).toBe(true);
      expect(parseDeck(text).cards).toEqual(cards);
    }
  });
});

describe("citations", () => {
  const people = [{ last: "Schrödinger", first: "Erwin" }];
  it("has one mark after a title", () => {
    const book = { ...emptySource("book"), authors: people, title: "What is life?", publisher: "CUP", year: "1944" };
    expect(runsToText(cite(book, "apa"))).toBe("Schrödinger, E. (1944). What is life? CUP.");
    expect(runsToText(cite(book, "mla"))).toBe("Schrödinger, Erwin. What is life? CUP, 1944.");
    expect(runsToText(cite({ ...book, edition: "2" }, "apa"))).toBe("Schrödinger, E. (1944). What is life? (2nd ed.). CUP.");
    expect(runsToText(cite({ ...emptySource("article"), authors: people, title: "Why?", container: "J", year: "1950" }, "apa"))).toBe("Schrödinger, E. (1950). Why? J.");
  });

  it("marks one page and several", () => {
    const chapter = { ...emptySource("chapter"), authors: people, title: "A", container: "B", year: "1950" };
    expect(runsToText(cite({ ...chapter, pages: "5" }, "apa"))).toContain("(p. 5)");
    expect(runsToText(cite({ ...chapter, pages: "5-9" }, "apa"))).toContain("(pp. 5–9)");
    expect(runsToText(cite({ ...chapter, pages: "5, 9" }, "mla"))).toContain("pp. 5, 9");
  });

  it("doesn't take a year for a number", () => {
    const o = { blankLineSeparated: false, dedupe: false, ignoreArticles: false, numbering: "none" as const, locale: "en" };
    expect(sortBibliography("2. B\n1984. A novel\n1. C", o).entries).toEqual(["1984. A novel", "B", "C"]);
  });
});
