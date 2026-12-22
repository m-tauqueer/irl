import { useId } from "react";
import { countersFor } from "@ca/contracts/post-metrics";
import { COUNT_HELP, COUNT_PATTERN } from "../lib/entry";
import { metricLabel } from "../lib/instagram";

export function CountInput({ name, label, value, hint, invalid }: { name: string; label: string; value?: string; hint?: string; invalid?: boolean }) {
  const id = useId();
  // The hint is a description, not part of the name: "Likes", then "Last: 1,204".
  return <div className="field"><label htmlFor={id}>{label}</label><input id={id} className="input" name={name} defaultValue={value} inputMode="text" autoComplete="off" maxLength={32} pattern={COUNT_PATTERN} title={COUNT_HELP} aria-invalid={invalid || undefined} aria-describedby={hint ? `${id}-hint` : undefined} />{hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}</div>;
}

/** One field for every count this platform has. */
export function CountFields({ platform, values = {} }: { platform: string; values?: Record<string, string> }) {
  return <>{countersFor(platform).map((name) => <CountInput key={name} name={name} label={metricLabel(platform, name)} value={values[name]} />)}</>;
}
