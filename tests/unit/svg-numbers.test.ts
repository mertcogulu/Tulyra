import { describe, expect, it } from "vitest";
import { minifyPath, minifyTransform, transformScale } from "@/tools/image/svg-numbers";
import { DEFAULT_SVGO, optimizeSvg } from "@/tools/image/svg-optimize";

/** Every point of a path in absolute coordinates, read without the code under test (numbers must be apart or signed). */
function points(d: string): number[] {
  const out: number[] = [];
  let [x, y, sx, sy] = [0, 0, 0, 0];
  for (const [, letter, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const c = letter!.toLowerCase();
    const rel = c === letter;
    const n = (rest!.match(/-?(?:\d+\.\d+|\d+|\.\d+)/g) ?? []).map(Number);
    const size = { m: 2, l: 2, t: 2, h: 1, v: 1, c: 6, s: 4, q: 4, a: 7, z: 0 }[c]!;
    if (c === "z") [x, y] = [sx, sy];
    for (let i = 0; size && i < n.length; i += size) {
      const g = n.slice(i, i + size);
      const [ox, oy] = rel ? [x, y] : [0, 0];
      if (c === "h") x = ox + g[0]!;
      else if (c === "v") y = oy + g[0]!;
      else {
        const pairs = c === "a" ? g.slice(5) : g;
        for (let k = 0; k < pairs.length; k += 2) out.push(ox + pairs[k]!, oy + pairs[k + 1]!);
        [x, y] = [ox + pairs.at(-2)!, oy + pairs.at(-1)!];
      }
      if (c === "m" && i === 0) [sx, sy] = [x, y];
      out.push(x, y);
    }
  }
  return out;
}

describe("path data", () => {
  it("doesn't add up rounding errors along relative commands", () => {
    // 300 steps of 0.0014: rounded one by one they would end at 0.3 instead of 0.42.
    const end = points(minifyPath(`M0 0${"l0.0014 0.0006".repeat(300)}`, 3)).slice(-2);
    expect(end[0]).toBeCloseTo(0.42, 3);
    expect(end[1]).toBeCloseTo(0.18, 3);
  });

  it("keeps every point within half a unit of the last decimal", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const num = () => ((rnd() - 0.5) * 40).toFixed(6);
    const pairs = (n: number) => Array.from({ length: n * 2 }, num).join(" ");
    for (let t = 0; t < 200; t++) {
      let d = `${rnd() < 0.5 ? "m" : "M"}${pairs(1 + (t % 3))}`;
      for (let i = 0; i < 25; i++) {
        const c = "lhvcsqtazm"[Math.floor(rnd() * 10)]!;
        const args = { h: num(), v: num(), c: pairs(3), s: pairs(2), q: pairs(2), a: `30 20 15 0 1 ${pairs(1)}`, z: "" }[c] ?? pairs(1);
        d += (rnd() < 0.7 ? c : c.toUpperCase()) + args;
      }
      // Numbers such as "1.5.5" are pulled apart for the simple reader above.
      const small = minifyPath(d, 2).replace(/(\.\d+)(?=\.)/g, "$1 ").replace(/(\.\d+)(?=\.)/g, "$1 ");
      const [a, b] = [points(d), points(small)];
      expect(b.length).toBe(a.length);
      expect(Math.max(...a.map((v, i) => Math.abs(v - b[i]!)))).toBeLessThan(0.0051);
    }
  });

  it("keeps the small gap of an almost full circle", () => {
    expect(minifyPath("M10 10a5 5 0 1 1-.0004 0z", 2)).toMatch(/-\.0004 0z$/);
    expect(minifyPath("M10 10a5 5 0 1 1 -10 0", 2)).toBe("M10 10a5 5 0 1 1-10 0");
  });

  it("reads arc flags written without a gap", () => {
    expect(minifyPath("M0 0a1 1 0 01.5004.5", 2)).toBe("M0 0a1 1 0 0 1 .5.5");
    // Seven arcs, each a number short when the flags are taken for numbers: 42 numbers look like six whole arcs.
    expect(minifyPath(`M0 0a${Array(7).fill("1 1 0 011 2").join(" ")}`, 2)).toBe(`M0 0a${Array(7).fill("1 1 0 0 1 1 2").join(" ")}`);
  });

  it("returns data it can't read as it is", () => {
    for (const d of ["M0 0 L1", "L1 1", "M0 0 x", "M0 0z1", "M0,0 a1 1 0 2 1 3 3", ""]) expect(minifyPath(d, 2)).toBe(d);
  });
});

