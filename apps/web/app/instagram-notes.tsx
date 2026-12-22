import { INSTAGRAM_METRIC_HELP, INSTAGRAM_UNSUPPORTED } from "../lib/instagram";

export function InstagramNotes() {
  return <details className="more"><summary>What Instagram counts mean, and what is not supported</summary>
    <dl className="facts">{INSTAGRAM_METRIC_HELP.map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.help}</dd></div>)}</dl>
    <p>Not supported yet:</p><ul>{INSTAGRAM_UNSUPPORTED.map((item) => <li key={item}>{item}</li>)}</ul></details>;
}
