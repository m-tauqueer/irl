"use client";
import { useState } from "react";

/** A date and time typed as UTC and sent as an ISO instant. The label says UTC so the browser's zone is never assumed. */
export function UtcInput({ name, label, required = false, hint }: { name: string; label: string; required?: boolean; hint?: string }) {
  const [value, setValue] = useState("");
  return <label className="field">{label} (UTC)<input className="input" type="datetime-local" step={1} required={required} value={value} onChange={(event) => setValue(event.target.value)} />
    <input type="hidden" name={name} value={value ? `${value.length === 16 ? `${value}:00` : value.slice(0, 19)}.000Z` : ""} />{hint && <span className="hint">{hint}</span>}</label>;
}
