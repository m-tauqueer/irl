import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { metricsFor, summableMetrics } from "@ca/contracts";
import { SENTENCE_LIMITS, draftSentences, gapReason, isProven, offeredSentences, reportPrompt, validateReport, type Direction, type EvidenceBundle, type FactDraft, type OfferedSentence, type OfferedSentences } from "../src/index.js";
import { FALSE_SENTENCES, SETS, TRUE_SENTENCES, type CorpusSet } from "./report-corpus.js";
import { AT, SNAP, bundle, manual } from "./report-fixture.js";

const built = (set: CorpusSet): EvidenceBundle => bundle({ platform: set.platform, facts: set.facts, limitations: set.limitations ?? ["NO_CAUSE", "SELF_REPORTED"], ...(set.subject ? { subject: set.subject } : {}), ...(set.source ? { lineage: [1, 2, 3].map((n) => manual(n, { sourceKind: set.source! })) } : {}) });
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

const STATES = ["NOT_RETURNED", "PERMISSION_DENIED", "WINDOW_EXPIRED", "FETCH_ERROR", "UNSUPPORTED", "APPROXIMATE", "INVALID", "NO_OBSERVATION"];
// The web client words every code the engine can send, so its list is the list to cover.
const KNOWN = [...readFileSync(new URL("../../../../apps/web/lib/format.ts", import.meta.url), "utf8").split("const REASONS")[1]!.split("};")[0]!.matchAll(/^ {2}([A-Z_]+):/gm)].map((found) => found[1]!).filter((code) => code !== "COUNTER_DECREASE");
const PARTS = STATES.flatMap((state) => [`DENOMINATOR_${state}`, ...["LIKES", "REPLIES", "REPOSTS"].map((part) => `COMPONENT_${part}_${state}`)]);
const STATUSES = [...new Set([...STATES, ...KNOWN, ...PARTS, "SOMETHING_NEW"])];
const PERIOD = { type: "account_period", accountId: "a", from: "2026-11-01", to: "2026-11-30" } as const;
const DIRECTIONS: Direction[] = ["UP", "DOWN", "FLAT"], AMOUNT = { UP: 3, DOWN: -3, FLAT: 0 };
const fact = (kind: FactDraft["kind"], metric: string, status: string, values: FactDraft["values"] = {}, direction: Direction | null = null, observedAt = AT): FactDraft => ({ kind, metric, status, values, direction, observedAt, snapshotIds: status === "AVAILABLE" || status === "COUNTER_DECREASE" ? [SNAP(1)] : [] });

/** Sentences the drafting code wrote and the checker would refuse. It has to be none, for any bundle. */
function dropped(evidence: EvidenceBundle, offered: OfferedSentences): string[] {
  const draft = draftSentences(evidence), lost: string[] = [];
  for (const key of ["findings", "gaps", "hypotheses", "suggestions"] as const) {
    const kept = new Set((offered[key] as OfferedSentence[]).map(({ text }) => text));
    lost.push(...(draft[key] as OfferedSentence[]).slice(0, SENTENCE_LIMITS[key]).filter(({ text }) => !kept.has(text)).map(({ text }) => text));
  }
  return [...lost, ...draft.limitations.slice(0, SENTENCE_LIMITS.limitations).filter((text) => !offered.limitations.includes(text))];
}
/** A report made only of offered sentences, as a model that follows the instructions would write it. */
function follows(evidence: EvidenceBundle, offered: OfferedSentences): boolean {
  const { findings, gaps, hypotheses, suggestions, limitations } = offered, [first, ...rest] = [...findings, ...gaps];
  return validateReport({ summary: first, observations: (rest.length > 0 ? rest : [first!]).slice(0, 8), hypotheses, suggestions: suggestions.slice(0, 4), limitations }, evidence).ok;
}

