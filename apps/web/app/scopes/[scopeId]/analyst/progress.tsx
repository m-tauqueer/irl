"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Notice } from "../../../ui";

/** Every 3 s for two minutes, then every 15 s, for about ten minutes in all. */
const QUICK = 40, LAST = 72;
/** Asks for the page again while a report is being written, and says so when one ends. It pauses while the tab is hidden. */
export function ReportProgress({ active, summary }: { active: number; summary: string }) {
  const router = useRouter();
  const last = useRef(summary);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (last.current === summary) return;
    const region = document.getElementById("announce");
    if (region) region.textContent = summary;
    last.current = summary;
    setAsked(0);
  }, [summary]);
  useEffect(() => {
    if (active === 0 || asked >= LAST) return;
    const timer = setTimeout(() => { if (document.visibilityState === "visible") router.refresh(); setAsked((count) => count + 1); }, asked < QUICK ? 3000 : 15_000);
    return () => clearTimeout(timer);
  }, [active, asked, router]);
  return active > 0 && asked >= LAST ? <Notice tone="warn" title="This is taking longer than expected">The page has stopped checking. Reload it to look again.</Notice> : null;
}
