"use client";

/** The spreadsheet editor's panel for the pictures of a sheet: choosing one, its size, place and description, and deleting it. */
import { useState } from "react";
import { MAX_SIDE, MIN_SIDE, type SheetPicture } from "../sheet-pictures";
import { cellName } from "./formula";

/** A field that keeps its value when it is left or Enter is pressed. */
function Field({ label, value, numeric, onKeep, testId }: { label: string; value: string; numeric?: boolean; onKeep: (v: string) => void; testId: string }) {
  const [text, setText] = useState(value);
  const keep = () => {
    if (text === value) return;
    if (numeric && !(Number(text) >= MIN_SIDE && Number(text) <= MAX_SIDE)) return setText(value);
    onKeep(text);
  };
  return (
    <label className="flex flex-col gap-1">
      <span>{label}</span>
      <input
        className={`input min-h-9 ${numeric ? "w-24" : "w-56 max-w-full"}`}
        value={text}
        inputMode={numeric ? "numeric" : undefined}
        maxLength={numeric ? 6 : 1000}
        onChange={(e) => setText(e.target.value)}
        onBlur={keep}
        onKeyDown={(e) => {
          if (e.key === "Enter") keep();
        }}
        data-testid={testId}
      />
    </label>
  );
}

export interface PicturesPanelProps {
  ui: Record<string, string>;
  pictures: SheetPicture[];
  picked: number;
  activeCell: string;
  onPick: (i: number) => void;
  onChange: (change: Partial<SheetPicture>) => void;
  onHere: () => void;
  onDelete: () => void;
}

export function PicturesPanel({ ui, pictures, picked, activeCell, onPick, onChange, onHere, onDelete }: PicturesPanelProps) {
  const p = pictures[picked];
  const label = (x: SheetPicture, i: number) => `${i + 1}. ${cellName(x.row, x.col)}${x.alt ? ` – ${x.alt.slice(0, 40)}` : ""}`;
  return (
    <fieldset className="bg-surface-2 space-y-2 rounded-lg p-3 text-sm" data-testid="sheet-pictures">
      <legend className="sr-only">{ui.pictures}</legend>
      <label className="flex flex-wrap items-center gap-2">
        <span>{ui.pictures}</span>
        <select className="input min-h-9 w-auto max-w-full py-1 text-sm" value={p ? picked : ""} onChange={(e) => onPick(e.target.value === "" ? -1 : Number(e.target.value))} data-testid="sheet-picture-list">
          <option value="">{ui.picturePick}</option>
          {pictures.map((x, i) => (
            <option key={i} value={i}>
              {label(x, i)}
            </option>
          ))}
        </select>
      </label>
      {p && (
        <div key={`${picked}|${p.width}|${p.height}|${p.alt ?? ""}`} className="flex flex-wrap items-end gap-3">
          {/* A new width or height keeps the picture's proportions. */}
          <Field label={ui.pictureWidth!} value={String(Math.round(p.width))} numeric onKeep={(v) => onChange({ width: Number(v), height: (p.height * Number(v)) / p.width })} testId="sheet-picture-width" />
          <Field label={ui.pictureHeight!} value={String(Math.round(p.height))} numeric onKeep={(v) => onChange({ height: Number(v), width: (p.width * Number(v)) / p.height })} testId="sheet-picture-height" />
          <Field label={ui.pictureAlt!} value={p.alt ?? ""} onKeep={(v) => onChange({ alt: v })} testId="sheet-picture-alt" />
          <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={onHere} data-testid="sheet-picture-here">
            {ui.pictureHere!.replace("{cell}", activeCell)}
          </button>
          <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={onDelete} data-testid="sheet-picture-delete">
            {ui.pictureDelete}
          </button>
        </div>
      )}
    </fieldset>
  );
}
