import { notFound } from "next/navigation";
import { Icon, type IconName } from "../icons";
import { Badge, Card, Empty, Notice, PageHead, Skeleton, Stat } from "../ui";

export const metadata = { title: "Primitives" };
export const dynamic = "force-dynamic";
const ICONS: IconName[] = ["overview", "posts", "audience", "analyst", "accounts", "settings", "menu", "chevron", "check", "warn", "bad", "info", "clock", "sun", "moon", "user"];
const TOKENS = ["paper", "card", "chip", "ink", "muted", "line", "control-line", "accent", "on-accent", "accent-text", "good", "good-bg", "warn", "warn-bg", "bad", "bad-bg", "data", "data-soft"];

/** Every primitive in one place, with sample text only. Off unless the operator sets IRL_UI_GALLERY=true. */
export default function GalleryPage() {
  if (process.env.IRL_UI_GALLERY !== "true") notFound();
  return <div className="stack">
    <PageHead title="Primitives">Sample text, not account data.</PageHead>
    <Card title="Colour tokens"><ul className="swatches">{TOKENS.map((name) => <li key={name}><span style={{ background: `var(--${name})` }} />{name}</li>)}</ul></Card>
    <Card title="Buttons"><div className="row"><button type="button" className="btn btn-primary">Primary</button><button type="button" className="btn">Default</button><button type="button" className="btn btn-danger">Danger</button><button type="button" className="btn btn-quiet">Quiet</button><button type="button" className="btn" disabled>Disabled</button><a className="btn" href="#fields">Link</a></div></Card>
    <Card title="Fields" id="fields"><div className="fields">
      <label className="field">Text<input className="input" defaultValue="Sample" /></label>
      <label className="field">Choice<select className="input"><option>First</option><option>Second</option></select></label>
      <label className="field">Not accepted<input className="input" aria-invalid="true" aria-describedby="gallery-bad" defaultValue="12:75" /><span className="hint" id="gallery-bad">Use a time that exists.</span></label>
      <label className="field">Disabled<input className="input" disabled value="Not editable" readOnly /></label></div>
      <label className="check"><input type="checkbox" defaultChecked /> A checked choice</label></Card>
    <Card title="Badges and notices"><div className="row"><Badge>Neutral</Badge><Badge tone="good">Collected</Badge><Badge tone="warn">Overdue</Badge><Badge tone="bad">Reconnect</Badge></div>
      <Notice title="Neutral">Context for the reader.</Notice><Notice tone="good" title="Good">It worked.</Notice><Notice tone="warn" title="Warning">Something needs a look.</Notice><Notice tone="bad" title="Problem">Something stopped.</Notice></Card>
    <Card title="Numbers"><div className="stats"><Stat label="Present" value="12,480" note="One observation" /><Stat label="Missing" value={null} missing="Not returned" note="A reason, never 0" /><Stat label="Measured zero" value="0" note="An observed 0" /></div>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Sample table"><table className="table"><thead><tr><th scope="col">Metric</th><th scope="col" className="right">Value</th></tr></thead><tbody><tr><td>Sample</td><td className="right">1,234</td></tr><tr><td>Sample</td><td className="right">56</td></tr></tbody></table></div></Card>
    <Empty title="Empty state">What is missing, and what to do next.</Empty>
    <Card title="Loading"><Skeleton /></Card>
    <Card title="Icons"><div className="row">{ICONS.map((name) => <span key={name} className="badge"><Icon name={name} />{name}</span>)}</div></Card>
  </div>;
}
