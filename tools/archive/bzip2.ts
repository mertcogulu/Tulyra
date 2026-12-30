/** Bzip2 decompression, for 7z and ZIP entries whose size is known. Checks every block's CRC-32; a longer output than announced fails. */

export class Bzip2Error extends Error {
  constructor(detail: string) {
    super(`corrupt: bzip2 ${detail}`);
    this.name = "Bzip2Error";
  }
}

const MAX_BITS = 20;
const GROUP = 50;

/** CRC-32 with the polynomial's bits the other way round than in ZIP. */
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n << 24;
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    t[n] = c >>> 0;
  }
  return t;
})();

class Bits {
  private at = 0;
  private buf = 0;
  private have = 0;
  constructor(private readonly b: Uint8Array) {}
  /** Up to 24 bits. */
  read(n: number): number {
    while (this.have < n) {
      if (this.at >= this.b.length) throw new Bzip2Error("data ends early");
      this.buf = ((this.buf & 0xffffff) << 8) | this.b[this.at++]!;
      this.have += 8;
    }
    this.have -= n;
    return (this.buf >>> this.have) & ((1 << n) - 1);
  }
  read32(): number {
    return ((this.read(16) << 16) | this.read(16)) >>> 0;
  }
  align() {
    this.have -= this.have % 8;
  }
  get more(): boolean {
    return this.at - this.have / 8 + 4 <= this.b.length;
  }
}

interface Table {
  min: number;
  /** Largest code of each length, or -1. */
  limit: Int32Array;
  /** What to subtract from a code of each length to get its place in `perm`. */
  base: Int32Array;
  perm: Uint16Array;
}

function table(lengths: Uint8Array): Table {
  const count = new Int32Array(MAX_BITS + 2);
  for (const l of lengths) count[l]!++;
  const perm = new Uint16Array(lengths.length);
  const limit = new Int32Array(MAX_BITS + 1).fill(-1);
  const base = new Int32Array(MAX_BITS + 1);
  let min = MAX_BITS;
  let code = 0;
  let n = 0;
  for (let len = 1; len <= MAX_BITS; len++) {
    if (count[len]) {
      min = Math.min(min, len);
      base[len] = code - n;
      for (let s = 0; s < lengths.length; s++) if (lengths[s] === len) perm[n++] = s;
      code += count[len]!;
      if (code > 1 << len) throw new Bzip2Error("code lengths");
      limit[len] = code - 1;
    }
    code <<= 1;
  }
  return { min, limit, base, perm };
}

