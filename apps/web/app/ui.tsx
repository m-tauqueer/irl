import type { ReactNode } from "react";
import { formatUtc } from "../lib/format";
import { Icon, type IconName } from "./icons";

export type Tone = "neutral" | "good" | "warn" | "bad";
const TONE_ICON: Record<Tone, IconName> = { neutral: "info", good: "check", warn: "warn", bad: "bad" };

export function PageHead({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return <header className="page-head"><div className="stack-tight"><h1>{title}</h1>{children && <p className="muted">{children}</p>}</div>{actions}</header>;
}

export function Card({ title, aside, children, id, level = 2 }: { title?: string; aside?: ReactNode; children: ReactNode; id?: string; level?: 2 | 3 }) {
  const Heading = `h${level}` as "h2" | "h3";
  return <section className="card" id={id}>{title && <div className="card-head"><Heading>{title}</Heading>{aside}</div>}{children}</section>;
}

export function Badge({ tone = "neutral", children, icon }: { tone?: Tone; children: ReactNode; icon?: IconName }) {
  return <span className={`badge badge-${tone}`}><Icon name={icon ?? TONE_ICON[tone]} size={15} />{children}</span>;
}

export function Notice({ tone = "neutral", title, children }: { tone?: Tone; title?: string; children?: ReactNode }) {
  return <div className={`notice notice-${tone}`}><Icon name={TONE_ICON[tone]} /><div>{title && <strong>{title}</strong>}{children && <div>{children}</div>}</div></div>;
}

export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="empty"><h2>{title}</h2><p>{children}</p>{action}</div>;
}

/** A value or the reason there is none. Missing is never rendered as 0. */
export function Stat({ label, value, missing, note }: { label: string; value: string | null; missing?: string; note?: ReactNode }) {
  return <div className="stat"><div className="stat-label">{label}</div>
    {value === null ? <div className="stat-value is-missing">{missing ?? "Unavailable"}</div> : <div className={`stat-value num${value.length > 13 ? " is-long" : ""}`}>{value}</div>}
    {note && <div className="stat-note">{note}</div>}</div>;
}

export function Time({ at, fallback = "never" }: { at: string | null | undefined; fallback?: string }) {
  return at ? <time dateTime={at} className="num">{formatUtc(at)}</time> : <>{fallback}</>;
}

export function Skeleton({ label = "Loading" }: { label?: string }) {
  return <div className="stack"><p className="sr-only" role="status">{label}</p>
    <div aria-hidden="true" className="stack"><div className="skeleton" style={{ height: 34, width: "min(260px, 60%)" }} /><div className="skeleton" style={{ height: 96 }} /><div className="skeleton" style={{ height: 260 }} /></div>
  </div>;
}
