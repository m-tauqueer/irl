// Asks the real model for reports on invented facts and shows which ones the claim checker publishes. This costs money
// and must be allowed by the operator (decision 0019): it sends nothing without LIVE=yes and a key. Stops at COST_CAP dollars.
//   pnpm --filter @ca/domain build
//   node scripts/live-report-check.mjs                                                          # builds the evidence only
//   LIVE=yes AI_API_KEY=... OUT=answers.json node scripts/live-report-check.mjs                 # 11 calls, about 0.01 dollars
import { writeFileSync } from "node:fs";
const D = new URL("../packages/domain/dist", import.meta.url).href;
const { buildEvidenceBundle } = await import(`${D}/report-evidence.js`);
const { prepareReportRequest, decodeProviderResult, readReport } = await import(`${D}/reports.js`);
const { productionReportRuntime, dispatchReport } = await import(`${D}/report-runtime.js`);
const live = process.env.LIVE === "yes", MODEL = process.env.AI_MODEL ?? "gpt-6-luna";
if (live && !process.env.AI_API_KEY) throw new Error("LIVE=yes needs AI_API_KEY");
const runtime = live ? productionReportRuntime({ aiEnabled: true, aiLiveDispatch: true, aiProvider: "openai", aiModel: MODEL, aiApiKey: process.env.AI_API_KEY }) : null;
const SNAP = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const AT = "2026-12-01T10:00:00.000Z";
const f = (kind, metric, status, values = {}, direction = null) => ({ kind, metric, status, values, direction, observedAt: AT, snapshotIds: [SNAP(1), SNAP(2)] });
const A = "AVAILABLE", sign = (v) => v > 0 ? "UP" : v < 0 ? "DOWN" : "FLAT";
const count = (m, v) => f("COUNT", m, A, { count: String(v) });
const speed = (m, v) => f("SPEED", m, A, { perHour: v, intervalHours: 6 }, sign(v));
const turn = (m, v) => f("SPEED_CHANGE", m, A, { perHourSquared: v, spanHours: 12 }, sign(v));
const cmp = (m, cur, med) => f("COUNT_COMPARISON", m, A, { current: String(cur), median: String(med), multiple: +(cur / med).toFixed(3), percentile: cur > med ? 80 : 25, comparedPosts: 14 }, sign(cur - med));
const few = (m, cur, n) => f("COUNT_COMPARISON", m, "BASELINE_INSUFFICIENT", { current: String(cur), comparedPosts: n, requiredPosts: 10 });
const miss = (m, s = "NOT_RETURNED") => f("MISSING", m, s);
const rate = (e, i) => f("ENGAGEMENT_RATE", "core_engagements_per_impression", A, { engagements: String(e), impressions: String(i), percent: +(100 * e / i).toFixed(4) });
const norate = (s) => f("ENGAGEMENT_RATE", "core_engagements_per_impression", s);
const total = (m, v, out = 0) => f("PERIOD_TOTAL", m, A, { total: String(v), posts: 12, postsLeftOut: out });
const change = (m, v, out = 0) => f("PERIOD_CHANGE", m, A, { netChange: String(v), posts: 9, postsLeftOut: out }, sign(v));
const fol = (a, b) => f("FOLLOWER_CHANGE", "followers", A, { netChange: String(b - a), start: String(a), end: String(b), percent: +(100 * (b - a) / a).toFixed(2) }, sign(b - a));
const M = ["impressions", "likes", "replies", "reposts", "core_engagements"], NO_ENDS = "NO_POST_HAS_A_COMPARABLE_START_AND_END";
const full = (vals, meds, speeds, turns) => [...M.flatMap((m, i) => [count(m, vals[i]), speed(m, speeds[i]), turn(m, turns[i]), cmp(m, vals[i], meds[i])]), rate(vals[4], vals[0])];
const post = { type: "post", postId: "p" }, period = { type: "account_period", accountId: "a", from: "2026-11-02", to: "2026-12-01" };
const L = ["NO_CAUSE", "SELF_REPORTED"], PL = ["FOLLOWERS_NOT_ATTRIBUTED", "TOTALS_ARE_LIFETIME", ...L];
const CASES = {
  strong: ["x", post, L, full([6817, 195, 23, 15, 233], [4555, 130, 15, 10, 155], [28.4, .81, .1, .06, .98], [-3.7, -.1, -.01, -.008, -.13])],
  weak: ["x", post, L, full([1204, 18, 1, 0, 19], [4555, 130, 15, 10, 155], [2, .1, 0, 0, .1], [-1, -.05, 0, 0, -.05])],
  mixed: ["x", post, L, full([9100, 80, 40, 10, 130], [4555, 130, 15, 10, 155], [30, .5, .9, 0, 1.4], [1, -.05, .1, 0, .05])],
  cold: ["x", post, ["BASELINE_INSUFFICIENT", "SPEED_NOT_MEASURABLE", ...L], [count("impressions", 420), few("impressions", 420, 0), count("likes", 14), few("likes", 14, 0), count("replies", 2), few("replies", 2, 0), miss("reposts"), norate("COMPONENT_REPOSTS_NOT_RETURNED")]],
  zero: ["x", post, ["BASELINE_INSUFFICIENT", ...L], [count("impressions", 0), count("likes", 0), count("replies", 0), count("reposts", 0), count("core_engagements", 0), speed("likes", 0), few("likes", 0, 3), norate("ZERO_DENOMINATOR")]],
  noImpressions: ["x", post, ["MISSING_METRICS", ...L], [count("likes", 88), speed("likes", 1.2), few("likes", 88, 4), count("replies", 7), speed("replies", .2), count("reposts", 3), speed("reposts", 0), miss("impressions"), norate("DENOMINATOR_NOT_RETURNED")]],
  instagram: ["instagram", post, ["MISSING_METRICS", ...L], [count("likes", 340), speed("likes", 5), cmp("likes", 340, 410), count("replies", 28), speed("replies", .4), cmp("replies", 28, 12), miss("core_engagements", "DEFINITION_UNAVAILABLE"), norate("DEFINITION_UNAVAILABLE")]],
  linkedin: ["linkedin", post, L, [count("impressions", 2100), speed("impressions", 12), cmp("impressions", 2100, 1500), count("likes", 44), cmp("likes", 44, 44), count("replies", 9), few("replies", 9, 6)]],
  periodUp: ["x", period, PL, [...M.map((m, i) => total(m, [82000, 2100, 260, 140, 2500][i])), ...M.map((m, i) => change(m, [31000, 830, 90, 40, 960][i])), fol(1000, 1042)]],
  periodMixed: ["x", period, ["POSTS_LEFT_OUT", ...PL], [total("impressions", 40000, 2), total("likes", 5200, 2), total("replies", 300), change("impressions", 9000, 5), change("likes", 0, 5), miss("period_change.reposts", NO_ENDS), fol(1000, 988)]],
  periodEmpty: ["x", period, ["MISSING_METRICS", ...PL], [total("likes", 310), total("replies", 22), miss("period_total.impressions", "NO_POST_HAS_AN_EXACT_VALUE"), miss("period_change.likes", NO_ENDS), miss("period_change.followers", "NO_OBSERVATION"), f("PERIOD_ENGAGEMENT_RATE", "core_engagements_per_impression", "NO_POST_HAS_EXACT_COMPONENTS_AND_POSITIVE_IMPRESSIONS")]],
};
const rounds = Number(process.env.ROUNDS ?? 1), CAP = Number(process.env.COST_CAP ?? 0.05); let usd = 0; const out = [];
const jobs = Array.from({ length: rounds }, (_, r) => Object.entries(CASES).map(([id, c]) => ({ r, id, c }))).flat();
async function worker() {
  for (let j; (j = jobs.shift());) {
    if (usd > CAP) { out.push({ id: j.id, skipped: "cost cap" }); continue; }
    const [platform, subject, limitations, facts] = j.c;
    const built = buildEvidenceBundle({ scopeId: "s", accountId: "a", accountGeneration: 1, platform, subject, analysis: { schemaVersion: "analytics-facts-v1", algorithmVersion: "analytics-v2", cohortVersion: "cohort-v1", resultHash: "h" }, asOf: AT, knowledgeCutoffAt: AT, limitations: [...limitations].sort(), facts, lineage: [1, 2].map((n) => ({ scopeId: "s", id: SNAP(n), record: "POST_OBSERVATION", sourceKind: "MANUAL", trust: "SELF_REPORTED" })) });
    if (!built.ok) { out.push({ id: j.id, bundle: built.reason }); continue; }
    if (!live) { out.push({ id: j.id, facts: built.bundle.facts.length }); continue; }
    const raw = await dispatchReport(runtime, prepareReportRequest("openai", MODEL, built.bundle));
    const u = raw.body?.usage; if (u) usd += (u.input_tokens * 0.10 + u.output_tokens * 0.50) / 1e6;
    const decoded = decodeProviderResult("openai", raw), verdict = readReport(decoded, built.bundle);
    const text = raw.body?.output?.find?.((o) => o.type === "message")?.content?.[0]?.text;
    let answer = null; try { answer = JSON.parse(text); } catch {}
    out.push({ id: j.id, round: j.r, http: raw.httpStatus, delivery: raw.delivery, ok: verdict.ok, reason: verdict.reason, usage: u && [u.input_tokens, u.output_tokens], answer, bundle: built.bundle });
  }
}
await Promise.all([worker(), worker(), worker()]);
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
for (const o of out) console.log(o.id, live ? `${o.http ?? o.bundle ?? o.skipped} ${o.ok ? "PUBLISHED" : `refused ${o.reason ?? ""}`}` : o.bundle ?? `${o.facts} facts`);
// The rates are the list price of gpt-6-luna on 2026-12-23. Change them with the model.
if (live) console.log("published", out.filter((o) => o.ok).length, "of", out.length, "list price USD", usd.toFixed(4));
