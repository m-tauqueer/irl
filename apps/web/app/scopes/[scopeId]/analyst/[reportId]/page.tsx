import type { ReactNode } from "react";
import { load } from "../../../../../lib/api";
import { formatCount } from "../../../../../lib/format";
import { SOURCE_LABEL } from "../../../../../lib/analytics";
import { WRITER_LABEL, factText, limitationText, subjectRange, subjectTitle, type Claim, type Fact, type ReportView } from "../../../../../lib/reports";
import { ActionForm } from "../../../../action-form";
import { PrintButton } from "../../../../print-button";
import { Card, Empty, Notice, PageHead, Time } from "../../../../ui";
import { Unavailable } from "../../../../unavailable";

export const metadata = { title: "Report" };
const FRESHNESS = {
  CURRENT: { tone: "neutral" as const, title: "No newer data is stored", text: "The text describes the newest stored counts. They may still be old." },
  NEWER_DATA: { tone: "warn" as const, title: "The account's data has changed since", text: "New counts, a correction or a new connection were stored after this text. They may concern another post of the account." },
  SOURCES_CHANGED: { tone: "warn" as const, title: "The account's data has changed", text: "The text describes earlier hand-entered counts. A new report cannot be made from the data stored now." },
};

/** A model's sentence with the measured facts it rests on. The numbers come from the facts. */
function Statement({ claim, facts, platform, children }: { claim: Claim; facts: Map<string, Fact>; platform: string | null | undefined; children?: ReactNode }) {
  return <li className="claim"><p>{claim.text}</p>{children}
    <ul className="evidence" aria-label="Evidence">{claim.evidenceIds.map((id) => { const fact = facts.get(id); if (!fact) return null; const { label, value } = factText(fact, platform); return <li key={id}><a href={`#${id}`}>{label}: <strong className="num">{value}</strong></a></li>; })}</ul></li>;
}

