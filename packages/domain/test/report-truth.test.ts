import assert from "node:assert/strict";
import test from "node:test";
import { modelInput, reportPrompt, validateReport, type EvidenceBundle, type FactDraft, type FactKind } from "../src/index.js";
import { AT, GOOD, SNAP, bundle } from "./report-fixture.js";

/** Facts by a short name, so a case reads as "this sentence, resting on these facts". */
const fact = (kind: FactKind, metric: string, status: string, values: FactDraft["values"] = {}, direction: FactDraft["direction"] = null): FactDraft => ({ kind, metric, status, values, direction, observedAt: AT, snapshotIds: status === "AVAILABLE" || status === "COUNTER_DECREASE" ? [SNAP(2)] : [] });
type Named = Record<string, FactDraft>;
const count = (metric: string, value: string) => fact("COUNT", metric, "AVAILABLE", { count: value });
const speed = (metric: string, perHour: number) => fact("SPEED", metric, "AVAILABLE", { perHour }, perHour > 0 ? "UP" : perHour < 0 ? "DOWN" : "FLAT");
const compared = (metric: string, direction: "UP" | "DOWN" | "FLAT") => fact("COUNT_COMPARISON", metric, "AVAILABLE", { multiple: 1 }, direction);
const tooFew = (metric: string) => fact("COUNT_COMPARISON", metric, "BASELINE_INSUFFICIENT", { comparedPosts: 3, requiredPosts: 10 });
const rate = (status: string, values: FactDraft["values"] = {}) => fact("ENGAGEMENT_RATE", "core_engagements_per_impression", status, values);
const noEnds = (metric: string) => fact("MISSING", `period_change.${metric}`, "NO_POST_HAS_A_COMPARABLE_START_AND_END");

const SETS: Record<string, Named> = {
  /** Likes 9, replies 0 and not moving, reposts 4; no impressions, so no rate. Too few posts to compare. */
  mixed: { likes: count("likes", "9"), likesUp: speed("likes", 2), replies: count("replies", "0"), repliesFlat: speed("replies", 0), reposts: count("reposts", "4"), impressions: fact("MISSING", "impressions", "NOT_RETURNED"), engagements: count("core_engagements", "13"), rate: rate("DENOMINATOR_NOT_RETURNED"), likesBase: tooFew("likes"), repliesBase: tooFew("replies") },
  /** Everything was counted and is zero. */
  zero: { impressions: count("impressions", "0"), likes: count("likes", "0"), replies: count("replies", "0"), reposts: count("reposts", "0"), engagements: count("core_engagements", "0"), likesFlat: speed("likes", 0), rate: rate("ZERO_DENOMINATOR") },
  /** A full, mature post. */
  full: { likes: count("likes", "90"), impressions: count("impressions", "900"), replies: count("replies", "0"), likesOver: compared("likes", "UP"), repliesUnder: compared("replies", "DOWN"), impressionsMatch: compared("impressions", "FLAT"), likesUp: speed("likes", 4), repostsDown: speed("reposts", -1), likesSlowing: fact("SPEED_CHANGE", "likes", "AVAILABLE", { perHourSquared: -1 }, "DOWN"), rate: rate("AVAILABLE", { engagements: "90", impressions: "900", percent: 10 }) },
  /** Replies never came back, so neither did the figures built on them. */
  part: { likes: count("likes", "33"), replies: fact("MISSING", "replies", "NOT_RETURNED"), reposts: count("reposts", "2"), impressions: count("impressions", "400"), engagements: fact("MISSING", "core_engagements", "COMPONENT_REPLIES_NOT_RETURNED"), rate: rate("COMPONENT_REPLIES_NOT_RETURNED") },
  period: { likesTotal: fact("PERIOD_TOTAL", "likes", "AVAILABLE", { total: "72", posts: 4, postsLeftOut: 1 }), repliesTotal: fact("PERIOD_TOTAL", "replies", "AVAILABLE", { total: "0", posts: 3, postsLeftOut: 2 }), likesEnds: noEnds("likes"), repliesEnds: noEnds("replies"), repostsChange: fact("PERIOD_CHANGE", "reposts", "AVAILABLE", { netChange: "5" }, "UP"), followers: fact("MISSING", "period_change.followers", "NO_OBSERVATION") },
};
type Section = "summary" | "suggestion" | "limitation";
function verdict(set: string, section: Section, text: string, cites: string[], platform = "x"): string {
  const named = SETS[set]!, ids = Object.keys(named);
  const evidenceIds = cites.map((name) => { const at = ids.indexOf(name); assert.ok(at >= 0, `${set}.${name}`); return `E${at + 1}`; });
  const neutral = { text: "The post was tracked.", evidenceIds: ["E1"] };
  const report = { summary: section === "summary" ? { text, evidenceIds } : neutral, observations: [neutral], hypotheses: [], suggestions: section === "suggestion" ? [{ text, evidenceIds }] : [], limitations: section === "limitation" ? [text] : [] };
  const result = validateReport(report, bundle({ facts: Object.values(named), platform }));
  return result.ok ? "OK" : result.reason;
}
type Case = [set: string, section: Section, text: string, cites?: string[]];
const accepted = (cases: Case[]) => assert.deepEqual(cases.filter(([set, section, text, cites]) => verdict(set, section, text, cites ?? []) !== "OK").map((item) => item[2]), [], "refused though true");
const refused = (cases: Case[]) => assert.deepEqual(cases.filter(([set, section, text, cites]) => verdict(set, section, text, cites ?? []) === "OK").map((item) => item[2]), [], "accepted though false");

