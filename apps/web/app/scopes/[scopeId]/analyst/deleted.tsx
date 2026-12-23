"use client";
import { useEffect, useRef } from "react";
import { Notice } from "../../../ui";

/** The answer to a deletion, on the page that follows it. It takes the focus, so it is read out. */
export function DeletedNotice() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  return <div ref={box} tabIndex={-1} className="told"><Notice tone="good" title="The report was deleted">You can ask the same question again. It counts as a new request.</Notice></div>;
}
