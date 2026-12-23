import { ActionForm } from "./action-form";
import { CountFields, CountInput } from "./count-fields";
import { LocalTime } from "./local-time";
import { ObservationKey } from "./observation-key";
import "./entry.css";

/** A post by link or text, with its first counts when there are any. Everything is stored together or not at all. */
export function AddPostForm({ endpoint, platform }: { endpoint: string; platform: string }) {
  return <ActionForm endpoint={`${endpoint}/posts`} label="Add post" platform={platform}>
    <label className="field">Link or text<textarea className="input entry-text" name="post" rows={2} required maxLength={4000} autoComplete="off" /><span className="hint">Paste the address of the post, or what it says. Nothing is downloaded.</span></label>
    <div className="fields"><LocalTime name="publishedAt" label="Published at" hint="Leave blank if unknown. An older post is fine: its history starts with your first reading." />
      <label className="field">Your name for it (optional)<input className="input" name="dedupKey" maxLength={120} autoComplete="off" /><span className="hint">Otherwise the link or the first words</span></label></div>
    <fieldset className="entry-group"><legend>First counts (optional)</legend><p className="hint">Leave a count blank if you did not see it. Blank means missing, not 0.</p>
      <div className="quick-fields"><CountFields platform={platform} /></div><div className="time-field"><LocalTime name="observedAt" label="Read at" now /></div></fieldset>
    <ObservationKey />
  </ActionForm>;
}

export function AddReadingForm({ endpoint, platform, correctHref }: { endpoint: string; platform: string; correctHref: string }) {
  return <ActionForm endpoint={`${endpoint}/observations`} label="Add reading" done="Reading stored." resetOnDone platform={platform} correctHref={correctHref}>
    <div className="quick-fields"><CountFields platform={platform} /></div>
    <div className="time-field"><LocalTime name="observedAt" label="Read at" required now /></div>
    <ObservationKey />
  </ActionForm>;
}

export function AddFollowersForm({ endpoint, correctHref, subject }: { endpoint: string; correctHref: string; subject?: string }) {
  return <ActionForm endpoint={`${endpoint}/followers`} label="Add follower count" subject={subject} done="Follower count stored." resetOnDone correctHref={correctHref}>
    <div className="fields"><CountInput name="followers" label="Followers" /><LocalTime name="observedAt" label="Read at" required now /></div>
    <ObservationKey />
  </ActionForm>;
}

/** Correcting keeps the first reading and shows the new counts from now on; withdrawing takes both out of every figure. */
export function RevisionForms({ endpoint, back, children, platform }: { endpoint: string; back: string; children: React.ReactNode; platform?: string }) {
  return <>
    <ActionForm endpoint={`${endpoint}/correct`} label="Save correction" redirectTo={back} platform={platform}><div className="quick-fields">{children}</div><ObservationKey /></ActionForm>
    <div className="row"><a className="btn" href={back}>Cancel</a></div>
    <div className="sub stack-tight"><p className="muted small">Wrong time, or entered by mistake? Withdraw it, then add it again if needed. The time itself cannot be corrected.</p>
      <ActionForm endpoint={`${endpoint}/withdraw`} label="Withdraw reading" variant="danger" redirectTo={back} confirm="It no longer counts anywhere. The record is kept, marked as withdrawn." /></div>
  </>;
}