test("zero is said only of counts that were read as zero", () => {
  accepted([
    ["zero", "summary", "The recorded counts for impressions, likes, replies, reposts, and core engagements were all zero.", ["impressions", "likes", "replies", "reposts", "engagements"]],
    ["zero", "summary", "All recorded counts were zero.", ["impressions", "likes"]],
    ["zero", "summary", "The recorded pace of likes was zero.", ["likesFlat"]],
    ["mixed", "summary", "Likes were not zero.", ["likes"]], ["mixed", "summary", "Replies were zero at the latest check, while likes were not zero.", ["replies", "likes"]],
    ["mixed", "limitation", "Impressions are missing, not zero."], ["mixed", "limitation", "A missing value is not the same as zero."],
    ["mixed", "summary", "The reply count was zero.", ["replies"]],
  ]);
  refused([
    ["mixed", "summary", "Likes were zero.", ["likes"]], ["mixed", "summary", "Replies were not zero.", ["replies"]], ["mixed", "summary", "Likes and replies were zero.", ["likes", "replies"]],
    ["mixed", "summary", "Impressions were zero.", ["impressions"]], ["mixed", "summary", "Impressions were not zero.", ["impressions"]],
    ["mixed", "summary", "All recorded counts were zero.", ["replies"]], ["mixed", "summary", "Likes and replies were not zero.", ["likes", "replies"]],
    ["mixed", "summary", "Reposts were not zero.", ["likes"]], ["mixed", "summary", "Likes were zero.", ["replies"]],
    ["mixed", "summary", "Replies were zero, while likes were zero.", ["replies", "likes"]], ["mixed", "summary", "Replies were zero and likes were too.", ["replies", "likes"]],
    ["mixed", "summary", "Replies were never zero.", ["replies"]], ["mixed", "summary", "It is not true that replies were zero.", ["replies"]], ["mixed", "summary", "Replies were zero for every post.", ["replies"]], ["mixed", "suggestion", "Publish at a different time and check whether likes rise above zero at the same age.", ["likes"]],
    ["mixed", "summary", "Replies were zero because the topic was dull.", ["replies"]], ["mixed", "summary", "The pace of likes was zero.", ["likesUp"]], ["mixed", "summary", "Likes were zero.", ["likes", "repliesFlat"]],
    ["mixed", "summary", "Replies were still zero.", ["replies"]], ["mixed", "summary", "The engagement rate was zero.", ["rate"]], ["mixed", "summary", "The engagement rate was not zero.", ["rate"]],
    ["mixed", "limitation", "Likes were zero."], ["mixed", "limitation", "Likes are missing, not zero."], ["mixed", "limitation", "Impressions were zero."], ["mixed", "limitation", "Replies were not zero."],
    ["zero", "summary", "The engagement rate was zero.", ["rate", "engagements"]], ["zero", "summary", "Likes were zero.", ["likesFlat"]],
    ["period", "summary", "Replies were zero.", ["repliesTotal"]], ["mixed", "summary", "Replies were zero, while likes were too.", ["replies", "likes"]], ["mixed", "limitation", "The like count is missing, not zero."],
  ]);
});

