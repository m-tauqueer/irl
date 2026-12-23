"use client";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ageText, refusalText, type Refusal } from "../../../../lib/entry";
import { formatCount, formatUtc } from "../../../../lib/format";
import { metricLabel } from "../../../../lib/instagram";
import { errorMessage } from "../../../../lib/messages";
import { CountInput } from "../../../count-fields";
import "../../../entry.css";
import { LocalTime } from "../../../local-time";
import { ObservationKey } from "../../../observation-key";
import { Badge } from "../../../ui";

interface Age { ageHours: number; state: "DONE" | "UPCOMING" | "DUE" | "MISSED"; opensAt: string; closesAt: string }
export interface QuickUpdate {
  accountId: string; platform: string; counters: string[]; total: number;
  posts: Array<{ postId: string; name: string | null; externalPostId: string | null; publishedAt: string | null; latest: { snapshotId: string; observedAt: string; counts: Record<string, string> } | null; comparable: Age[]; due: boolean }>;
}
type Problem = Refusal & { postId: string };

const shown = (value: string) => /^\d+$/.test(value) ? formatCount(value) : value;
function AgeNote({ ages }: { ages: Age[] }) {
  const due = ages.find((age) => age.state === "DUE"), next = ages.find((age) => age.state === "UPCOMING"), missed = ages.filter((age) => age.state === "MISSED");
  return <>
    {due && <Badge tone="warn" icon="clock">Due: reading at {ageText(due.ageHours)}, until {formatUtc(due.closesAt)}</Badge>}
    {!due && next && <span className="muted small">Next comparable reading at {ageText(next.ageHours)}: from {formatUtc(next.opensAt)}</span>}
    {missed.length > 0 && <span className="muted small">No reading at {missed.map((age) => ageText(age.ageHours)).join(" or ")}</span>}
  </>;
}

/** One time, many posts. A post left blank is not touched; if any row is refused, nothing is stored and the row says why. */
export function QuickUpdateForm({ base, data }: { base: string; data: QuickUpdate }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [pending, setPending] = useState(false);
  const [problems, setProblems] = useState<Map<string, Problem>>(new Map());
  const [message, setMessage] = useState<{ tone: "good" | "bad"; text: string } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const entries = new FormData(event.currentTarget);
    const posts = data.posts.map((post) => ({ postId: post.postId, ...Object.fromEntries(data.counters.map((name) => [name, String(entries.get(`${post.postId}:${name}`) ?? "")]).filter(([, value]) => value!.trim() !== "")) })).filter((row) => Object.keys(row).length > 1);
    setProblems(new Map()); setMessage(null);
    if (posts.length === 0) { setMessage({ tone: "bad", text: "Enter at least one count." }); return; }
    setPending(true);
    try {
      const response = await fetch(`/api/v1${base}/accounts/${data.accountId}/quick-update`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ observedAt: entries.get("observedAt"), observationKey: entries.get("observationKey"), posts }) });
      const result = await response.json().catch(() => ({})) as Refusal & { rows?: Problem[]; stored?: number; alreadyStored?: number };
      if (result.rows) {
        setProblems(new Map(result.rows.map((row) => [row.postId, row])));
        setMessage({ tone: "bad", text: `Nothing was stored. ${result.rows.length === 1 ? "One post needs" : `${result.rows.length} posts need`} a look; the others are kept as typed.` });
        const first = data.posts.find((post) => result.rows!.some((row) => row.postId === post.postId));
        const metric = result.rows.find((row) => row.postId === first?.postId)?.metric ?? data.counters[0];
        form.current?.querySelector<HTMLInputElement>(`[name="${first?.postId}:${metric}"]`)?.focus();
      } else if (!response.ok) setMessage({ tone: "bad", text: refusalText(result, data.platform) ?? errorMessage(result.code) });
      else {
        const count = (result.stored ?? 0) + (result.alreadyStored ?? 0);
        setMessage({ tone: "good", text: `Stored ${count} reading${count === 1 ? "" : "s"}.` });
        form.current?.reset();
        router.refresh();
      }
    } catch { setMessage({ tone: "bad", text: errorMessage("SERVICE_UNAVAILABLE") }); }
    finally { setPending(false); }
  }

  return <section className="card" aria-labelledby="quick-title">
    <div className="card-head"><h2 id="quick-title">Recent posts</h2><span className="muted small">{data.total > data.posts.length ? `Newest ${data.posts.length} of ${data.total}` : `${data.total} post${data.total === 1 ? "" : "s"}`}{data.posts.some((post) => post.due) ? ", due ones first" : ""}</span></div>
    <p className="muted">Fill in what you see and skip the rest. A blank count is missing, not 0. A due post is at an age where a reading can be compared with your earlier posts.</p>
    <form ref={form} className="form" onSubmit={submit}>
      <div className="time-field"><LocalTime name="observedAt" label="Read at" required now /></div>
      <ul className="quick-list">{data.posts.map((post) => {
        const problem = problems.get(post.postId);
        const name = post.name ?? (post.externalPostId ? `Post ${post.externalPostId}` : `Post ${post.postId.slice(0, 8)}`);
        return <li key={post.postId} className="quick-post"><fieldset className="entry-group" aria-describedby={problem ? `why-${post.postId}` : undefined}><legend className="sr-only">{name}</legend>
          <div className="row between"><a className="quick-name" href={`${base}/posts/${post.postId}`}>{name}</a><span className="muted small">{post.publishedAt ? `Published ${formatUtc(post.publishedAt)}` : "Publish time missing"}</span></div>
          <div className="row"><AgeNote ages={post.comparable} /></div>
          <div className="quick-fields">{data.counters.map((counter) => <CountInput key={counter} name={`${post.postId}:${counter}`} label={metricLabel(data.platform, counter)} hint={post.latest?.counts[counter] ? `Last: ${shown(post.latest.counts[counter])}` : undefined} invalid={problem?.metric === counter} />)}</div>
          {post.latest && <p className="hint">Last reading {formatUtc(post.latest.observedAt)}</p>}
          {problem && <p className="form-bad" id={`why-${post.postId}`}>{refusalText(problem, data.platform) ?? errorMessage(problem.code)}{problem.reason === "READING_EXISTS" && problem.reading && <> <a href={`${base}/posts/${post.postId}?correct=${problem.reading.snapshotId}`}>Correct that reading</a></>}</p>}
        </fieldset></li>;
      })}</ul>
      <div className="quick-save"><div role="status" aria-live="polite">{message && <p className={message.tone === "bad" ? "form-bad" : "form-good"}>{message.text}</p>}</div>
        <div><button type="submit" className="btn btn-primary" aria-disabled={pending}>{pending ? "Saving…" : "Save readings"}</button></div></div>
      <ObservationKey />
    </form>
  </section>;
}
