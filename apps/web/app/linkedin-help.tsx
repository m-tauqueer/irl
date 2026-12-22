import { LINKEDIN_METRIC_HELP } from "../lib/linkedin";

export function LinkedInMetricHelp() {
  return <details className="more"><summary>About LinkedIn numbers</summary>{LINKEDIN_METRIC_HELP.map((line) => <p key={line} className="muted small">{line}</p>)}</details>;
}