test("a reason for a missing value must be the recorded reason", () => {
  accepted([
    ["mixed", "summary", "The engagement rate is unavailable because the impressions count is absent.", ["rate"]],
    ["mixed", "summary", "The engagement rate is unavailable because impressions were not recorded.", ["rate", "impressions"]],
    ["mixed", "summary", "The engagement rate cannot be calculated due to missing impressions.", ["rate"]],
    ["mixed", "summary", "Because impressions were not recorded, the engagement rate is unavailable.", ["rate"]],
    ["mixed", "summary", "A comparison for replies is unavailable because there are too few comparable earlier posts.", ["repliesBase"]],
    ["part", "summary", "Core engagements and the engagement rate per impression are unavailable because replies were not returned.", ["engagements", "rate"]],
    ["zero", "summary", "The engagement rate is unavailable because impressions were zero.", ["rate"]],
    ["period", "summary", "Changes in likes and replies were not recorded because posts lacked comparable start and end counts.", ["likesEnds", "repliesEnds"]],
    ["period", "summary", "A follower change is unavailable because no follower count was recorded within the period.", ["followers"]],
    ["mixed", "limitation", "There is no engagement rate because impressions were not recorded."],
    ["mixed", "limitation", "The data cannot show whether likes grew because of the topic."], ["mixed", "limitation", "The data cannot show that likes grew because of the topic."],
    ["mixed", "limitation", "Because the counts are self-reported, they cannot be verified here."], ["mixed", "limitation", "A cause cannot be identified because only counts were recorded."], ["mixed", "limitation", "What caused the change is unknown."],
    ["mixed", "summary", "Since impressions were not recorded, the engagement rate is unavailable.", ["rate"]], ["mixed", "summary", "Likes grew since the previous reading.", ["likesUp"]],
  ]);
  refused([
    // Wrong measure, wrong kind of reason, a reason that is not true.
    ["period", "summary", "A follower change is unavailable because there was no observation.", ["followers"]], ["mixed", "summary", "A comparison for replies is unavailable because there are too few earlier posts.", ["repliesBase"]],
    ["mixed", "summary", "The engagement rate is unavailable because the likes count is absent.", ["rate"]], ["mixed", "summary", "The engagement rate is unavailable because there are too few earlier posts.", ["rate", "likesBase"]],
    ["mixed", "summary", "The engagement rate is unavailable because impressions were zero.", ["rate"]], ["zero", "summary", "The engagement rate is unavailable because impressions were not recorded.", ["rate"]],
    ["part", "summary", "The engagement rate is unavailable because impressions were not returned.", ["rate"]], ["part", "summary", "The engagement rate is unavailable because replies and reposts were not returned.", ["rate"]],
    ["mixed", "summary", "A comparison for replies is unavailable because impressions were not returned.", ["repliesBase"]], ["mixed", "summary", "A comparison for replies is unavailable because replies were not recorded.", ["repliesBase"]],
    ["period", "summary", "Changes in likes were not recorded because there are too few earlier posts.", ["likesEnds"]], ["period", "summary", "Changes in reposts were not recorded because posts lacked comparable start and end counts.", ["repostsChange", "likesEnds"]],
    // The thing explained is not missing at all.
    ["full", "summary", "The engagement rate is unavailable because impressions were not recorded.", ["rate"]], ["mixed", "summary", "Replies are missing because there are too few earlier posts.", ["repliesBase"]],
    ["mixed", "summary", "Likes and the engagement rate are unavailable because impressions were not recorded.", ["likes", "rate"]],
    // A real cause, or one carried along with a true reason.
    ["mixed", "summary", "The engagement rate is unavailable because people ignored the post.", ["rate"]], ["mixed", "summary", "The engagement rate is unavailable because impressions were not recorded and the topic was dull.", ["rate"]],
    ["mixed", "summary", "Likes grew because impressions were not recorded.", ["likesUp", "impressions"]], ["mixed", "summary", "Likes grew and the engagement rate is unavailable because impressions were not recorded.", ["likesUp", "rate"]],
    ["mixed", "summary", "The post was missing from feeds because impressions were not recorded.", ["rate"]],
    // Denials turned around.
    ["mixed", "summary", "The engagement rate is not unavailable because impressions were not recorded.", ["rate"]], ["mixed", "summary", "The engagement rate is unavailable because impressions were not missing.", ["rate"]], ["mixed", "summary", "The engagement rate is available because impressions were not recorded.", ["rate"]],
    // Limitations carry claims too.
    ["mixed", "limitation", "There is no engagement rate because the topic was dull."], ["mixed", "limitation", "There is no engagement rate because likes were not recorded."], ["mixed", "limitation", "The engagement rate is missing due to the posting time."],
    ["mixed", "limitation", "The counts cannot be verified because the post was dull."], ["mixed", "limitation", "The cause is known because counts were entered by hand."], ["mixed", "limitation", "The topic caused the late start, which was not measured."], ["mixed", "limitation", "The data does show what caused the results."],
    ["mixed", "summary", "Likes grew since the topic was timely.", ["likesUp"]], ["mixed", "summary", "The engagement rate is unavailable since the topic was dull.", ["rate"]],
  ]);
});

