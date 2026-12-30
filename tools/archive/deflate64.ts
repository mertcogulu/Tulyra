/** Deflate64 decompression ("enhanced deflate", ZIP method 9), which fflate doesn't read: a 64 KB window and matches of up to 65,538 bytes. */

export class Deflate64Error extends Error {
  constructor(detail: string) {
    super(`corrupt: deflate64 ${detail}`);
    this.name = "Deflate64Error";
  }
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 3];
const LEN_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 16];
const DIST_BITS = Array.from({ length: 32 }, (_, i) => (i < 4 ? 0 : (i >> 1) - 1));
const DIST_BASE = DIST_BITS.reduce<number[]>((a, _, i) => [...a, i ? a[i - 1]! + (1 << DIST_BITS[i - 1]!) : 1], []);
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Codes {
  count: Uint16Array;
  symbol: Uint16Array;
}
function codes(lengths: Uint8Array): Codes {
  const count = new Uint16Array(16);
  for (const l of lengths) count[l]!++;
  count[0] = 0;
  let left = 1;
  for (let l = 1; l < 16; l++) {
    left = left * 2 - count[l]!;
    if (left < 0) throw new Deflate64Error("code lengths");
  }
  const next = new Uint16Array(16);
  for (let l = 1; l < 15; l++) next[l + 1] = next[l]! + count[l]!;
  const symbol = new Uint16Array(lengths.length);
  lengths.forEach((l, s) => {
    if (l) symbol[next[l]!++] = s;
  });
  return { count, symbol };
}
const FIXED = () => [codes(Uint8Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8))), codes(new Uint8Array(32).fill(5))] as const;

export function inflate64(input: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  let pos = 0;
  let buf = 0;
  let have = 0;
  const read = (n: number): number => {
    while (have < n) {
      if (pos >= input.length) throw new Deflate64Error("data ends early");
      buf |= input[pos++]! << have;
      have += 8;
    }
    const v = buf & ((1 << n) - 1);
    buf >>>= n;
    have -= n;
    return v;
  };
  const symbol = (h: Codes): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let l = 1; l < 16; l++) {
      code |= read(1);
      const c = h.count[l]!;
      if (code - c < first) return h.symbol[index + code - first]!;
      index += c;
      first = (first + c) << 1;
      code <<= 1;
    }
    throw new Deflate64Error("code");
  };
  for (let last = 0; !last; ) {
    last = read(1);
    const type = read(2);
    if (type === 0) {
      buf = have = 0;
      if (pos + 4 > input.length) throw new Deflate64Error("data ends early");
      const len = input[pos]! | (input[pos + 1]! << 8);
      if ((len ^ 0xffff) !== (input[pos + 2]! | (input[pos + 3]! << 8))) throw new Deflate64Error("stored length");
      pos += 4;
      if (pos + len > input.length) throw new Deflate64Error("data ends early");
      if (at + len > size) throw new Deflate64Error("longer than announced");
      out.set(input.subarray(pos, pos + len), at);
      pos += len;
      at += len;
      continue;
    }
    if (type === 3) throw new Deflate64Error("block type");
    let [literal, distance]: readonly [Codes, Codes] = type === 1 ? FIXED() : [codes(new Uint8Array(1)), codes(new Uint8Array(1))];
    if (type === 2) {
      const nl = read(5) + 257;
      const nd = read(5) + 1;
      const nc = read(4) + 4;
      const small = new Uint8Array(19);
      for (let i = 0; i < nc; i++) small[ORDER[i]!] = read(3);
      const h = codes(small);
      const lengths = new Uint8Array(nl + nd);
      for (let i = 0; i < lengths.length; ) {
        const s = symbol(h);
        if (s < 16) {
          lengths[i++] = s;
          continue;
        }
        if (s === 16 && !i) throw new Deflate64Error("repeat");
        const value = s === 16 ? lengths[i - 1]! : 0;
        const times = s === 16 ? 3 + read(2) : s === 17 ? 3 + read(3) : 11 + read(7);
        if (i + times > lengths.length) throw new Deflate64Error("repeat");
        lengths.fill(value, i, (i += times));
      }
      [literal, distance] = [codes(lengths.subarray(0, nl)), codes(lengths.subarray(nl))];
    }
    for (;;) {
      const s = symbol(literal);
      if (s === 256) break;
      if (s < 256) {
        if (at >= size) throw new Deflate64Error("longer than announced");
        out[at++] = s;
        continue;
      }
      if (s > 285) throw new Deflate64Error("length");
      const len = LEN_BASE[s - 257]! + read(LEN_BITS[s - 257]!);
      const d = symbol(distance);
      const dist = DIST_BASE[d]! + read(DIST_BITS[d]!);
      if (dist > at) throw new Deflate64Error("distance");
      if (at + len > size) throw new Deflate64Error("longer than announced");
      for (let k = 0; k < len; k++, at++) out[at] = out[at - dist]!;
    }
  }
  if (at !== size) throw new Deflate64Error("shorter than announced");
  return out;
}
