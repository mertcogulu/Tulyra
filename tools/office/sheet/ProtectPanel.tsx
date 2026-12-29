"use client";

/** The spreadsheet editor's panel for protecting a sheet, lifting its protection and choosing the cells left open. */
import { useEffect, useRef, useState } from "react";
import { checkPassword, type SheetProtection } from "../protection";

export interface ProtectPanelProps {
  ui: Record<string, string>;
  protection: SheetProtection | undefined;
  /** Whether the active cell is left open, and the selection as shown ("A1:B2"). */
  open: boolean;
  selection: string;
  cancel: string;
  onProtect: (on: boolean) => void;
  onOpenCells: (open: boolean) => void;
  onClose: () => void;
}

export function ProtectPanel({ ui, protection, open, selection, cancel, onProtect, onOpenCells, onClose }: ProtectPanelProps) {
  const [password, setPassword] = useState("");
  const [state, setState] = useState<"" | "busy" | "wrong" | "unknown">("");
  const first = useRef<HTMLElement | null>(null);
  useEffect(() => first.current?.focus(), []);
  const lift = async () => {
    if (!protection?.password) return onProtect(false);
    setState("busy");
    const ok = await checkPassword(protection, password).catch(() => null);
    setPassword("");
    setState(ok ? "" : ok === null ? "unknown" : "wrong");
    if (ok) onProtect(false);
  };
  return (
    <form
      aria-label={ui.protectTitle}
      className="bg-surface-2 space-y-2 rounded-lg p-3 text-sm"
      data-testid="sheet-protect-panel"
      onSubmit={(e) => {
        e.preventDefault();
        if (protection) void lift();
        else onProtect(true);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <p>{protection ? ui.protectedNow : ui.protectHelp}</p>
      {!protection && (
        <label className="flex min-h-8 items-center gap-2">
          <input ref={(el) => void (first.current ??= el)} type="checkbox" checked={open} onChange={(e) => onOpenCells(e.target.checked)} className="size-4 accent-[var(--color-accent)]" data-testid="sheet-protect-open" />
          {ui.protectOpen!.replace("{cells}", selection)}
        </label>
      )}
      {protection?.password && (
        <label className="flex max-w-xs flex-col gap-1">
          <span>{ui.protectPassword}</span>
          <input
            ref={(el) => void (first.current ??= el)}
            type="password"
            className="input min-h-11"
            value={password}
            maxLength={255}
            onChange={(e) => {
              setPassword(e.target.value);
              setState("");
            }}
            autoComplete="off"
            data-testid="sheet-protect-password"
          />
        </label>
      )}
      <p className={state === "busy" ? "text-muted" : "text-danger"} role="status" data-testid="sheet-protect-status">
        {state === "wrong" ? ui.protectWrong : state === "unknown" ? ui.protectUnknown : state === "busy" ? ui.protectChecking : ""}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary min-h-9 px-3 text-sm" disabled={state === "busy" || (!!protection?.password && !password)} data-testid="sheet-protect-apply">
          {protection ? ui.unprotect : ui.protect}
        </button>
        <button type="button" className="btn btn-ghost min-h-9 px-3 text-sm" onClick={onClose}>
          {cancel}
        </button>
      </div>
    </form>
  );
}
