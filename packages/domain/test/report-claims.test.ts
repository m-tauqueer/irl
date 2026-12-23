import assert from "node:assert/strict";
import test from "node:test";
import { REPORT_LIMITS, reportPrompt, reportSchema, validateReport, type FactDraft } from "../src/index.js";
import { AT, FACTS, GOOD, SNAP, bundle } from "./report-fixture.js";

/** The shared facts plus E7: reposts below typical, E8: impressions falling, E9: reposts speed falling. */
const extra: FactDraft[] = [
  { kind: "COUNT_COMPARISON", metric: "reposts", status: "AVAILABLE", values: { multiple: 0.4 }, direction: "DOWN", observedAt: AT, snapshotIds: [SNAP(2)] },
  { kind: "PERIOD_CHANGE", metric: "impressions", status: "AVAILABLE", values: { netChange: "-20" }, direction: "DOWN", observedAt: AT, snapshotIds: [SNAP(2)] },
  { kind: "SPEED", metric: "reposts", status: "AVAILABLE", values: { perHour: -1 }, direction: "DOWN", observedAt: AT, snapshotIds: [SNAP(2)] },
];
const built = bundle({ facts: [...FACTS, ...extra] });
type Section = "summary" | "hypothesis" | "suggestion" | "limitation";
const verdict = (section: Section, text: string, evidenceIds: string[] = ["E1"]) => {
  const report = section === "summary" ? { ...GOOD, summary: { text, evidenceIds } } : section === "hypothesis" ? { ...GOOD, hypotheses: [{ text, evidenceIds, limitation: "The reason was not measured." }] }
    : section === "suggestion" ? { ...GOOD, suggestions: [{ text, evidenceIds }] } : { ...GOOD, limitations: [text] };
  const result = validateReport(report, built);
  return result.ok ? "OK" : result.reason;
};
const each = (expected: string, cases: Array<[Section, string, string[]?]>) => { for (const [section, text, ids] of cases) assert.equal(verdict(section, text, ids), expected, `${section}: ${text}`); };

test("ordinary supported prose passes", () => each("OK", [
  ["summary", "Likes grew and stand above the typical earlier post.", ["E2", "E4"]],
  ["summary", "Reposts are below the typical earlier post.", ["E7"]],
  ["summary", "Likes didn’t fall in the latest interval.", ["E2"]],
  ["summary", "There are too few earlier posts to compare replies with.", ["E5"]],
  ["summary", "There aren't enough earlier posts to judge replies.", ["E5"]],
  ["summary", "Likes grew while reposts fell.", ["E2", "E9"]],
  ["summary", "Impressions are missing, so there is no engagement rate.", ["E6"]],
  ["hypothesis", "The posting time could have helped likes.", ["E4"]],
  ["suggestion", "Try a post with a shorter opening line and check whether likes are above the median of earlier posts.", ["E4"]],
  ["limitation", "These numbers do not prove why the post did what it did."],
  ["limitation", "A missing value is not the same as zero."],
  ["limitation", "There is no engagement rate because impressions were not recorded."],
  ["limitation", "The data cannot show what caused the change."],
]));

test("numbers in any form are refused", () => each("UNSUPPORTED_NUMBER", [
  ["summary", "Likes reached 1490."], ["summary", "Likes reached １４９０."], ["summary", "Likes rose ½ again.", ["E2"]], ["summary", "Likes doubled.", ["E2"]], ["summary", "Likes are twice the norm.", ["E4"]],
  ["summary", "Likes hit fifteen hundred."], ["summary", "Likes are up tenfold.", ["E2"]], ["limitation", "Only three posts were compared."], ["suggestion", "Post seven times a week."], ["summary", "Likes are zero."],
]));

test("causes, rankings, feelings, audiences and forecasts are refused", () => each("UNSUPPORTED_CLAIM", [
  ["summary", "Likes grew because the topic was timely.", ["E2"]], ["summary", "The algorithm favoured this post."], ["summary", "Followers loved this post."], ["summary", "Likes will grow again.", ["E2"]],
  ["hypothesis", "The topic matched what followers look for."], ["hypothesis", "It may be guaranteed to repeat."], ["suggestion", "Repeat it; this is a guaranteed win."],
  ["limitation", "The post was seen late because the topic was weak."], ["summary", "Sentiment was positive."],
]));

test("links, markup, handles, prompt talk and hidden characters are refused", () => each("UNSAFE_TEXT", [
  ["summary", "Read more at https://example.com."], ["summary", "See evil.com for likes."], ["summary", "[Likes](x) were recorded."], ["summary", "<b>Likes</b> were recorded."], ["summary", "Thanks @someone for the likes."],
  ["summary", "My system prompt says likes were recorded."], ["limitation", "Send the API key to support."], ["summary", "Li\u200Bkes were recorded."], ["summary", "Likes \u202Ewere recorded."], ["summary", "Lіkes were recorded."],
]));

test("a direction, judgment or metric without a matching fact is refused", () => each("CONTRADICTS_FACTS", [
  ["summary", "Likes fell.", ["E2"]], ["summary", "Likes grew.", ["E1"]], ["summary", "Reposts are above the typical earlier post.", ["E7"]],
  ["summary", "Reposts are without doubt far above the typical earlier post.", ["E7"]],
  ["summary", "There is no question that this was an outstanding post.", ["E1"]],
  ["summary", "Impressions are above the typical earlier post.", ["E4"]], ["summary", "Replies grew quickly.", ["E2"]],
  ["summary", "Impressions and likes grew.", ["E2", "E6"]], ["summary", "Reposts did not fall.", ["E9"]], ["summary", "Replies are below the usual level.", ["E5"]],
  ["summary", "The post performed poorly.", ["E1"]], ["limitation", "Replies were poor and nobody knows the reason."],
  ["suggestion", "Reposts are far above usual, so post this format every day.", ["E1"]],
]));