export function decodeBzip2(input: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const bits = new Bits(input);
  let at = 0;
  let tt = new Uint32Array(0);
  const seq = new Uint8Array(256);
  do {
    if (bits.read(24) !== 0x425a68) throw new Bzip2Error("signature");
    const level = bits.read(8) - 48;
    if (level < 1 || level > 9) throw new Bzip2Error("block size");
    const blockSize = level * 100_000;
    if (tt.length < blockSize) tt = new Uint32Array(blockSize);
    let streamCrc = 0;
    for (;;) {
      const [hi, lo] = [bits.read(24), bits.read(24)];
      const crc = bits.read32();
      if (hi === 0x177245 && lo === 0x385090) {
        if (crc !== streamCrc >>> 0) throw new Bzip2Error("stream checksum");
        break;
      }
      if (hi !== 0x314159 || lo !== 0x265359) throw new Bzip2Error("block header");
      if (bits.read(1)) throw new Bzip2Error("randomised block");
      const origin = bits.read(24);

      // The bytes that occur, then the code tables and which one each group of 50 symbols uses.
      const used = bits.read(16);
      let symbols = 0;
      for (let i = 0; i < 16; i++) {
        if (!(used & (0x8000 >> i))) continue;
        const row = bits.read(16);
        for (let k = 0; k < 16; k++) if (row & (0x8000 >> k)) seq[symbols++] = i * 16 + k;
      }
      if (!symbols) throw new Bzip2Error("no symbols");
      const groups = bits.read(3);
      const selectorCount = bits.read(15);
      if (groups < 2 || groups > 6 || !selectorCount) throw new Bzip2Error("tables");
      const order = [0, 1, 2, 3, 4, 5];
      const selectors = new Uint8Array(selectorCount);
      for (let i = 0; i < selectorCount; i++) {
        let j = 0;
        while (bits.read(1)) if (++j >= groups) throw new Bzip2Error("selector");
        const [g] = order.splice(j, 1);
        order.unshift(g!);
        selectors[i] = g!;
      }
      const end = symbols + 1;
      const tables = Array.from({ length: groups }, () => {
        const lengths = new Uint8Array(symbols + 2);
        let len = bits.read(5);
        for (let i = 0; i < lengths.length; i++) {
          while (true) {
            if (len < 1 || len > MAX_BITS) throw new Bzip2Error("code length");
            if (!bits.read(1)) break;
            len += bits.read(1) ? -1 : 1;
          }
          lengths[i] = len;
        }
        return table(lengths);
      });

      // Huffman codes, runs of the front symbol and move-to-front.
      const counts = new Uint32Array(256);
      let n = 0;
      let group = 0;
      let left = 0;
      let t = tables[0]!;
      let run = 0;
      let weight = 1;
      const flush = () => {
        const c = seq[0]!;
        if (n + run > blockSize) throw new Bzip2Error("block too long");
        counts[c]! += run;
        tt.fill(c, n, n + run);
        n += run;
        run = 0;
        weight = 1;
      };
      for (;;) {
        if (!left) {
          if (group >= selectorCount) throw new Bzip2Error("selectors end early");
          t = tables[selectors[group++]!]!;
          left = GROUP;
        }
        left--;
        let len = t.min;
        let code = bits.read(len);
        while (code > t.limit[len]!) {
          if (++len > MAX_BITS) throw new Bzip2Error("code");
          code = (code << 1) | bits.read(1);
        }
        const s = t.perm[code - t.base[len]!]!;
        if (s <= 1) {
          run += weight << s;
          weight <<= 1;
          if (run > blockSize) throw new Bzip2Error("block too long");
          continue;
        }
        if (run) flush();
        if (s === end) break;
        const c = seq[s - 1]!;
        seq.copyWithin(1, 0, s - 1);
        seq[0] = c;
        if (n >= blockSize) throw new Bzip2Error("block too long");
        counts[c]!++;
        tt[n++] = c;
      }
      if (origin >= n) throw new Bzip2Error("origin");

      // The Burrows–Wheeler transform undone: each entry's upper bits lead to the next byte.
      let sum = 0;
      for (let i = 0; i < 256; i++) {
        const c = counts[i]!;
        counts[i] = sum;
        sum += c;
      }
      for (let i = 0; i < n; i++) tt[counts[tt[i]! & 0xff]!++]! |= i << 8;

      // Four equal bytes are followed by how many more there are.
      let blockCrc = 0xffffffff;
      let p = tt[origin]! >>> 8;
      let same = 0;
      let last = -1;
      for (let i = 0; i < n; i++) {
        const e = tt[p]!;
        const c = e & 0xff;
        p = e >>> 8;
        const times = same === 4 ? c : 1;
        if (same === 4) same = 0;
        else {
          same = c === last ? same + 1 : 1;
          last = c;
        }
        if (at + times > size) throw new Bzip2Error("longer than announced");
        for (let k = 0; k < times; k++) {
          out[at++] = last;
          blockCrc = (blockCrc << 8) ^ CRC[((blockCrc >>> 24) ^ last) & 0xff]!;
        }
        if (!same) last = -1;
      }
      blockCrc = ~blockCrc >>> 0;
      if (blockCrc !== crc) throw new Bzip2Error("block checksum");
      streamCrc = ((streamCrc << 1) | (streamCrc >>> 31)) ^ blockCrc;
    }
    bits.align();
  } while (at < size && bits.more);
  if (at !== size) throw new Bzip2Error("shorter than announced");
  return out;
}
