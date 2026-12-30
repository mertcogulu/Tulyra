import { describe, expect, it } from "vitest";
import { formatCss, minifyCss } from "@/tools/dev/css";
import { formatJs, minifyJs } from "@/tools/dev/js";

describe("JavaScript", () => {
  const min = (s: string) => minifyJs(s, { keepLicense: true });
  const fmt = (s: string) => formatJs(s, { indent: 2 });
  it("keeps a regular expression after a block as it is", () => {
    expect(min("if (a) { b }\n/a  b/.test(s)")).toBe("if(a){b}\n/a  b/.test(s)");
    expect(fmt("function f() {}\n/a  b/.test(s)")).toBe("function f() {}\n/a  b/.test(s)\n");
    expect(min("class A { b() {} }\n/x  y/.exec(z)")).toBe("class A{b(){}}\n/x  y/.exec(z)");
  });
  it("divides after objects, properties and calls named like keywords", () => {
    expect([min("a = {} / 2 / 1"), min("x.of / b / c"), min("list.with(0, 1) / 2 / 3"), min("`${ { a: 1 }.a / 2 }`")]).toEqual(["a={}/2/1", "x.of/b/c", "list.with(0,1)/2/3", "`${{a:1}.a/2}`"]);
  });
  it("keeps a word after a regular expression apart from its flags", () => {
    expect(min("if (/a/ in x) y")).toBe("if(/a/ in x)y");
  });
  it("adds no line break after return for a licence comment", () => {
    expect(min("function f() { return /*! k */ x }")).toBe("function f(){return /*! k */x}");
    expect(min("/*! k */\nlet a = 1")).toBe("/*! k */\nlet a=1");
  });
  it("puts else on a new line after an object, and what continues a statement on the same one", () => {
    expect(fmt("if (a)\n  var b = { c: 1 }\nelse\n  var b = 2")).toContain("}\nelse");
    expect(fmt("if (a) { b() }\nelse { c() }")).toContain("} else {");
    expect(fmt("const {a} = b;")).toBe("const {\n  a\n} = b;\n");
    expect(fmt('import {a} from "b";')).toBe('import {\n  a\n} from "b";\n');
  });
});

describe("CSS", () => {
  const min = (s: string) => minifyCss(s, { keepLicense: false, removeEmpty: true });
  const fmt = (s: string) => formatCss(s, { indent: 2, selectorPerLine: true });
  it("keeps every space in strings", () => {
    expect(min('a { content: "a  b" }')).toBe('a{content:"a  b"}');
    const url = `url("data:image/svg+xml,%3Csvg d='M(1 , 2)' , x='a  b'")`;
    expect([min(`a { background: ${url} }`), fmt(`a{background:${url}}`)]).toEqual([`a{background:${url}}`, `a {\n  background: ${url};\n}\n`]);
  });
  it("reads escaped characters in selectors, as Tailwind writes them", () => {
    expect(min(".before\\:content-\\[\\'\\'\\]:before { color: red }")).toBe(".before\\:content-\\[\\'\\'\\]:before{color:red}");
    expect([min(".a\\> .b { c: d }"), min(".a\\'b , .c { d: e }"), min(".\\31 0 > a { b: c }")]).toEqual([".a\\> .b{c:d}", ".a\\'b,.c{d:e}", ".\\31 0>a{b:c}"]);
  });
  it("doesn't turn a comment in a selector into a space", () => {
    expect(min("div/* x */.a { b: c }")).toBe("div.a{b:c}");
  });
  it("leaves selectors in at-rules alone, and empty rules that mean something", () => {
    expect(min("@supports selector(a :hover) { a { b: c } }")).toBe("@supports selector(a :hover){a{b:c}}");
    expect(fmt("@scope (.a:hover) to (.b){a{b:c}}")).toContain("@scope (.a:hover) to (.b) {");
    expect(min("@layer x {} @media print {} @keyframes k {} a {} @media (min-width : 1px) { a { b: c } }")).toBe("@layer x{}@keyframes k{}@media (min-width:1px){a{b:c}}");
  });
});
