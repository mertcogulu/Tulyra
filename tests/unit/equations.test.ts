import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readDocx, type Block } from "../../tools/office/docx";
import { mathmlEquation, wordEquation } from "../../tools/office/equations";
import { readOdt } from "../../tools/office/odt";
import { parseXml, elements } from "../../tools/office/xml";

const show = (runs: { text: string; sup?: boolean; sub?: boolean }[] | null) => runs?.map((r) => (r.sup ? `^{${r.text}}` : r.sub ? `_{${r.text}}` : r.text)).join("");
const lines = (blocks: Block[]) => blocks.map((b) => (b.type === "p" ? show(b.runs) : ""));
const r = (text: string) => `<m:r><w:rPr><w:rFonts/></w:rPr><m:t>${text}</m:t></m:r>`;
const el = (name: string, inside: string, pr = "") => `<m:${name}>${pr ? `<m:${name}Pr>${pr}</m:${name}Pr>` : ""}${inside}</m:${name}>`;
const e = (inside: string) => el("e", inside);
const word = (inside: string) => show(wordEquation(elements(parseXml(`<m:oMath xmlns:m="m" xmlns:w="w">${inside}</m:oMath>`))[0]!));
const mml = (inside: string) => show(mathmlEquation(parseXml(`<math xmlns="m"><semantics><mrow>${inside}</mrow><annotation>skip</annotation></semantics></math>`)));

describe("equations of Word files", () => {
  it.each([
    [r("a=") + el("f", el("num", r("b+c")) + el("den", r("2"))), "a=(b+c)/2"],
    [el("sSup", e(r("x")) + el("sup", r("2"))) + r("+") + el("sSub", e(r("y")) + el("sub", r("i+1"))), "x^{2}+y_{i+1}"],
    [el("sSup", e(el("d", e(r("a+b")))) + el("sup", el("sSup", e(r("n")) + el("sup", r("2"))))), "(a+b)^{n^2}"],
    [el("sSup", e(r("a+b")) + el("sup", r("2"))), "(a+b)^{2}"],
    [el("rad", el("deg", "") + e(r("x+1")), '<m:degHide m:val="1"/>') + el("rad", el("deg", r("3")) + e(r("8"))), "√(x+1)^{3}√8"],
    [el("nary", el("sub", r("i=1")) + el("sup", r("n")) + e(r("i")), '<m:chr m:val="∑"/>'), "∑_{i=1}^{n} i"],
    [el("d", e(r("a")) + e(r("b")), '<m:begChr m:val="["/><m:sepChr m:val=";"/><m:endChr m:val=""/>'), "[a;b"],
    [el("func", el("fName", el("limLow", e(r("lim")) + el("lim", r("x→0")))) + e(r("x"))), "lim_{x→0} x"],
    [el("m", el("mr", e(r("a")) + e(r("b"))) + el("mr", e(r("c")) + e(r("d")))), "[a, b; c, d]"],
    [el("acc", e(r("x"))) + el("bar", e(r("ab")), '<m:pos m:val="top"/>'), "x\u0302ab"],
    [`<w:del>${r("gone")}</w:del><w:ins>${r("here")}</w:ins>`, "here"],
  ])("%#", (xml, text) => expect(word(xml)).toBe(text));

  it("stand where they were in the text", () => {
    const file = zipSync({
      "_rels/.rels": strToU8('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      "word/document.xml": strToU8(
        `<w:document xmlns:w="w" xmlns:m="m"><w:body><w:p><w:r><w:t xml:space="preserve">Area </w:t></w:r><m:oMath>${r("π")}${el("sSup", e(r("r")) + el("sup", r("2")))}</m:oMath><w:r><w:t>.</w:t></w:r></w:p><w:p><m:oMathPara><m:oMath>${r("a")}</m:oMath><m:oMath>${r("b")}</m:oMath></m:oMathPara></w:p></w:body></w:document>`,
      ),
    });
    expect(lines(readDocx(file).blocks)).toEqual(["Area πr^{2}.", "a\nb"]);
  });
});

describe("equations of ODT files", () => {
  it.each([
    ["<mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup>", "E = mc^{2}"],
    ["<mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mn>2</mn></mfrac><msqrt><mi>x</mi></msqrt><mroot><mi>y</mi><mn>3</mn></mroot>", "(a+b)/2√x^{3}√y"],
    ["<munderover><mo>∑</mo><mi>i</mi><mi>n</mi></munderover><msub><mi>x</mi><mi>i</mi></msub>", "∑_{i}^{n}x_{i}"],
    ['<mover accent="true"><mi>v</mi><mo>→</mo></mover><mfenced><mi>a</mi><mi>b</mi></mfenced>', "v\u20d7(a, b)"],
    ["<mtable><mtr><mtd><mi>a</mi></mtd><mtd><mi>b</mi></mtd></mtr><mtr><mtd><mi>c</mi></mtd><mtd><mi>d</mi></mtd></mtr></mtable>", "[a, b; c, d]"],
  ])("%#", (xml, text) => expect(mml(xml)).toBe(text));

  it("nested deep are read in a moment", () => {
    const nest = (open: string, close: string) => `${open.repeat(300)}<mi>x</mi>${close.repeat(300)}`;
    const started = performance.now();
    for (const name of ["munder", "mover", "msup", "mfrac"]) expect(mml(nest(`<${name}>`, `<mo>+</mo></${name}>`))).toContain("x");
    for (const name of ["sSup", "f", "rad"]) expect(() => word(nest(`<m:${name}><m:e>`, `</m:e><m:sup>${r("2")}</m:sup></m:${name}>`))).not.toThrow();
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("are read from their objects, and damaged ones left out", () => {
    const frame = (n: number) => `<draw:frame><draw:object xlink:href="./Object ${n}"/><draw:image xlink:href="./ObjectReplacements/Object ${n}"/></draw:frame>`;
    const file = zipSync({
      mimetype: strToU8("application/vnd.oasis.opendocument.text"),
      "content.xml": strToU8(`<office:document-content xmlns:office="o" xmlns:text="t" xmlns:draw="d" xmlns:xlink="x"><office:body><office:text><text:p>So ${frame(1)} and ${frame(2)}.</text:p></office:text></office:body></office:document-content>`),
      "Object 1/content.xml": strToU8('<math:math xmlns:math="m"><math:msup><math:mi>x</math:mi><math:mn>2</math:mn></math:msup></math:math>'),
      "Object 2/content.xml": strToU8("<math:math><math:mi>"),
    });
    expect(lines(readOdt(file).blocks)).toEqual(["So x^{2} and ."]);
  });
});
