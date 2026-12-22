"use client";
import { useEffect, useState } from "react";
import { fromLocalInput, toLocalInput } from "../lib/entry";
import { formatUtc } from "../lib/format";

const minute = () => new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();

/**
 * A time typed in the reader's own zone, which the label names, and sent as a UTC instant. The line below repeats it
 * in UTC, the zone every table uses. With `now` it follows the clock until it is edited or sent, so a form left open
 * does not store an old time, and a second try sends the same one.
 */
export function LocalTime({ name, label, required = false, hint, now = false, initial = null }: { name: string; label: string; required?: boolean; hint?: string; now?: boolean; initial?: string | null }) {
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  const [zone, setZone] = useState<string | null>(null);
  const [time, setTime] = useState<{ typed: string; iso: string; skipped: boolean }>({ typed: "", iso: "", skipped: false });
  // The zone is the browser's, so everything starts after the first paint.
  useEffect(() => {
    if (!input) return;
    let following = now;
    const show = (iso: string | null) => setTime(iso ? { typed: toLocalInput(new Date(iso)), iso, skipped: false } : { typed: "", iso: "", skipped: false });
    const start = () => { following = now; show(now ? minute() : initial); };
    const stop = (event: Event) => { if (event.type === "submit" || event.target === input) following = false; };
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    start();
    const timer = setInterval(() => { if (following) show(minute()); }, 15_000);
    const form = input.form;
    form?.addEventListener("submit", stop);
    form?.addEventListener("input", stop);
    form?.addEventListener("reset", start);
    return () => { clearInterval(timer); form?.removeEventListener("submit", stop); form?.removeEventListener("input", stop); form?.removeEventListener("reset", start); };
  }, [input, now, initial]);
  function type(typed: string) {
    const read = fromLocalInput(typed);
    setTime({ typed, iso: read?.iso ?? "", skipped: read?.skipped ?? false });
  }
  return <label className="field">{label} (your time{zone ? `, ${zone}` : ""})<input ref={setInput} className="input" type="datetime-local" step={/:\d\d\.000Z$/.test(time.iso) && !time.iso.endsWith(":00.000Z") ? 1 : 60} required={required} value={time.typed} onChange={(event) => type(event.target.value)} />
    <input type="hidden" name={name} value={time.iso} />
    <span className="hint">{time.iso ? `${time.skipped ? "The clocks skipped that time, so it is read as " : ""}${formatUtc(time.iso)}` : hint}</span></label>;
}