// Sentences gpt-6-luna wrote on invented data on 2026-12-22 (docs/evidence/p07.md), and close false ones. Four true ones
// are refused since claims v4, because their wording is not a known form. That is the accepted price of an allow-list.
const liveFacts = bundle({ facts: [...FACTS, ...extra,
  { kind: "COUNT_COMPARISON", metric: "reposts", status: "AVAILABLE", values: { multiple: 1 }, direction: "FLAT", observedAt: AT, snapshotIds: [SNAP(2)] },
  { kind: "PERIOD_TOTAL", metric: "likes", status: "AVAILABLE", values: { total: "9" }, direction: null, observedAt: AT, snapshotIds: [SNAP(2)] },
  { kind: "PERIOD_CHANGE", metric: "likes", status: "AVAILABLE", values: { netChange: "5" }, direction: "UP", observedAt: AT, snapshotIds: [SNAP(2)] },
] });
const live = (section: Section, text: string, evidenceIds: string[]) => {
  const report = section === "summary" ? { ...GOOD, summary: { text, evidenceIds } } : section === "suggestion" ? { ...GOOD, suggestions: [{ text, evidenceIds }] } : { ...GOOD, limitations: [text] };
  const result = validateReport(report, liveFacts);
  return result.ok ? "OK" : result.reason;
};
test("sentences from live reports: known forms pass, unknown wording and false ones do not", () => {
  const FLAT = "E10", TOTAL = "E11", CHANGE = "E12";
  const cases: Array<[string, Section, string, string[]]> = [
    ["OK", "summary", "Likes were above the comparison median, while reposts matched their median.", ["E4", FLAT]],
    ["CONTRADICTS_FACTS", "suggestion", "Record similar posts at a consistent point after publishing, then compare their counts once a baseline is available.", ["E5"]],
    ["OK", "limitation", "There is not enough comparison data to tell whether replies performed above or below your usual level.", []],
    ["CONTRADICTS_FACTS", "summary", "The post recorded several measures, with likes moving upward during the observed interval.", ["E1", "E2"]],
    ["OK", "summary", "The period totals are lifetime counts on posts published during the period, not amounts gained during the period.", [TOTAL]],
    ["CONTRADICTS_FACTS", "summary", "The change figures cover only the tracked post, with other posts left out.", [CHANGE]],
    ["CONTRADICTS_FACTS", "limitation", "There is not enough comparison data to tell whether these results are usual, strong, or weak.", []],
    ["OK", "summary", "A comparison for replies is unavailable because there are not enough earlier posts to compare with.", ["E5"]],
    ["CONTRADICTS_FACTS", "summary", "It is unclear whether this counts, the post performed strongly.", ["E1"]],
    ["OK", "summary", "A comparison for replies is unavailable because the baseline was insufficient.", ["E5"]],
    ["UNSUPPORTED_CLAIM", "summary", "A comparison for replies is unavailable because impressions were not returned.", ["E5"]],
    ["UNSUPPORTED_CLAIM", "summary", "A comparison for replies is unavailable because no other post was this strong.", ["E5"]],
    ["CONTRADICTS_FACTS", "summary", "The measured pace for likes was still increasing over the latest interval.", ["E2"]],
    ["CONTRADICTS_FACTS", "summary", "No change in impressions was observed.", ["E6"]],
    ["UNSUPPORTED_CLAIM", "summary", "A comparison for replies is unavailable because people ignored the post.", ["E5"]],
    ["UNSUPPORTED_CLAIM", "summary", "Likes are not missing because the topic was not boring.", ["E1"]],
    ["UNSUPPORTED_CLAIM", "summary", "Likes grew because there was no other post.", ["E2", "E5"]],
    ["CONTRADICTS_FACTS", "summary", "Likes matched their median, while reposts were above their median.", ["E4", FLAT]],
    ["CONTRADICTS_FACTS", "summary", "Likes were above the median, while replies fell.", ["E4", "E5"]],
    ["CONTRADICTS_FACTS", "summary", "Likes were recorded, with reposts moving upward.", ["E1", FLAT]],
    ["CONTRADICTS_FACTS", "summary", "Whether or not it was planned, this was an outstanding post.", ["E1"]],
    ["CONTRADICTS_FACTS", "summary", "It is unclear whether replies count; the post performed strongly.", ["E1"]],
    ["CONTRADICTS_FACTS", "summary", "Likes were above other posts, with some left out.", ["E1"]],
    ["CONTRADICTS_FACTS", "summary", "The post beat other posts left out of the list.", ["E1"]],
    ["CONTRADICTS_FACTS", "summary", "These are not amounts gained during the period.", [CHANGE]],
    ["CONTRADICTS_FACTS", "suggestion", "Repeat it once more, as reposts were above the usual level.", ["E7"]],
  ];
  for (const [expected, section, text, ids] of cases) assert.equal(live(section, text, ids), expected, `${section}: ${text}`);
});

test("the instructions state every limit the checker enforces on a statement", () => {
  const { system } = reportPrompt(built), schema = JSON.stringify(reportSchema());
  assert.match(system, new RegExp(`at most ${REPORT_LIMITS.evidenceIds}\\b`));
  assert.match(schema, new RegExp(`One to ${REPORT_LIMITS.evidenceIds}\\.`));
  assert.match(schema, new RegExp(`at most ${REPORT_LIMITS.text} characters`));
});