test("a purpose may describe better data, never better results", () => {
  accepted([
    ["mixed", "suggestion", "Record the same measures for comparable posts so future comparisons have a more complete baseline.", ["likesBase"]],
    ["mixed", "suggestion", "Record impressions next time so that the engagement rate can be calculated.", ["rate"]],
    ["period", "suggestion", "Record a start and end count for each post so changes in likes have comparable readings.", ["likesEnds"]],
    ["mixed", "suggestion", "Change only the opening line so the only difference is that line, then compare likes at the same age.", ["likes"]], ["mixed", "suggestion", "Likes grew in the latest interval, so test the same format again.", ["likesUp"]],
  ]);
  refused([
    ["mixed", "suggestion", "Post daily so future posts have more likes than the baseline.", ["likesBase"]], ["mixed", "suggestion", "Repeat this format so future posts are above the baseline.", ["likesBase"]],
    ["mixed", "suggestion", "Repeat this format so likes grow.", ["likesUp"]], ["mixed", "suggestion", "Record more posts so future comparisons have a baseline as strong as this post.", ["likesBase"]],
    ["mixed", "suggestion", "Record more posts, as likes were above the baseline.", ["likesBase"]], ["mixed", "suggestion", "Record more posts so comparisons have a baseline and replies were above usual.", ["repliesBase"]],
    ["mixed", "suggestion", "Record more posts so the baseline is available, which made likes grow.", ["likesBase"]], ["mixed", "suggestion", "Post earlier so more people see it.", ["likes"]],
    ["mixed", "suggestion", "Post in the morning to increase likes.", ["likesUp"]], ["mixed", "suggestion", "Ask a question for more replies.", ["replies"]], ["mixed", "suggestion", "Post twice as often.", ["likes"]],
    ["mixed", "summary", "Future comparisons have a more complete baseline.", ["likesBase"]],
  ]);
});

