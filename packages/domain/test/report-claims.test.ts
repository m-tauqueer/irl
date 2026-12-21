import assert from "node:assert/strict";
import test from "node:test";
import { validateReport, type FactDraft } from "../src/index.js";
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
  ["summary", "Impressions are missing, so there is no rate to show.", ["E6"]],
  ["hypothesis", "The posting time could have helped likes.", ["E4"]],
  ["suggestion", "Try a post with a strong opening line and check whether likes grow faster than usual.", ["E4"]],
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