test("every sentence offered for a bundle passes for it: all statuses, platforms and subjects", () => {
  const lost: string[] = [];
  for (const platform of ["x", "linkedin", "instagram"]) for (const status of STATUSES) for (const period of [false, true]) {
    const metrics = period ? [...summableMetrics(platform)] : [...metricsFor(platform)], level = (metric: string) => fact(period ? "PERIOD_TOTAL" : "COUNT", metric, "AVAILABLE", period ? { total: "9", postsLeftOut: 0 } : { count: "9" });
    const gaps = metrics.flatMap((metric) => period ? [fact("MISSING", `period_total.${metric}`, status), fact("MISSING", `period_change.${metric}`, status)] : [fact("MISSING", metric, status), fact("COUNT_COMPARISON", metric, status)]);
    if (period) gaps.push(fact("MISSING", "period_change.followers", status));
    gaps.push(fact(period ? "PERIOD_ENGAGEMENT_RATE" : "ENGAGEMENT_RATE", "core_engagements_per_impression", status));
    for (const gap of gaps) {
      const evidence = bundle({ platform, facts: [...metrics.filter((metric) => gap.kind !== "MISSING" || !gap.metric.endsWith(metric)).map(level), gap], ...(period ? { subject: PERIOD } : {}) });
      const offered = offeredSentences(evidence);
      lost.push(...dropped(evidence, offered).map((text) => `${platform} ${status}: ${text}`));
      if (!follows(evidence, offered)) lost.push(`${platform} ${status} ${gap.kind} ${gap.metric}: a report of offered sentences is refused`);
      const cites = evidence.facts.find((item) => item.status === status)!;
      const given = offered.gaps.find(({ evidenceIds }) => evidenceIds.includes(cites.evidenceId));
      if (!given?.text.includes(gapReason(cites, platform).slice(0, 12))) lost.push(`${platform} ${status} ${gap.kind} ${gap.metric}: no sentence gives the reason`);
      // The same gap with a cause instead of its reason is refused.
      if (given && isProven(given.text.replace(/because .*/, "because the topic was dull."), "measured", evidence.facts, evidence)) lost.push(`${status}: a cause was accepted`);
    }
  }
  assert.deepEqual(lost.slice(0, 20), []);
});

