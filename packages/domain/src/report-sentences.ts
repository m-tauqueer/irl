import type { Direction, EvidenceBundle, EvidenceFact, FactKind } from "./report-evidence.js";
import { isProven, type Section } from "./report-grammar.js";
import { NO_PACE, gapReason, measureWord } from "./report-reasons.js";

/** A sentence that is true of one bundle, with the facts it rests on. */
export interface OfferedSentence {
  text: string;
  evidenceIds: string[];
}
export interface OfferedSentences {
  /** Most useful first. */
  findings: OfferedSentence[];
  gaps: OfferedSentence[];
  hypotheses: Array<OfferedSentence & { limitation: string }>;
  /** Tied to the weakest finding first. */
  suggestions: OfferedSentence[];
  limitations: string[];
}
/** At most this many of each are offered, which bounds the size and cost of a request. */
export const SENTENCE_LIMITS = Object.freeze({ findings: 14, gaps: 10, hypotheses: 2, suggestions: 6, limitations: 5 });

/** Older posts may be entered by hand (decision 0028). */
const OLD_POST_HOURS = 30 * 24;
const AT_AGE = "of earlier posts at the same age";
const RATES: ReadonlySet<FactKind> = new Set(["ENGAGEMENT_RATE", "PERIOD_ENGAGEMENT_RATE"]);
const usable = (fact: EvidenceFact): boolean => fact.status === "AVAILABLE" || fact.status === "COUNTER_DECREASE";
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Everything the facts support, before the checker has read it. A test proves that the checker refuses none of it. */
export function draftSentences(bundle: EvidenceBundle): OfferedSentences {
  const { facts, platform } = bundle,
    period = bundle.subject.type === "account_period";
  const of = (...kinds: FactKind[]): EvidenceFact[] => facts.filter((fact) => kinds.includes(fact.kind));
  const list = (metrics: readonly string[]): string => {
    const words = metrics.map((metric) =>
      metric === "core_engagements_per_impression" ? "the engagement rate" : measureWord(metric, platform),
    );
    return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)!}`;
  };
  const be = (metrics: readonly string[], past = false): string => {
    const one = metrics.length === 1 && ["reach", "core_engagements_per_impression"].includes(metrics[0]!);
    return past ? (one ? "was" : "were") : one ? "is" : "are";
  };
  const say = (text: string, ...from: readonly EvidenceFact[][]): OfferedSentence => ({
    text: capital(text),
    evidenceIds: [...new Set(from.flat().map((fact) => fact.evidenceId))],
  });
  const metricsOf = (from: readonly EvidenceFact[]): string[] => from.map((fact) => fact.metric);
  const pointing = (from: readonly EvidenceFact[], direction: Direction): EvidenceFact[] =>
    from.filter((fact) => usable(fact) && fact.direction === direction);
  const chunks = <T>(items: readonly T[], size: number): T[][] =>
    Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
  const levels = of("COUNT", "PERIOD_TOTAL").filter(usable),
    missing = of("MISSING");
  const findings: OfferedSentence[] = [],
    gaps: OfferedSentence[] = [],
    suggestions: OfferedSentence[] = [];

  // --- Findings: how the counts compare, how they moved, then plain values.
  const compared = of("COUNT_COMPARISON").filter(usable),
    above = pointing(compared, "UP"),
    below = pointing(compared, "DOWN"),
    level = pointing(compared, "FLAT");
  const zeros = levels.filter((fact) => Number(fact.values.count ?? fact.values.total) === 0);
  const allZero = levels.length > 0 && zeros.length === levels.length;
  const stale = bundle.limitations.includes("LATEST_READING_NOT_EXACT");
  const settled = zeros.filter(
    (fact) =>
      !stale &&
      Number(fact.values.postsLeftOut ?? 0) === 0 &&
      of("PERIOD_CHANGE").every((change) => change.metric !== fact.metric || change.direction === "FLAT"),
  );
  if (allZero && settled.length === zeros.length)
    findings.push(say(period ? "all recorded totals were zero." : "all recorded counts were zero.", zeros));
  if (above.length > 0 && below.length > 0)
    findings.push(
      say(
        `${list(metricsOf(above))} ${be(metricsOf(above))} above the median ${AT_AGE}, while ${list(metricsOf(below))} ` +
          `${be(metricsOf(below))} below it.`,
        above,
        below,
      ),
    );
  else if (above.length > 0)
    findings.push(say(`${list(metricsOf(above))} ${be(metricsOf(above))} above the median ${AT_AGE}.`, above));
  else if (below.length > 0)
    findings.push(say(`${list(metricsOf(below))} ${be(metricsOf(below))} below the median ${AT_AGE}.`, below));
  if (level.length > 0) findings.push(say(`${list(metricsOf(level))} matched the median ${AT_AGE}.`, level));

  const turnOf = (metric: string): EvidenceFact | undefined =>
    of("SPEED_CHANGE").find((fact) => fact.metric === metric && usable(fact));
  if (period) {
    const changes = of("PERIOD_CHANGE", "FOLLOWER_CHANGE"),
      up = pointing(changes, "UP"),
      down = pointing(changes, "DOWN"),
      flat = pointing(changes, "FLAT");
    if (up.length > 0 && down.length > 0)
      findings.push(
        say(`${list(metricsOf(up))} grew over the period, while ${list(metricsOf(down))} fell over the period.`, up, down),
      );
    else if (up.length > 0) findings.push(say(`${list(metricsOf(up))} grew over the period.`, up));
    else if (down.length > 0) findings.push(say(`${list(metricsOf(down))} fell over the period.`, down));
    if (flat.length > 0)
      findings.push(say(`${list(metricsOf(flat))} ${be(metricsOf(flat), true)} unchanged over the period.`, flat));
  } else {
    const speeds = of("SPEED").filter(usable);
    const moves: Array<[Direction, Direction | null, (names: string, were: string) => string]> = [
      ["UP", "UP", (names, were) => `${names} ${were} rising over the latest interval, while their pace was rising.`],
      ["UP", "DOWN", (names, were) => `${names} ${were} rising over the latest interval, while their pace was falling.`],
      ["UP", "FLAT", (names, were) => `${names} ${were} rising over the latest interval, while their pace was steady.`],
      ["UP", null, (names) => `${names} grew over the latest interval.`],
      ["DOWN", null, (names) => `${names} fell over the latest interval.`],
      ["FLAT", null, (names, were) => `${names} ${were} flat over the latest interval.`],
    ];
    for (const [direction, turn, words] of moves) {
      const group = pointing(speeds, direction).filter(
        (fact) => direction !== "UP" || (turnOf(fact.metric)?.direction ?? null) === turn,
      );
      // Each measure cites two facts here, and a statement may cite twelve.
      for (const part of chunks(group, turn === null ? 11 : 6)) {
        const text = words(list(metricsOf(part)), be(metricsOf(part), true)),
          turns = turn === null ? [] : part.map((fact) => turnOf(fact.metric)!);
        // With an older reading behind some counts, the newest interval is not known to be theirs.
        findings.push(say(stale ? text.replace(" over the latest interval", "") : text, part, turns));
      }
    }
    const pace = of("SPEED_COMPARISON").filter(usable);
    for (const [direction, word] of [
      ["UP", "above"],
      ["DOWN", "below"],
    ] as const) {
      const group = pointing(pace, direction);
      if (group.length > 0) findings.push(say(`the pace of ${list(metricsOf(group))} is ${word} the median ${AT_AGE}.`, group));
    }
  }
  if (settled.length > 0 && !(allZero && settled.length === zeros.length))
    findings.push(say(`${period ? "total " : ""}${list(metricsOf(settled))} ${be(metricsOf(settled), true)} zero.`, settled));
  const rate = facts.find((fact) => RATES.has(fact.kind));
  if (rate && usable(rate))
    findings.push(say("the engagement rate was calculated from core engagements and impressions.", [rate]));
  if (period && levels.length > 0)
    findings.push(
      say("the totals are lifetime counts for posts published during the period, not changes during the period.", levels),
    );
  if (levels.length > 0) findings.push(say(`${list(metricsOf(levels))} ${be(metricsOf(levels), true)} recorded.`, levels));

  // --- Gaps, one sentence for each reason.
  const byReason = (
    from: readonly EvidenceFact[],
    words: (names: string, are: string) => string,
    named = (fact: EvidenceFact) => fact.metric,
  ) => {
    const groups = new Map<string, EvidenceFact[]>();
    for (const fact of from) {
      const reason = gapReason(fact, platform);
      groups.set(reason, [...(groups.get(reason) ?? []), fact]);
    }
    for (const [reason, group] of groups)
      gaps.push(say(`${words(list(group.map(named)), be(group.map(named)))} because ${reason}.`, group));
  };
  const bare = (fact: EvidenceFact) => fact.metric.replace(/^period_(?:change|total)\./, "");
  const absentCounts = missing.filter((fact) => !fact.metric.includes("."));
  byReason([...absentCounts, ...(rate && !usable(rate) ? [rate] : [])], (names, are) => `${names} ${are} unavailable`);
  byReason(
    missing.filter((fact) => fact.metric.startsWith("period_total.")),
    (names) => `total ${names} are unavailable`,
    bare,
  );
  byReason(
    missing.filter((fact) => fact.metric.startsWith("period_change.")),
    (names) => `changes in ${names} are unavailable`,
    bare,
  );
  byReason(
    of("COUNT_COMPARISON").filter((fact) => !usable(fact)),
    (names) => `${names} cannot be compared`,
  );
  const paceless = period ? [] : levels.filter((fact) => !of("SPEED").some((speed) => speed.metric === fact.metric));
  if (paceless.length > 0) {
    const reason = gapReason({ status: NO_PACE, metric: "" }, platform);
    gaps.push(say(`the pace of ${list(metricsOf(paceless))} is unavailable because ${reason}.`, paceless));
  }
  const leftOut = (kind: FactKind) => of(kind).filter((fact) => usable(fact) && Number(fact.values.postsLeftOut ?? 0) > 0);
  for (const [kind, name] of [
    ["PERIOD_TOTAL", "totals"],
    ["PERIOD_CHANGE", "changes"],
  ] as const)
    if (leftOut(kind).length > 0) gaps.push(say(`some posts were left out of the ${name}.`, leftOut(kind)));

  // --- Suggestions: the weakest measure first. Core engagements only add up the others.
  const own = (from: readonly EvidenceFact[]) => from.filter((fact) => fact.metric !== "core_engagements");
  const weight = (fact: EvidenceFact) => Number(fact.values.multiple ?? 1);
  const weakest = own(below).sort((left, right) => weight(left) - weight(right)),
    strongest = own(above).sort((left, right) => weight(right) - weight(left));
  const name = (fact: EvidenceFact) => measureWord(bare(fact), platform);
  // The next post would need as long to reach the age of an old one, so nothing is measured against an old post's age.
  const old = of("COUNT_COMPARISON").some((fact) => Number(fact.values.ageHours ?? 0) > OLD_POST_HOURS);
  const suggest = (text: string, from: readonly EvidenceFact[]) => {
    if (!old || !text.includes("at the same age")) suggestions.push(say(text, from.slice(0, 12)));
  };
  if (old) suggest("record the same measures for the next post at regular intervals so its pace can be measured.", levels);
  const beats = (fact: EvidenceFact) => `then check whether ${name(fact)} ${be([fact.metric])} above the median ${AT_AGE}`,
    against = (fact: EvidenceFact) => `compare ${name(fact)} with this post at the same age`;
  const change = (fact: EvidenceFact, second = false): string => {
    if (["impressions", "views", "reach"].includes(fact.metric))
      return second
        ? `keep the topic and change only the opening line, then ${against(fact)}.`
        : `keep the topic and change only the time of posting, ${beats(fact)}.`;
    if (fact.metric === "replies")
      return second
        ? `keep the format and ask one direct question in the opening line, ${beats(fact)}.`
        : `end the next post with a question and ${against(fact)}.`;
    if (fact.metric === "likes")
      return second
        ? `shorten the next post and ${against(fact)}.`
        : `keep the topic and change only the format, ${beats(fact)}.`;
    return second
      ? `keep the topic and shorten the text, then ${against(fact)}.`
      : `keep the format and change only the topic, ${beats(fact)}.`;
  };
  if (period) {
    const changes = own(of("PERIOD_CHANGE", "FOLLOWER_CHANGE").filter(usable)),
      falling = pointing(changes, "DOWN"),
      still = pointing(changes, "FLAT"),
      rising = pointing(changes, "UP");
    const vary: Record<string, string> = {
      impressions: "the time of posting",
      views: "the time of posting",
      replies: "the closing line",
      likes: "the format",
      followers: "the topic",
    };
    const next = (fact: EvidenceFact, keep: string) =>
      `${keep} and change only ${vary[fact.metric] ?? "the topic"} in the next period, then compare changes ` +
      `in ${name(fact)} with this period.`;
    for (const fact of [...falling, ...still].slice(0, 3)) suggest(next(fact, "keep everything else the same"), [fact]);
    if (falling.length + still.length === 0)
      for (const fact of rising.slice(0, 2))
        suggest(next(fact, fact.metric === "likes" ? "repeat the topic" : "repeat the format"), [fact]);
    const unknown = missing.filter((fact) => fact.metric.startsWith("period_change."));
    const followers = unknown.filter((fact) => fact.metric.endsWith("followers")),
      counts = unknown.filter((fact) => !followers.includes(fact));
    if (counts.length > 0)
      suggest("record start and end counts for each post so changes in the next period can be measured.", counts);
    if (followers.length > 0)
      suggest("record a follower count at the start and end of the next period so the change can be measured.", followers);
  } else if (allZero) {
    const seen = zeros.find((fact) => ["impressions", "views"].includes(fact.metric)) ?? zeros[0]!;
    suggest(`keep the topic and change only the time of posting, then ${against(seen)}.`, [seen]);
  } else {
    weakest.slice(0, 3).forEach((fact) => {
      suggest(change(fact), [fact]);
    });
    if (weakest.length > 0 && weakest.length < 3) suggest(change(weakest[0]!, true), [weakest[0]!]);
    if (weakest.length === 0)
      for (const fact of strongest.slice(0, 2))
        suggest(
          fact === strongest[0]
            ? `repeat the format with a different topic, ${beats(fact)}.`
            : `repeat the topic with a different opening line, then ${against(fact)}.`,
          [fact],
        );
    const slowing = own(of("SPEED").filter((fact) => fact.direction === "UP" && turnOf(fact.metric)?.direction === "DOWN"));
    if (slowing.length > 0)
      suggest(
        `publish the next post at another time of day, then compare the pace of ${name(slowing[0]!)} with this ` +
          `post at the same age.`,
        [slowing[0]!, turnOf(slowing[0]!.metric)!],
      );
    // Nothing to compare with yet: one plain experiment on a measure that exists.
    if (compared.length === 0 && levels.length > 0) {
      const talk = levels.find((fact) => fact.metric === "replies") ?? levels[0]!;
      suggest(change(talk, talk.metric !== "replies"), [talk]);
    }
  }
  const parts = ["impressions", "likes", "replies", "reposts"],
    needed = missing.filter((fact) => parts.includes(fact.metric.replace("period_total.", "")));
  const partial =
    rate !== undefined &&
    /^(?:COMPONENT|DENOMINATOR)_|^NO_POST_HAS_EXACT/.test(rate.status) &&
    !rate.status.endsWith("DEFINITION_UNAVAILABLE");
  if (partial) {
    const part =
      /^COMPONENT_(LIKES|REPLIES|REPOSTS)/.exec(rate.status)?.[1]?.toLowerCase() ??
      (rate.status.startsWith("DENOMINATOR") ? "impressions" : null);
    const all = [...new Set([...(part ? [part] : []), ...needed.map(bare)])];
    if (all.length > 0)
      suggest(`record ${list(all)} for ${period ? "each post" : "the next post"} so the engagement rate can be calculated.`, [
        rate,
        ...needed,
      ]);
  } else if (!period && absentCounts.some((fact) => fact.metric !== "core_engagements")) {
    const counts = own(absentCounts);
    suggest(
      `record ${list(metricsOf(counts))} for the next post so ${counts.length === 1 ? "it" : "they"} can be compared.`,
      counts,
    );
  }
  if (paceless.length > 0) suggest("record another reading for this post so the pace can be measured.", paceless);
  const unready = of("COUNT_COMPARISON").filter((fact) => fact.status === "BASELINE_INSUFFICIENT");
  if (unready.length > 0)
    suggest("record the same measures for comparable posts so future comparisons have a more complete baseline.", unready);

  // --- Guesses: only about something every post has.
  const guess = (fact: EvidenceFact): OfferedSentence & { limitation: string } => {
    const choice = ["impressions", "views", "reach"].includes(fact.metric)
      ? "the time of posting"
      : fact.metric === "replies"
        ? "the topic"
        : fact.metric === "likes"
          ? "the opening line"
          : "the format";
    return {
      ...say(`${choice} may have affected ${name(fact)}.`, [fact]),
      limitation: `The effect of ${choice} was not measured.`,
    };
  };
  const notable = period
    ? own([
        ...pointing(of("PERIOD_CHANGE", "FOLLOWER_CHANGE"), "DOWN"),
        ...pointing(of("PERIOD_CHANGE", "FOLLOWER_CHANGE"), "UP"),
      ]).filter((fact) => fact.metric !== "followers")
    : [...weakest.slice(0, 1), ...strongest];

  const limitations = ["The data does not show what caused the results."];
  if (bundle.limitations.includes("SELF_REPORTED"))
    limitations.push("The measurements are self-reported and cannot be verified here.");
  if (missing.some((fact) => fact.status !== "DEFINITION_UNAVAILABLE")) limitations.push("A missing value is not zero.");
  if (period && facts.some((fact) => fact.kind === "FOLLOWER_CHANGE"))
    limitations.push("Changes in followers cannot be credited to one post.");
  return { findings, gaps, hypotheses: notable.slice(0, 2).map(guess), suggestions, limitations };
}

/**
 * The sentences a model is offered. Each one has passed the same check that a finished report must pass, so nothing in
 * the request can lead to a refusal by itself.
 */
export function offeredSentences(bundle: EvidenceBundle): OfferedSentences {
  const draft = draftSentences(bundle);
  const passes =
    (section: Section) =>
    ({ text, evidenceIds }: OfferedSentence): boolean =>
      evidenceIds.length > 0 &&
      evidenceIds.length <= 12 &&
      isProven(
        text,
        section,
        bundle.facts.filter((fact) => evidenceIds.includes(fact.evidenceId)),
        bundle,
      );
  const limits = (text: string) => isProven(text, "gap", bundle.facts, bundle);
  return {
    findings: draft.findings.filter(passes("measured")).slice(0, SENTENCE_LIMITS.findings),
    gaps: draft.gaps.filter(passes("measured")).slice(0, SENTENCE_LIMITS.gaps),
    hypotheses: draft.hypotheses
      .filter((item) => passes("hypothesis")(item) && limits(item.limitation))
      .slice(0, SENTENCE_LIMITS.hypotheses),
    suggestions: draft.suggestions.filter(passes("suggestion")).slice(0, SENTENCE_LIMITS.suggestions),
    limitations: draft.limitations.filter(limits).slice(0, SENTENCE_LIMITS.limitations),
  };
}
