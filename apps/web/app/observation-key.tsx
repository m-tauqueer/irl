"use client";
import { useEffect, useState } from "react";

/**
 * Names one entry, so pressing the button twice or retrying after a lost answer stores it once. Any edit or reset of
 * the form starts a new entry, and so does an accepted request, which may be made again later.
 */
export function ObservationKey({ name = "observationKey" }: { name?: string }) {
  const [key, setKey] = useState("");
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  useEffect(() => {
    const renew = () => setKey(`web-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`);
    renew();
    const form = input?.form;
    form?.addEventListener("input", renew);
    form?.addEventListener("reset", renew);
    form?.addEventListener("accepted", renew);
    return () => { form?.removeEventListener("input", renew); form?.removeEventListener("reset", renew); form?.removeEventListener("accepted", renew); };
  }, [input]);
  return <input ref={setInput} type="hidden" name={name} value={key} readOnly />;
}