describe("transforms", () => {
  it("rounds distances and keeps factors exact enough for large coordinates", () => {
    expect(minifyTransform("matrix(0.0123456789, 0, 0, 0.0123456789, 1.23456, 2)", 2)).toBe("matrix(.012346 0 0 .012346 1.23 2)");
    expect(minifyTransform("translate(1.0004,-2.5) rotate(45.123456)", 3)).toBe("translate(1 -2.5) rotate(45.123456)");
    expect(minifyTransform("scale(1.33333333)", 1)).toBe("scale(1.3333)");
  });

  it("leaves alone what it can't read", () => {
    for (const v of ["rotate(45deg)", "scale(1 2 3)", "translate(1) nonsense", "none"]) expect(minifyTransform(v, 1)).toBe(v);
  });

  it("knows how much is enlarged", () => {
    expect(transformScale("translate(5) scale(2 3) matrix(0 10 -10 0 0 0)")).toBe(30);
  });
});

describe("the whole drawing", () => {
  const NS = 'xmlns="http://www.w3.org/2000/svg"';
  const small = (body: string, attrs = 'viewBox="0 0 24 24"', o = {}) => optimizeSvg(`<svg ${NS} ${attrs}>${body}</svg>`, { ...DEFAULT_SVGO, ...o }).output;

  it("uses more decimals where the drawing is enlarged", () => {
    expect(small('<circle r="0.123456"/>')).toContain('r=".123"');
    expect(small('<g transform="scale(100)"><circle r="0.123456"/></g>')).toContain('r=".12346"');
    expect(small('<circle r="0.123456"/>', 'viewBox="0 0 1 1"')).toContain('r=".1235"');
    expect(small('<defs><circle id="a" r="0.123456"/></defs><use href="#a" transform="scale(100)"/>')).toContain('r=".12346"');
    expect(small('<symbol id="a" viewBox="0 0 1 1"><circle r="0.123456"/></symbol><use href="#a"/>')).toContain('r=".1235"');
  });

  it("doesn't round shares to nothing", () => {
    const out = small('<linearGradient id="g" x1="0.25" gradientTransform="matrix(0.5 0 0 0.5 0.25 0)"><stop offset="0.4" stop-opacity="0.45"/></linearGradient>', undefined, { precision: 0 });
    expect(out).toContain('x1=".25"');
    expect(out).toContain("matrix(.5 0 0 .5 .25 0)");
    expect(out).toContain('offset=".4" stop-opacity=".45"');
  });

  it("keeps plain groups that styles or animations need", () => {
    const g = "<g><circle r=\"1\"/><circle r=\"2\"/></g>";
    expect(small(g)).not.toContain("<g>");
    expect(small(`<style>.a{fill:red}</style>${g}`)).not.toContain("<g>");
    expect(small(`<style>circle:nth-child(2){fill:red}</style>${g}`)).toContain("<g>");
    expect(small(`<style>g > circle{fill:red}</style>${g}`)).toContain("<g>");
    expect(small('<g><animateTransform attributeName="transform" type="rotate" to="360"/><circle r="1"/></g>')).toContain("<g><animateTransform");
    expect(small('<g><title>Wheel</title><circle r="1"/></g>')).toContain("<g><title>");
  });
});