test("every sentence offered for mixed bundles passes, and its measures point the way it says", () => {
  // A small repeatable generator, so a failure can be run again.
  let seed = 7;
  const next = (limit: number) => { seed = (seed * 48271) % 2147483647; return seed % limit; };
  const wrong: string[] = [];
  for (let run = 0; run < 600; run += 1) {
    const platform = ["x", "linkedin", "instagram"][next(3)]!, period = next(3) === 0, facts: FactDraft[] = [], old = "2026-11-20T10:00:00.000Z";
    let stale = false;
    for (const metric of period ? summableMetrics(platform) : metricsFor(platform)) {
      const way = DIRECTIONS[next(3)]!, turn = DIRECTIONS[next(3)]!, side = DIRECTIONS[next(3)]!;
      if (period) {
        const left = next(2) * 2;
        facts.push(next(4) === 0 ? fact("MISSING", `period_total.${metric}`, "NO_POST_HAS_AN_EXACT_VALUE") : fact("PERIOD_TOTAL", metric, "AVAILABLE", { total: String(next(2) * 40), postsLeftOut: left }));
        facts.push(next(4) === 0 ? fact("MISSING", `period_change.${metric}`, "NO_POST_HAS_A_COMPARABLE_START_AND_END") : fact("PERIOD_CHANGE", metric, "AVAILABLE", { netChange: String(AMOUNT[way]), postsLeftOut: next(2) }, way));
        continue;
      }
      if (metric === "core_engagements" && platform !== "x") { facts.push(fact("MISSING", metric, "DEFINITION_UNAVAILABLE")); continue; }
      if (next(5) === 0) { facts.push(fact("MISSING", metric, STATES[next(STATES.length)]!)); continue; }
      const at = next(6) === 0 ? old : AT;
      stale ||= at === old;
      facts.push(fact("COUNT", metric, "AVAILABLE", { count: String(next(3) * 50) }, null, at));
      if (next(4) > 0) facts.push(fact("SPEED", metric, way === "DOWN" ? "COUNTER_DECREASE" : "AVAILABLE", { perHour: AMOUNT[way] }, way, at), ...(way === "DOWN" || next(3) === 0 ? [] : [fact("SPEED_CHANGE", metric, "AVAILABLE", { perHourSquared: AMOUNT[turn] }, turn, at)]));
      facts.push(next(3) === 0 ? fact("COUNT_COMPARISON", metric, ["BASELINE_INSUFFICIENT", "BASELINE_ZERO"][next(2)]!) : fact("COUNT_COMPARISON", metric, "AVAILABLE", { multiple: next(30) / 10 }, side, at));
      if (next(3) === 0) facts.push(fact("SPEED_COMPARISON", metric, "AVAILABLE", { multiple: 1 }, side, at));
    }
    if (period) facts.push(next(3) === 0 ? fact("MISSING", "period_change.followers", ["NO_OBSERVATION", "NO_EXACT_OBSERVATION", "FEWER_THAN_TWO_COMPATIBLE_INSTANTS"][next(3)]!) : fact("FOLLOWER_CHANGE", "followers", "AVAILABLE", { netChange: "4" }, DIRECTIONS[next(3)]!));
    const rate = period ? "NO_POST_HAS_EXACT_COMPONENTS_AND_POSITIVE_IMPRESSIONS" : [...PARTS, "ZERO_DENOMINATOR"][next(PARTS.length + 1)]!;
    facts.push(platform !== "x" && !period ? fact("ENGAGEMENT_RATE", "core_engagements_per_impression", "DEFINITION_UNAVAILABLE") : fact(period ? "PERIOD_ENGAGEMENT_RATE" : "ENGAGEMENT_RATE", "core_engagements_per_impression", rate));
    if (!facts.some((item) => item.status === "AVAILABLE")) continue;
    const evidence = bundle({ platform, facts, limitations: ["NO_CAUSE", "SELF_REPORTED", ...(stale ? ["LATEST_READING_NOT_EXACT"] : [])], ...(period ? { subject: PERIOD } : {}) });
    const offered = offeredSentences(evidence);
    wrong.push(...dropped(evidence, offered).map((text) => `${run} refused: ${text}`));
    if (!follows(evidence, offered)) wrong.push(`${run}: a report of offered sentences is refused`);
    // The instructions allow two sentences to be joined with "while".
    const plain = [...offered.findings, ...offered.gaps], one = plain[next(plain.length)]!, two = plain[next(plain.length)]!, ids = [...new Set([...one.evidenceIds, ...two.evidenceIds])];
    if (one !== two && !/, while /.test(one.text + two.text) && ids.length <= 12) {
      const text = `${one.text.slice(0, -1)}, while ${two.text.charAt(0).toLowerCase()}${two.text.slice(1)}`;
      if (!passes("m", text, ids, evidence)) wrong.push(`${run} joined: ${text}`);
    }
    // Read the direction straight from the cited facts, without the checker.
    for (const { text, evidenceIds } of offered.findings) {
      const cited = evidence.facts.filter((item) => evidenceIds.includes(item.evidenceId)), directions = (kind: string) => new Set(cited.filter((item) => item.kind === kind).map((item) => item.direction));
      const compared = directions("COUNT_COMPARISON");
      if (/ above the median/.test(text) !== (compared.has("UP") || directions("SPEED_COMPARISON").has("UP"))) wrong.push(`${run} direction: ${text}`);
      if (/^[^,]*(?:, [^,]*)* matched /.test(text) && [...compared].join() !== "FLAT") wrong.push(`${run} direction: ${text}`);
      if (/ grew /.test(text) && ![...directions("SPEED"), ...directions("PERIOD_CHANGE"), ...directions("FOLLOWER_CHANGE")].includes("UP")) wrong.push(`${run} direction: ${text}`);
      if (/interval/.test(text) && period) wrong.push(`${run} time: ${text}`);
      if (/interval/.test(text) && stale) wrong.push(`${run} stale: ${text}`);
    }
  }
  assert.deepEqual(wrong.slice(0, 20), []);
});

test("the request offers the sentences as data, within a fixed size", () => {
  let largest = 0;
  for (const set of Object.values(SETS)) {
    const evidence = built(set), { system, data } = reportPrompt(evidence);
    const { sentences } = JSON.parse(data) as { sentences: unknown };
    assert.deepEqual(sentences, offeredSentences(evidence));
    assert.equal(system.includes("median"), false, "no example the model could copy without a fact");
    largest = Math.max(largest, JSON.stringify(sentences).length);
  }
  assert.ok(largest < 8000, `${largest} characters`);
});

test("a measure name in capitals is published in small letters", () => {
  const evidence = built(SETS.ig2!), id = (kind: string, metric: string) => evidence.facts.find((item) => item.kind === kind && item.metric === metric)!.evidenceId;
  const claim = { text: "REACH is above the median of earlier posts, while VIEWS are below it. COMMENTS grew over the latest interval.", evidenceIds: [id("COUNT_COMPARISON", "reach"), id("COUNT_COMPARISON", "views"), id("SPEED", "replies")] };
  const result = validateReport({ summary: claim, observations: [claim], hypotheses: [], suggestions: [], limitations: [] }, evidence);
  assert.ok(result.ok);
  assert.equal(result.report.summary.text, "Reach is above the median of earlier posts, while views are below it. Comments grew over the latest interval.");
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