test("each half of a two-part sentence is held to its own facts", () => {
  accepted([
    ["full", "summary", "Likes grew while reposts fell.", ["likesUp", "repostsDown"]], ["full", "summary", "Likes were above the median and replies were below it.", ["likesOver", "repliesUnder"]],
    ["full", "summary", "Impressions matched the median.", ["impressionsMatch"]], ["full", "summary", "Likes were rising, while their pace was falling.", ["likesUp", "likesSlowing"]], ["mixed", "summary", "The pace of replies was flat.", ["repliesFlat"]],
    ["mixed", "summary", "Likes and replies were recorded, but impressions were not recorded.", ["likes", "replies", "impressions"]],
  ]);
  refused([
    ["full", "summary", "Reposts grew while likes fell.", ["likesUp", "repostsDown"]], ["full", "summary", "Likes were below the median and replies were above it.", ["likesOver", "repliesUnder"]], ["full", "summary", "Reposts grew and likes fell.", ["likesUp", "repostsDown"]],
    ["full", "summary", "Likes rose and fell.", ["likesUp", "repostsDown"]], ["full", "summary", "Likes matched the median.", ["likesOver"]], ["mixed", "summary", "The pace of likes was flat.", ["likesUp"]],
    ["mixed", "summary", "Likes were not recorded.", ["likes"]], ["mixed", "summary", "No likes were recorded.", ["likes"]], ["mixed", "summary", "The post had no recorded likes.", ["likes"]], ["mixed", "summary", "Impressions were recorded.", ["impressions"]],
    ["mixed", "limitation", "Likes were not recorded."], ["full", "summary", "Likes are falling.", ["likesSlowing"]], ["full", "summary", "The pace of likes was not falling.", ["likesUp", "likesSlowing"]], ["full", "summary", "Likes were not still rising.", ["likesUp", "likesSlowing"]], ["period", "summary", "A change in followers was recorded.", ["followers"]], ["mixed", "summary", "Only likes were recorded.", ["likes"]],
    ["full", "summary", "Likes grew, while reposts did too.", ["likesUp", "repostsDown"]], ["full", "summary", "Likes grew, and so did reposts.", ["likesUp", "repostsDown"]], ["mixed", "summary", "Likes were recorded, and impressions were too.", ["likes", "impressions"]],
  ]);
});

test("the reply count has its platform's name", () => {
  const says = (platform: string, text: string) => verdict("mixed", "summary", text, ["replies"], platform);
  for (const platform of ["instagram", "linkedin"]) {
    assert.equal(says(platform, "Comments were zero."), "OK", platform);
    assert.notEqual(says(platform, "Replies were zero."), "OK", platform);
    assert.equal(says(platform, "Comments were not zero."), "UNSUPPORTED_NUMBER", platform);
    assert.equal(verdict("mixed", "limitation", "Too few posts exist to compare replies.", [], platform), "CONTRADICTS_FACTS");
    assert.equal(verdict("part", "summary", "The engagement rate is unavailable because comments were not returned.", ["rate"], platform), "OK");
    const sent = JSON.stringify(modelInput(bundle({ facts: Object.values(SETS.part!), platform })));
    assert.match(sent, /"comments"/); assert.match(sent, /COMPONENT_COMMENTS_NOT_RETURNED/); assert.doesNotMatch(sent, /repl(?:y|ies)|instagram|linkedin/i);
  }
  assert.equal(says("x", "Replies were zero."), "OK");
  assert.equal(says("x", "Comments were recorded."), "CONTRADICTS_FACTS", "X has replies, not comments");
  // A bundle stored before platforms were recorded reads as it was written.
  const { platform: _, ...old } = bundle();
  assert.equal(validateReport(GOOD, old as EvidenceBundle).ok, true);
});

test("specific experiments pass, and the instructions prefer the weakest finding", () => {
  accepted([
    ["full", "suggestion", "Keep the topic and change only the opening line, then check whether likes are above the median of earlier posts at the same age.", ["likesOver"]],
    ["full", "suggestion", "End the next post with a question and compare its replies with this post's at the same age.", ["repliesUnder"]],
    ["mixed", "suggestion", "Record impressions together with likes on the next post, so the engagement rate can be calculated.", ["rate"]],
  ]);
  assert.match(reportPrompt(bundle()).system, /The first ones answer the weakest finding/);
});
