"use client";
import { useEffect, useState } from "react";

/** Shown only when scripts run, because without them it could do nothing. */
export function PrintButton() {
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  return ready ? <button type="button" className="btn" onClick={() => window.print()}>Print or save as PDF</button> : null;
}