export default async function ReportPage({ params }: { params: Promise<{ scopeId: string; reportId: string }> }) {
  const { scopeId, reportId } = await params;
  const base = `/scopes/${encodeURIComponent(scopeId)}`;
  const loaded = await load<ReportView>(`${base}/reports/${encodeURIComponent(reportId)}`);
  if (!loaded.ok) return <Unavailable code={loaded.code} title="Report" />;
  const view = loaded.data;
  const back = <p><a href={`${base}/analyst`}>All reports</a></p>;
  const remove = view.mayDelete && <Card title="Delete this report"><p className="muted">For example, when it is wrong or no longer needed.</p>
    <ActionForm endpoint={`/api/v1${base}/reports/${encodeURIComponent(reportId)}/delete`} label="Delete report" variant="danger" redirectTo={`${base}/analyst?deleted=1`}
      confirm="The text and the evidence stored with it are removed for everyone who can read it. This cannot be undone. The counts of the post or account stay. What the report used still counts against the AI limit. Backups made earlier keep it until the operator deletes them." /></Card>;
  if (view.kind === "FACTS") return <div className="stack">{back}<PageHead title="Saved analysis" /><Empty title="This entry has no written report">It is a stored calculation from before AI reports. Its post page shows the same figures.</Empty>{remove}</div>;
  if (view.kind === "WITHDRAWN") return <div className="stack">{back}<PageHead title={subjectTitle(view.subject)} /><Empty title="This report is no longer shown">Its post or account was removed, so the text and figures are withheld.</Empty>{remove}</div>;
  const { subject, report } = view;
  const facts = new Map(view.facts.map((fact) => [fact.evidenceId, fact]));
  const fresh = FRESHNESS[view.freshness];
  const source = subject.type === "post" ? { href: `${base}/posts/${subject.postId}`, name: "Open the post" } : { href: `${base}/overview?range=custom&from=${subject.from}&to=${subject.to}&accountId=${subject.accountId}`, name: "Open the overview" };
  const again = subject.type === "post" ? `postId=${subject.postId}#post` : `range=custom&from=${subject.from}&to=${subject.to}&accountId=${subject.accountId}#period`;
  return <div className="stack">{back}
    <PageHead title={subjectTitle(subject)} actions={<div className="row"><PrintButton /><a className="btn" href={source.href}>{source.name}</a></div>}>{subjectRange(subject)}</PageHead>
    <dl className="facts card"><div><dt>Counts last observed</dt><dd><Time at={view.latestObservedAt} fallback="unknown" /></dd></div><div><dt>Text written</dt><dd><Time at={view.generatedAt} /></dd></div><div><dt>Written by</dt><dd>{WRITER_LABEL[view.provider] ?? view.provider} ({view.model})</dd></div></dl>
    <Notice tone={fresh.tone} title={fresh.title}>{fresh.text}{view.lastCollectionFailedAt && <> The last collection failed on <Time at={view.lastCollectionFailedAt} />.</>}{view.freshness === "NEWER_DATA" && <> <a href={`${base}/analyst?${again}`}>Request it again</a></>}</Notice>
    <Card title="What was measured"><ul className="claims"><Statement claim={report.summary} facts={facts} platform={view.platform} />{report.observations.map((claim, index) => <Statement key={index} claim={claim} facts={facts} platform={view.platform} />)}</ul></Card>
    {report.hypotheses.length > 0 && <Card title="Possible explanations"><p className="muted">Guesses written by the model. The data does not confirm them.</p><ul className="claims">{report.hypotheses.map((claim, index) => <Statement key={index} claim={claim} facts={facts} platform={view.platform}><p className="muted">Not known: {claim.limitation}</p></Statement>)}</ul></Card>}
    {report.suggestions.length > 0 && <Card title="Things to try"><p className="muted">Experiments, not promises. Nothing is posted for you.</p><ul className="claims">{report.suggestions.map((claim, index) => <Statement key={index} claim={claim} facts={facts} platform={view.platform} />)}</ul></Card>}
    <Card title="What this data cannot show"><ul>{view.limitations.map((code) => <li key={code}>{limitationText(code)}</li>)}</ul>{report.limitations.length > 0 && <><h3>Added by the model</h3><ul>{report.limitations.map((text, index) => <li key={index}>{text}</li>)}</ul></>}</Card>
    <Card title="Evidence"><p className="muted">Calculated from stored counts, without a model. These are all the facts the model received.</p>
      <div className="table-wrap" tabIndex={0} role="region" aria-label="Evidence"><table className="table"><thead><tr><th scope="col">Fact</th><th scope="col" className="right">Value</th><th scope="col">Observed</th><th scope="col" className="right">Stored readings used</th></tr></thead>
        <tbody>{view.facts.map((fact) => { const { label, value, note } = factText(fact, view.platform); return <tr key={fact.evidenceId} id={fact.evidenceId} tabIndex={-1}><th scope="row">{label}</th><td className="right">{value}{note && <span className="reason">{note}</span>}</td><td><Time at={fact.observedAt} fallback="not one time" /></td><td className="right">{formatCount(fact.snapshotIds.length)}</td></tr>; })}</tbody></table></div>
      <details className="more print-open"><summary>How this report was made</summary><dl className="facts">
        <div><dt>Data included up to</dt><dd><Time at={view.asOf} /></dd></div><div><dt>Data known up to</dt><dd><Time at={view.knowledgeCutoffAt} /></dd></div>
        <div><dt>Sources</dt><dd>{view.sources.map((item) => SOURCE_LABEL[item.sourceKind] ?? item.sourceKind).join(", ")}</dd></div>
        <div><dt>Calculation</dt><dd>{view.analysis.algorithmVersion}, {view.analysis.cohortVersion}</dd></div><div><dt>Input policy</dt><dd>{view.policyVersion}</dd></div><div><dt>Instructions</dt><dd>{view.template}</dd></div>
        <div><dt>Tokens</dt><dd className="num">{view.usage.inputTokens == null || view.usage.outputTokens == null ? "Not reported" : `${formatCount(view.usage.inputTokens)} in, ${formatCount(view.usage.outputTokens)} out`}</dd></div></dl></details></Card>
    {remove}
  </div>;
}
