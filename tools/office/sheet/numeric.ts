/**
 * The mathematics behind more of the spreadsheet's functions: pairs of numbers, spread, the normal distribution,
 * loans and depreciation, day counts, and numbers written in other bases. Plain numbers in and out; NaN stands
 * for a value that isn't defined. Own code.
 */
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const mean = (ns: number[]) => sum(ns) / ns.length;

/* ---------- pairs ---------- */

/** What the functions on two rows of numbers need: their sizes, means and sums of squares about them. */
export function pairs(xs: number[], ys: number[]) {
  const [mx, my] = [mean(xs), mean(ys)];
  let [xx, yy, xy] = [0, 0, 0];
  xs.forEach((x, i) => {
    xx += (x - mx) ** 2;
    yy += (ys[i]! - my) ** 2;
    xy += (x - mx) * (ys[i]! - my);
  });
  return { n: xs.length, mx, my, xx, yy, xy };
}

/* ---------- one list ---------- */

const deviation = (ns: number[], m: number) => Math.sqrt(sum(ns.map((x) => (x - m) ** 2)) / (ns.length - 1));
export function skew(ns: number[]): number {
  const [n, m] = [ns.length, mean(ns)];
  const s = deviation(ns, m);
  return n < 3 || !s ? NaN : (n / ((n - 1) * (n - 2))) * sum(ns.map((x) => ((x - m) / s) ** 3));
}
export function kurt(ns: number[]): number {
  const [n, m] = [ns.length, mean(ns)];
  const s = deviation(ns, m);
  if (n < 4 || !s) return NaN;
  return ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * sum(ns.map((x) => ((x - m) / s) ** 4)) - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3));
}
/** Where a value stands among the numbers, from 0 for the lowest to 1; null outside them. */
export function percentRank(ns: number[], x: number, digits: number): number | null {
  const sorted = [...ns].sort((a, b) => a - b);
  const last = sorted.length - 1;
  if (last < 0 || x < sorted[0]! || x > sorted[last]!) return null;
  if (last === 0) return 1;
  let i = sorted.findIndex((v) => v >= x);
  if (sorted[i] !== x) i = i - 1 + (x - sorted[i - 1]!) / (sorted[i]! - sorted[i - 1]!);
  const f = 10 ** digits;
  return Math.floor(Number(((i / last) * f).toPrecision(15))) / f;
}

/* ---------- the normal distribution ---------- */

export const density = (z: number) => Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);
/** The share of a standard normal distribution below z. */
export function normal(z: number): number {
  const x = Math.abs(z);
  let tail: number;
  if (x > 3) {
    let f = x;
    for (let k = 40; k > 0; k--) f = x + k / f;
    tail = density(x) / f;
  } else {
    let [term, all] = [x, x];
    for (let k = 3; term > 1e-18; k += 2) all += term *= (x * x) / k;
    tail = 0.5 - density(x) * all;
  }
  return z < 0 ? tail : 1 - tail;
}
/** The z below which a share of the distribution lies. */
export function normalInverse(p: number): number {
  if (!(p > 0 && p < 1)) return NaN;
  if (p > 0.5) return -normalInverse(1 - p);
  // A known rational estimate (Hastings), good to three places, then steps of Halley's method, each tripling the digits.
  const t = Math.sqrt(-2 * Math.log(p));
  let z = (2.515517 + 0.802853 * t + 0.010328 * t * t) / (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t ** 3) - t;
  for (let i = 0; i < 3; i++) {
    const u = (normal(z) - p) / density(z);
    if (!Number.isFinite(u)) break;
    z -= u / (1 + (z * u) / 2);
  }
  return z;
}

/* ---------- loans and depreciation ---------- */

export function payment(rate: number, count: number, pv: number, fv: number, due: number): number {
  if (rate === 0) return -(pv + fv) / count;
  const growth = (1 + rate) ** count;
  return (-(pv * growth + fv) * rate) / ((1 + rate * due) * (growth - 1));
}
/** What is owed right after payment k. */
const owed = (rate: number, k: number, pmt: number, pv: number, due: number) => {
  if (k === 0) return pv;
  if (rate === 0) return pv + pmt * k;
  const growth = (1 + rate) ** k;
  return (pv * growth + (pmt * (1 + rate * due) * (growth - 1)) / rate) / (due ? 1 + rate : 1);
};
/** The part of the payments `from` to `to` that pays the loan back, and the interest in them. */
export function shares(rate: number, count: number, pv: number, fv: number, due: number, from: number, to: number): { principal: number; interest: number } {
  const pmt = payment(rate, count, pv, fv, due);
  const principal = owed(rate, to, pmt, pv, due) - owed(rate, from - 1, pmt, pv, due);
  return { principal, interest: pmt * (to - from + 1) - principal };
}
/** Fixed declining balance, with the rate rounded to three places as Excel does. */
export function decliningFixed(cost: number, salvage: number, life: number, period: number, month: number): number {
  const rate = Math.round((1 - (salvage / cost) ** (1 / life)) * 1000) / 1000;
  const first = (cost * rate * month) / 12;
  if (period === 1) return first;
  const left = (cost - first) * (1 - rate) ** (period - 2);
  return period > life ? (left * rate * (12 - month)) / 12 : left * rate;
}
export function decliningDouble(cost: number, salvage: number, life: number, period: number, factor: number): number {
  const rate = Math.min(1, factor / life);
  const left = (p: number) => (rate === 1 ? (p === 0 ? cost : 0) : cost * (1 - rate) ** p);
  const [before, after] = [left(period - 1), left(period)];
  return Math.max(0, after < salvage ? before - salvage : before - after);
}

