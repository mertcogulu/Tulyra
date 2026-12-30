/** Turns sound with any number of channels into mono or stereo, for the audio and the video tools. */

const SIDE = 0.7071;
/** The channels that go into left and right, by their number, in the order of WAV files; the bass channel of 5.1 and more is left out. */
const FOLD: Record<number, [number[], number[]]> = {
  3: [[0, 2], [1, 2]],
  4: [[0, 2], [1, 3]],
  5: [[0, 2, 3], [1, 2, 4]],
  6: [[0, 2, 4], [1, 2, 5]],
  7: [[0, 2, 4, 5], [1, 2, 4, 6]],
  8: [[0, 2, 4, 6], [1, 2, 5, 7]],
};

/** Mixes to `channels`: the average for mono; centre, side and back channels folded down with the usual -3 dB for stereo. */
export function mixDown(planes: Float32Array[], channels: number): Float32Array[] {
  const n = planes[0]?.length ?? 0;
  if (planes.length === channels) return planes;
  // Clips of one file may differ: what a clip lacks is silent.
  if (channels > 2) return Array.from({ length: channels }, (_, c) => planes[c] ?? new Float32Array(n));
  if (channels === 2 && planes.length === 1) return [planes[0], planes[0]];
  if (channels === 1) {
    const out = new Float32Array(n);
    for (const p of planes) for (let i = 0; i < n; i++) out[i] += p[i] / planes.length;
    return [out];
  }
  const [left, right] = FOLD[Math.min(8, planes.length)] ?? FOLD[8];
  const fold = (parts: number[]) => {
    const out = new Float32Array(n);
    const norm = 1 / (1 + (parts.length - 1) * SIDE);
    parts.forEach((ch, k) => {
      const w = (k ? SIDE : 1) * norm;
      for (let i = 0; i < n; i++) out[i] += planes[ch][i] * w;
    });
    return out;
  };
  return [fold(left), fold(right)];
}
