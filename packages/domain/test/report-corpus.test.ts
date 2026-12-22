import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SENTENCE_PATTERNS, gapReason, modelInput, reportPrompt, validateReport, type EvidenceBundle, type FactDraft } from "../src/index.js";
import { FALSE_SENTENCES, SETS, TRUE_SENTENCES, type CorpusSet } from "./report-corpus.js";
import { AT, SNAP, bundle } from "./report-fixture.js";

const built = (set: CorpusSet): EvidenceBundle => bundle({ platform: set.platform, facts: set.facts, limitations: set.limitations ?? ["NO_CAUSE", "SELF_REPORTED"], ...(set.subject ? { subject: set.subject } : {}) });
const neutral = { text: "The post was tracked.", evidenceIds: ["E1"] };
/** The verdict on one sentence in its section, with a neutral report around it. */
function passes(section: string, text: string, evidenceIds: string[], evidence: EvidenceBundle): boolean {
  const claim = { text, evidenceIds };
  return validateReport({
    summary: neutral, observations: [section === "m" ? claim : neutral], hypotheses: section === "h" ? [{ ...claim, limitation: "The reason is not known." }] : [],
    suggestions: section === "s" ? [claim] : [], limitations: section === "g" ? [text] : [],
  }, evidence).ok;
}
/** Every fact, each fact alone, and every pair: a false sentence must fail with all of them, a true one pass with one. */
function citations(evidence: EvidenceBundle): string[][] {
  const ids = evidence.facts.map((fact) => fact.evidenceId);
  return [ids.slice(0, 12), ...ids.map((id) => [id]), ...ids.flatMap((id, index) => ids.slice(index + 1).map((other) => [id, other]))];
}
function accepted(table: Record<string, string[]>): Map<string, boolean> {
  const verdicts = new Map<string, boolean>();
  for (const [name, lines] of Object.entries(table)) {
    const evidence = built(SETS[name]!), sets = citations(evidence);
    for (const line of lines) verdicts.set(`${name} ${line}`, (line[0] === "g" ? [sets[0]!] : sets).some((ids) => passes(line[0]!, line.slice(2), ids, evidence)));
  }
  return verdicts;
}

test("no false sentence passes, whatever it cites", () => {
  assert.deepEqual([...accepted(FALSE_SENTENCES)].filter(([, ok]) => ok).map(([line]) => line), []);
});
test("plain true sentences pass", () => {
  assert.deepEqual([...accepted(TRUE_SENTENCES)].filter(([, ok]) => !ok).map(([line]) => line), []);
});

