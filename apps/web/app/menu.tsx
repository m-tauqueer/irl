"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** A disclosure: a button that shows a panel of links. Escape closes it and returns focus; leaving it closes it. */
export function Menu({ label, trigger, buttonClass, className, align, children }: { /** Needed when the trigger shows only an icon. */ label?: string; trigger: ReactNode; buttonClass: string; className?: string; align?: "right"; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return <div ref={root} className={`menu ${className ?? ""}`}
    onKeyDown={(event) => { if (event.key === "Escape" && open) { setOpen(false); button.current?.focus(); } }}
    onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false); }}>
    <button ref={button} type="button" className={`btn ${buttonClass}`} aria-expanded={open} aria-controls={id} aria-label={label} onClick={() => setOpen((value) => !value)}>{trigger}</button>
    <div id={id} className={`menu-panel ${align === "right" ? "align-right" : ""}`} hidden={!open}>{children}</div>
  </div>;
}