/* ---------- days ---------- */

type Ymd = [year: number, month: number, day: number];
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const lastOfFebruary = ([y, m, d]: Ymd) => m === 2 && d === (leap(y) ? 29 : 28);
const between = ([y1, m1]: Ymd, d1: number, [y2, m2]: Ymd, d2: number) => (y2 - y1) * 360 + (m2 - m1) * 30 + (d2 - d1);

/** Days between two dates in years of twelve months of 30 days. */
export function days360(a: Ymd, b: Ymd, european: boolean): number {
  if (european) return between(a, Math.min(30, a[2]), b, Math.min(30, b[2]));
  const from = a[2] === 31 || lastOfFebruary(a) ? 30 : a[2];
  return between(a, from, b, b[2] === 31 && from === 30 ? 30 : b[2]);
}
/** The part of a year between two dates (the first not after the second) that lie `days` apart. */
export function yearShare(a: Ymd, b: Ymd, days: number, basis: number): number {
  if (basis === 2) return days / 360;
  if (basis === 3) return days / 365;
  if (basis === 4) return days360(a, b, true) / 360;
  if (basis === 0) {
    const from = a[2] === 31 || lastOfFebruary(a) ? 30 : a[2];
    const to = (lastOfFebruary(a) && lastOfFebruary(b)) || (b[2] === 31 && from === 30) ? 30 : b[2];
    return between(a, from, b, to) / 360;
  }
  const [[y1, m1, d1], [y2, m2, d2]] = [a, b];
  if (y1 === y2) return days / (leap(y1) ? 366 : 365);
  if (y2 === y1 + 1 && (m1 > m2 || (m1 === m2 && d1 >= d2))) {
    const has = (leap(y1) && m1 < 3) || (leap(y2) && (m2 > 2 || (m2 === 2 && d2 === 29)));
    return days / (has ? 366 : 365);
  }
  let all = 0;
  for (let y = y1; y <= y2; y++) all += leap(y) ? 366 : 365;
  return days / (all / (y2 - y1 + 1));
}

/* ---------- numbers in other bases ---------- */

const VALUES: [string, number][] = [["M", 1000], ["D", 500], ["C", 100], ["L", 50], ["X", 10], ["V", 5], ["I", 1]];
/** A Roman numeral; forms 1 to 4 are ever shorter ones. */
export function roman(value: number, form: number): string {
  let [left, out] = [value, ""];
  for (let i = 0; i < 7; i += 2) {
    const digit = Math.floor(left / VALUES[i]![1]);
    if (digit % 5 !== 4) {
      out += (digit > 4 ? VALUES[i - 1]![0] : "") + VALUES[i]![0].repeat(digit % 5);
      left %= VALUES[i]![1];
      continue;
    }
    const big = VALUES[digit === 4 ? i - 1 : i - 2]!;
    let small = i;
    for (let k = 0; k < form && small < 6 && big[1] - VALUES[small + 1]![1] <= left; k++) small++;
    out += VALUES[small]![0] + big[0];
    left += VALUES[small]![1] - big[1];
  }
  return out;
}
export function arabic(text: string): number {
  const t = text.trim();
  const m = t.length <= 255 && /^(-?)([MDCLXVI]*)$/i.exec(t);
  if (!m) return NaN;
  const ns = [...m[2]!.toUpperCase()].map((c) => VALUES.find(([l]) => l === c)![1]);
  const all = ns.reduce((a, v, i) => a + (v < (ns[i + 1] ?? 0) ? -v : v), 0);
  return m[1] && all ? -all : all;
}

/** Whole numbers in up to ten binary, octal or hexadecimal digits, negative ones as the upper half; null for others. */
export function toDigits(value: number, base: number, places?: number): string | null {
  const half = base ** 10 / 2;
  if (value < -half || value >= half) return null;
  if (value < 0) return (value + 2 * half).toString(base).toUpperCase();
  const out = value.toString(base).toUpperCase();
  return places === undefined ? out : places < out.length || places > 10 ? null : out.padStart(places, "0");
}
export function fromDigits(text: string, base: number): number {
  if (text.length > 10 || !{ 2: /^[01]*$/, 8: /^[0-7]*$/, 16: /^[0-9a-f]*$/i }[base]!.test(text)) return NaN;
  const value = text ? parseInt(text, base) : 0;
  return value >= base ** 10 / 2 ? value - base ** 10 : value;
}
