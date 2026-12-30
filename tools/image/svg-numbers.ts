/**
 * Shorter numbers for the SVG optimizer (own code): plain values, path data and transforms, rounded so that the drawing stays in place.
 * Relative path commands are rounded against the point really reached, so errors don't add up along the path.
 */

/** Shortest text for a number at a precision: 0.500 → .5, -0.25 → -.25, 1e-7 → 0. */
export function fmtNum(n: number, precision: number | null): string {
  let v = precision === null ? n : Number(n.toFixed(precision));
  if (Object.is(v, -0)) v = 0;
  let s = String(v);
  if (/e/i.test(s)) {
    // Very small or large numbers: plain decimal when that's not longer.
    const fixed = v.toFixed(Math.min(20, precision ?? 20)).replace(/\.?0+$/, "");
    if (fixed.length <= s.length) s = fixed;
  }
  return s.replace(/^(-?)0\./, "$1.");
}

/** Joins numbers with the fewest separators that keep them apart. */
export function joinNums(nums: string[]): string {
  let out = "";
  let prev = "";
  for (const n of nums) {
    if (prev && !(n.startsWith("-") || (n.startsWith(".") && /[.eE]/.test(prev)))) out += " ";
    out += n;
    prev = n;
  }
  return out;
}

const PATH_ARGS: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

type Command = [letter: string, args: number[]];

/** The commands with their numbers; null if the data has anything else in it. Arc flags may stand without a gap: "0 01.5.5". */
function readPath(d: string): Command[] | null {
  const number = /[\s,]*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/y;
  const flag = /[\s,]*([01])/y;
  const letter = /[\s,]*([MmLlHhVvCcSsQqTtAaZz])/y;
  const end = /[\s,]*$/y;
  const out: Command[] = [];
  let at = 0;
  const next = (re: RegExp): string | null => {
    re.lastIndex = at;
    const m = re.exec(d);
    if (!m) return null;
    at = re.lastIndex;
    return m[1] ?? "";
  };
  while (next(end) === null) {
    const cmd = next(letter);
    if (!cmd || (!out.length && cmd.toLowerCase() !== "m")) return null;
    const n = PATH_ARGS[cmd.toLowerCase()]!;
    const args: number[] = [];
    out.push([cmd, args]);
    if (!n) continue;
    for (;;) {
      const v = next(n === 7 && (args.length % 7 === 3 || args.length % 7 === 4) ? flag : number);
      if (v === null) break;
      args.push(Number(v));
    }
    if (!args.length || args.length % n) return null;
  }
  return out.length ? out : null;
}

/** Minified path data; returns the input unchanged if it doesn't parse. */
export function minifyPath(d: string, precision: number | null): string {
  const commands = readPath(d);
  if (!commands) return d;
  // The current point and the subpath's start: as drawn by the source, and as drawn by the rounded numbers.
  let [x, y, sx, sy] = [0, 0, 0, 0];
  let [rx, ry, rsx, rsy] = [0, 0, 0, 0];
  let out = "";
  for (const [letter, args] of commands) {
    out += letter;
    const c = letter.toLowerCase();
    if (c === "z") {
      [x, y, rx, ry] = [sx, sy, rsx, rsy];
      continue;
    }
    if (precision === null) {
      out += joinNums(args.map((v) => fmtNum(v, null)));
      continue;
    }
    const rel = letter === c;
    const n = PATH_ARGS[c]!;
    const nums: string[] = [];
    for (let i = 0; i < args.length; i += n) {
      const g = args.slice(i, i + n);
      const [ox, oy] = rel ? [x, y] : [0, 0];
      const [rox, roy] = rel ? [rx, ry] : [0, 0];
      const px = (v: number, p = precision) => fmtNum(ox + v - rox, p);
      const py = (v: number, p = precision) => fmtNum(oy + v - roy, p);
      let endX: string | null = null;
      let endY: string | null = null;
      if (c === "h") nums.push((endX = px(g[0]!)));
      else if (c === "v") nums.push((endY = py(g[0]!)));
      else {
        let p = precision;
        if (c === "a") {
          // An arc between two near points is almost a full circle: its place hangs on the small distance, and it vanishes without one.
          const chord = Math.hypot(ox + g[5]! - x, oy + g[6]! - y);
          const radius = Math.max(Math.abs(g[0]!), Math.abs(g[1]!));
          if (chord > 0 && chord < radius / 4) p = Math.min(12, precision + Math.min(6, Math.ceil(Math.log10(radius / chord))));
          nums.push(fmtNum(g[0]!, p), fmtNum(g[1]!, p), fmtNum(g[2]!, precision), String(g[3]), String(g[4]));
        } else for (let k = 0; k < n - 2; k += 2) nums.push(px(g[k]!), py(g[k + 1]!));
        nums.push((endX = px(g[n - 2]!, p)), (endY = py(g[n - 1]!, p)));
      }
      if (endX !== null) {
        x = ox + g[c === "h" ? 0 : n - 2]!;
        rx = rox + Number(endX);
      }
      if (endY !== null) {
        y = oy + g[n - 1]!;
        ry = roy + Number(endY);
      }
      // Further pairs after a move are lines.
      if (c === "m" && i === 0) [sx, sy, rsx, rsy] = [x, y, rx, ry];
    }
    out += joinNums(nums);
  }
  return out;
}

const TRANSFORM = /[\s,]*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)/y;

/** The functions of a transform attribute; null if it holds anything else. */
function readTransform(value: string): [name: string, args: number[]][] | null {
  const out: [string, number[]][] = [];
  let at = 0;
  while (value.slice(at).trim()) {
    TRANSFORM.lastIndex = at;
    const m = TRANSFORM.exec(value);
    if (!m) return null;
    at = TRANSFORM.lastIndex;
    const args = m[2]!.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? [];
    if (/[^-+\d.,eE\s]/.test(m[2]!) || !{ matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] }[m[1]!]!.includes(args.length)) return null;
    out.push([m[1]!, args]);
  }
  return out;
}

/** How much a transform enlarges what is drawn in it. */
export function transformScale(value: string): number {
  let k = 1;
  for (const [name, a] of readTransform(value) ?? []) {
    if (name === "matrix") k *= Math.max(Math.hypot(a[0]!, a[1]!), Math.hypot(a[2]!, a[3]!));
    else if (name === "scale") k *= Math.max(...a.map(Math.abs));
  }
  return k;
}

/**
 * A transform with rounded numbers. Distances get the given decimals; factors and angles get three more, counted from the largest factor's
 * first digit, as they are multiplied by coordinates that may be large.
 */
export function minifyTransform(value: string, precision: number | null): string {
  const list = readTransform(value);
  if (!list) return value;
  return list
    .map(([name, a]) => {
      const factors = name === "matrix" ? 4 : name === "translate" ? 0 : name === "scale" ? a.length : 1;
      const largest = Math.max(...a.slice(0, factors).map(Math.abs), 0);
      const more = largest > 0 ? 3 + Math.min(9, Math.max(0, -Math.floor(Math.log10(largest)) - 1)) : 3;
      return `${name}(${a.map((v, i) => fmtNum(v, precision === null ? null : precision + (i < factors ? more : 0))).join(" ")})`;
    })
    .join(" ");
}
