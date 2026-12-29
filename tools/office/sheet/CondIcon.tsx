import { iconShapes } from "./icons";

/** An icon of conditional formatting, for sighted people: what it says is in the cell's label. */
export function CondIcon({ set, index, size, style, ...rest }: { set: string; index: number; size: number; style?: React.CSSProperties; "data-icon"?: string }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} style={style} className="shrink-0" aria-hidden="true" {...rest}>
      {iconShapes(set, index).map((s, i) => (
        <path key={i} d={s.d} fill={s.fill ?? "none"} stroke={s.stroke} strokeWidth={s.stroke ? (s.fill ? 1 : 2) : undefined} transform={s.turn ? `rotate(${s.turn} 8 8)` : undefined} />
      ))}
    </svg>
  );
}
