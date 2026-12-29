/** The icons of conditional formatting's icon sets, in a 16 × 16 box. Own drawings, unit-tested. */

interface IconShape {
  d: string;
  fill?: string;
  stroke?: string;
  /** Degrees turned clockwise about the middle. */
  turn?: number;
}

/** The sets of Excel 2007, which XLSX files name without an extension, and how many icons each has. */
export const ICON_SETS: Record<string, number> = {
  "3Arrows": 3,
  "3ArrowsGray": 3,
  "3Flags": 3,
  "3TrafficLights1": 3,
  "3TrafficLights2": 3,
  "3Signs": 3,
  "3Symbols": 3,
  "3Symbols2": 3,
  "4Arrows": 4,
  "4ArrowsGray": 4,
  "4RedToBlack": 4,
  "4Rating": 4,
  "4TrafficLights": 4,
  "5Arrows": 5,
  "5ArrowsGray": 5,
  "5Rating": 5,
  "5Quarters": 5,
};
export const DEFAULT_ICONS = "3TrafficLights1";
/** Whether a set is known and has this many icons. */
export const knownIcons = (set: string | undefined, count: number) => Object.hasOwn(ICON_SETS, set ?? DEFAULT_ICONS) && ICON_SETS[set ?? DEFAULT_ICONS] === count;

const [RED, YELLOW, GREEN, BLACK, GRAY, PINK, BLUE, PALE] = ["#d9453d", "#e8b923", "#4e9a4e", "#404040", "#7f7f7f", "#eba6a2", "#4472c4", "#cfcfcf"];
const CIRCLE = "M8 1.5a6.5 6.5 0 0 0 0 13a6.5 6.5 0 0 0 0-13z";
const ARROW = "M8 1.5L14 8h-3.5v6.5h-5V8H2z";
const TRIANGLE = "M8 1.5L15 14H1z";
const DIAMOND = "M8 1L15 8L8 15L1 8z";
const MARKS = ["M5.3 5.3l5.4 5.4M10.7 5.3l-5.4 5.4", "M8 4v5M8 11.4v.6", "M4.5 8.5L7 11l4.5-5.5"];
const PIES = ["", "M8 8V1.5A6.5 6.5 0 0 1 14.5 8z", "M8 1.5a6.5 6.5 0 0 1 0 13z", "M8 8V1.5a6.5 6.5 0 1 1-6.5 6.5z", CIRCLE];
/** An outline keeps dark icons visible on a dark page. */
const dot = (fill: string): IconShape => ({ d: CIRCLE, fill, ...(fill === BLACK ? { stroke: "#a0a0a0" } : {}) });

/** An icon's shapes, back to front; the first icon of a set is the one for the lowest values. */
export function iconShapes(set: string, index: number): IconShape[] {
  const count = ICON_SETS[set] ?? 0;
  if (!Object.hasOwn(ICON_SETS, set) || index < 0 || index >= count) return [];
  const rag = count === 3 ? [RED, YELLOW, GREEN] : [BLACK, RED, YELLOW, GREEN];
  const color = rag[index]!;
  if (set.includes("Arrows")) return [{ d: ARROW, turn: 180 - (180 / (count - 1)) * index - (count === 4 ? [0, -15, 15, 0][index]! : 0), fill: set.endsWith("Gray") ? GRAY : index === 0 ? RED : index === count - 1 ? GREEN : YELLOW }];
  switch (set) {
    case "3Flags":
      return [{ d: "M3 1.5h1.5v13H3z", fill: GRAY }, { d: "M4.5 2L14 5.5L4.5 9z", fill: color }];
    case "3TrafficLights2":
      return [{ d: "M1 1h14v14H1z", fill: BLACK, stroke: "#a0a0a0" }, { d: "M8 3.2a4.8 4.8 0 0 0 0 9.6a4.8 4.8 0 0 0 0-9.6z", fill: color }];
    case "3Signs":
      return [{ d: [DIAMOND, TRIANGLE, CIRCLE][index]!, fill: color }];
    case "3Symbols":
      return [dot(color), { d: MARKS[index]!, stroke: index === 1 ? BLACK : "#ffffff" }];
    case "3Symbols2":
      return [{ d: MARKS[index]!, stroke: color }];
    case "4RedToBlack":
      return [dot([BLACK, GRAY, PINK, RED][index]!)];
    case "4Rating":
    case "5Rating":
      return [0, 1, 2, 3].map((i) => ({ d: `M${1 + i * 3.7} ${11 - i * 3}h2.9V14.5h-2.9z`, fill: i < index + (count === 4 ? 1 : 0) ? BLUE : PALE }));
    case "5Quarters":
      return [{ d: CIRCLE, fill: "#ffffff", stroke: GRAY }, ...(index ? [{ d: PIES[index]!, fill: BLACK }] : [])];
    default:
      return [dot(color)];
  }
}

/** An icon as SVG text, for printed pages. */
export function iconSvg(set: string, index: number, style: string): string {
  const shapes = iconShapes(set, index).map((s) => `<path d="${s.d}" fill="${s.fill ?? "none"}"${s.stroke ? ` stroke="${s.stroke}" stroke-width="${s.fill ? 1 : 2}"` : ""}${s.turn ? ` transform="rotate(${s.turn} 8 8)"` : ""}/>`);
  return shapes.length ? `<svg viewBox="0 0 16 16" style="${style}" aria-hidden="true">${shapes.join("")}</svg>` : "";
}