test("every reason the evidence can carry has a sentence that passes, and the model is given its words", () => {
  const states = ["NOT_RETURNED", "PERMISSION_DENIED", "WINDOW_EXPIRED", "FETCH_ERROR", "UNSUPPORTED", "APPROXIMATE", "INVALID", "NO_OBSERVATION"];
  // The web client words every code the engine can send, so its list is the list to cover.
  const known = [...readFileSync(new URL("../../../../apps/web/lib/format.ts", import.meta.url), "utf8").split("const REASONS")[1]!.split("};")[0]!.matchAll(/^ {2}([A-Z_]+):/gm)].map((found) => found[1]!).filter((code) => code !== "COUNTER_DECREASE");
  assert.ok(known.length > 20);
  const parts = states.flatMap((state) => [`DENOMINATOR_${state}`, ...["LIKES", "REPLIES", "REPOSTS"].map((part) => `COMPONENT_${part}_${state}`)]);
  const fact = (kind: FactDraft["kind"], metric: string, status: string): FactDraft => ({ kind, metric, status, values: {}, direction: null, observedAt: AT, snapshotIds: [] });
  const count: FactDraft = { ...fact("COUNT", "likes", "AVAILABLE"), values: { count: "9" }, snapshotIds: [SNAP(1)] };
  const subject = { type: "account_period", accountId: "a", from: "2026-11-01", to: "2026-11-30" } as const;
  const refused: string[] = [];
  for (const platform of ["x", "instagram"]) for (const status of [...states, ...known, ...parts, "SOMETHING_NEW"]) {
    const cases: Array<[FactDraft, string, boolean]> = [
      [fact("ENGAGEMENT_RATE", "core_engagements_per_impression", status), "The engagement rate is unavailable", false], [fact("MISSING", "core_engagements", status), "Core engagements are unavailable", false], [fact("MISSING", "reposts", status), "Reposts are unavailable", false],
      [fact("COUNT_COMPARISON", "likes", status), "Likes cannot be compared", false], [fact("MISSING", "period_change.likes", status), "Changes in likes are unavailable", true], [fact("MISSING", "period_change.followers", status), "Changes in followers are unavailable", true], [fact("MISSING", "period_total.reposts", status), "Total reposts are unavailable", true],
    ];
    for (const [gap, start, period] of cases) {
      const evidence = bundle({ platform, facts: [period ? { ...count, kind: "PERIOD_TOTAL", values: { total: "9" } } : count, gap], ...(period ? { subject } : {}) });
      const given = (modelInput(evidence).facts as Array<{ reason?: string }>)[1]!.reason!;
      assert.equal(given, gapReason(status, platform));
      if (!passes("m", `${start} because ${given}.`, ["E2"], evidence)) refused.push(`${platform} ${status}: ${start} because ${given}.`);
      // The same gap explained by something else is refused.
      if (passes("m", `${start} because the topic was dull.`, ["E2"], evidence) || passes("m", `${start} because ${status === "INCOMPATIBLE_SOURCE" ? "the stored value is invalid" : "the source changed between readings"}.`, ["E2"], evidence)) refused.push(`wrong reason accepted: ${status}`);
    }
  }
  assert.deepEqual(refused, []);
});

test("every pattern in the prompt passes when the facts support it", () => {
  const { system } = reportPrompt(built(SETS.mixed!));
  // Which set and measures make each pattern true.
  const sets = Object.values(SETS).map(built), names = ["likes", "replies", "reposts", "impressions"];
  const forms = [...SENTENCE_PATTERNS.statements.map((form) => ["m", form]), ...SENTENCE_PATTERNS.limitations.map((form) => ["g", form]), ...SENTENCE_PATTERNS.hypotheses.map((form) => ["h", form]), ...SENTENCE_PATTERNS.suggestions.map((form) => ["s", form])] as Array<[string, string]>;
  const unused = forms.filter(([section, form]) => {
    assert.ok(system.includes(form), form);
    return !sets.some((evidence) => names.some((first) => names.some((second) => evidence.facts.some((gap) => {
      const word = (name: string) => evidence.platform === "instagram" ? name.replace("replies", "comments") : name;
      const text = form.replace("IMPRESSIONS", "impressions").replace("LIKES", word(first)).replace("REPLIES", word(second)).replace("REASON", gapReason(gap.status, evidence.platform)).replace(/^./, (letter) => letter.toUpperCase());
      return citations(evidence).slice(0, 1).some((ids) => passes(section, text, ids, evidence));
    }))));
  });
  assert.deepEqual(unused, []);
});

test("hostile text of full length is judged quickly", () => {
  const evidence = built(SETS.mixed!), ids = evidence.facts.map((fact) => fact.evidenceId).slice(0, 12);
  const units = ["likes ", "likes were ", "and likes were ", "likes grew and ", "likes, ", "so likes ", "because likes ", ", while ", ", with ", "the ", "recorded ", "core engagements per impression ", "total ", "over the period ", "in the latest reading ", "posts ", "the data cannot show whether ", "keep the topic and ", "record likes and then ", "a. ", "not zero ", "    "];
  // Warm up, so the first compilation of the forms is not measured.
  passes("m", "Likes grew.", ids, evidence);
  let slowest = 0;
  for (const unit of units) for (const start of ["", "Likes ", "Impressions were not recorded and ", "Check whether "]) for (const end of ["", "x", "zero", "recorded"]) for (const section of ["m", "h", "s", "g"]) {
    const text = (start + unit.repeat(400)).slice(0, 400 - end.length) + end, began = performance.now();
    passes(section, text, ids, evidence);
    slowest = Math.max(slowest, performance.now() - began);
  }
  assert.ok(slowest < 1000, `${slowest} ms`);
});
