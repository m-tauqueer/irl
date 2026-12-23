import type { Direction, EvidenceBundle, EvidenceFact, FactKind } from "./report-evidence.js";
import { NO_PACE, callsRepliesComments, gapReason } from "./report-reasons.js";

/**
 * An allow-list for report prose. Each clause must be one of the sentence forms below, word for word apart from its
 * slots, and the facts must prove what it says. A sentence that is not recognised is refused, however harmless it
 * looks. So a new wording costs a refused report, never a false one.
 *
 * Reading: a text is folded to plain words, measure names become one-letter marks (#l likes, ~l "like" before
 * "count"), and a list of measures becomes one mark (<0>). Forms are then matched on the whole clause.
 */
const CODES: Record<string, string> = {
  i: "impressions",
  l: "likes",
  r: "replies",
  p: "reposts",
  e: "core_engagements",
  q: "rate",
  f: "followers",
  v: "views",
  c: "reach",
  h: "shares",
  a: "saves",
  o: "quotes",
  b: "bookmarks",
};
/** Plural and singular word of each one-word measure. Views, reach and impressions are three measures, never one. */
const WORDS: Array<[plural: string, singular: string, mark: string]> = [
  ["impressions", "impression", "i"],
  ["likes", "like", "l"],
  ["reposts", "repost", "p"],
  ["followers", "follower", "f"],
  ["views", "view", "v"],
  ["reach", "reach", "c"],
  ["shares", "share", "h"],
  ["saves", "save", "a"],
  ["quotes", "quote", "o"],
  ["bookmarks", "bookmark", "b"],
];
const RATES: ReadonlySet<FactKind> = new Set(["ENGAGEMENT_RATE", "PERIOD_ENGAGEMENT_RATE"]);
const usable = (fact: EvidenceFact): boolean => fact.status === "AVAILABLE" || fact.status === "COUNTER_DECREASE";
/** Statuses for which "was not recorded" would be untrue: a value exists, or could never exist. */
const NOT_A_BLANK: ReadonlySet<string> = new Set([
  "APPROXIMATE",
  "INVALID",
  "DEFINITION_UNAVAILABLE",
  "NO_POST_HAS_AN_EXACT_VALUE",
  "UNSUPPORTED",
]);

interface Context {
  cited: readonly EvidenceFact[];
  bundle: EvidenceBundle;
  lists: string[][];
}
type Topic = "count" | "speed" | "both" | "growth" | "change" | "comparison";
/** What a clause is about. `metrics` null means every measure; `cited` limits that to the cited ones ("those measures"). */
interface Subject {
  topic: Topic;
  metrics: string[] | null;
  these: boolean;
  recorded: boolean;
  latest: boolean;
  total: boolean;
  /** "over the latest interval": the last two readings of a post. */
  interval: boolean;
  /** "from one interval to the next": only a change of speed. */
  turning: boolean;
  period: boolean;
  /** "values" or "measures", which take in every change as well as every count. */
  wide: boolean;
}
interface Gap {
  status: string;
  metric: string;
}
interface Proof {
  ok: boolean;
  subject: Subject | null;
  compared: boolean;
  gaps: Gap[] | null;
}
const PROVEN: Proof = { ok: true, subject: null, compared: false, gaps: null };

const compiled = new Map<string, RegExp>();
/** Every form is built from constants, so each is compiled once. */
function rx(source: string, flags = ""): RegExp {
  const key = `${flags}/${source}`,
    known = compiled.get(key) ?? new RegExp(source, flags);
  compiled.set(key, known);
  return known;
}

// --- Reading ------------------------------------------------------------------------------------

function fold(text: string, comments: boolean): { text: string; lists: string[][] } {
  let out = text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2013-]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\bcan't\b/g, "cannot")
    .replace(/n't\b/g, " not")
    .trim();
  out = out
    .replace(
      rx(
        String.raw`\b(?:core )?engagements? rates?(?: (?:(?:per|for|from|of|based on) (?:core engagements? (?:relative ` +
          String.raw`to|per) )?|relative to )impressions?)?\b|\bcore engagements? (?:per|relative to) impressions?(?: rate)?\b`,
        "g",
      ),
      "#q",
    )
    .replace(/#q for #q/g, "#q")
    .replace(/\bcore engagements\b/g, "#e")
    .replace(/\bcore engagement\b/g, "~e");
  for (const [plural, singular, mark] of WORDS)
    out = out.replace(rx(`\\b${plural}\\b`, "g"), `#${mark}`).replace(rx(`\\b${singular}\\b`, "g"), `~${mark}`);
  out = comments
    ? out.replace(/\bcomments\b/g, "#r").replace(/\bcomment\b/g, "~r")
    : out.replace(/\breplies\b/g, "#r").replace(/\breply\b/g, "~r");
  const lists: string[][] = [];
  out = out.replace(
    /[#~][a-z](?:(?:, (?:and |or )?|,? (?:and|or) (?:the )?|,? along with (?:an? |the )?)(?:recorded |its )?[#~][a-z]\b)*/g,
    (found) => {
      const marks = found.match(/[#~][a-z]/g)!;
      lists.push([...new Set(marks.map((mark) => CODES[mark[1]!]!))]);
      // The noun after a list belongs to all of it: "like, reply and repost counts".
      return `<${lists.length - 1}${marks.some((mark) => mark[0] === "~") ? "~" : ""}>`;
    },
  );
  return { text: out, lists };
}

const N = String.raw`<(\d+)>`,
  BE = "(?:is|are|was|were)",
  ALSO = "(?:still |also |each |all |both |currently |now )*";
const wordsOf = (list: string): ReadonlySet<string> => new Set(list.split(" "));
const within = (text: string, allowed: ReadonlySet<string>): boolean =>
  (text.match(/[^\s,]+/g) ?? []).every((word) => allowed.has(word) || /^<\d+~?>$/.test(word));
const DET =
  "(?:(?:the|a|an|these|those|this|that|its|their|each|every|all|both|recorded|measured|stored|reported" +
  "|tracked|latest|exact|available|comparable|post's|account's|self reported|lifetime|period|total|any" +
  "|separate) )*";
const COUNT = "(?:counts?|totals?|values?|numbers?|figures?|measures?|measurements?|metrics?|readings?)";
const SPEED =
  "(?:hourly )?(?:pace|speeds?|rates? of (?:increase|growth)|(?:pace|speeds?) of (?:increase|growth)|hourly rates?|rates?)";
const POSTS =
  "(?:(?:the|your|other|earlier|previous|compared|comparable|similar|comparison|account's|usual) )*posts(?: " +
  "in the comparison(?: set)?)?";
const AGE = "(?: (?:at|for) (?:the same|a (?:comparable|similar|matching)) age)?";
const TAILS: Array<[RegExp, keyof Subject | null]> = [
  [/^(?:at|in|as of) the (?:latest|most recent|last) (?:check|reading|observation|measurement), /, "latest"],
  [/ (?:at|in|as of) the (?:latest|most recent|last) (?:check|reading|observation|measurement)$/, "latest"],
  [
    rx(
      String.raw` (?:over|during|in|across|through) (?:(?:the|its|their|each|latest|last|most recent|newest|measured` +
        String.raw`|tracked|observed|recorded|measurement) )*interval$`,
    ),
    "interval",
  ],
  [/ (?:over|during|in|across) their (?:(?:latest|last|measured|tracked|observed) )*intervals$/, "interval"],
  [/ since the (?:previous|last) reading$/, "interval"],
  [/ from one interval to the next$/, "turning"],
  [/^(?:over|during|in|across) the (?:whole |selected |reporting )?period, /, "period"],
  [/ (?:over|during|in|across|within) the (?:whole |selected |reporting )?period$/, "period"],
  [/^(?:for|across|on) (?:this|the) (?:included |tracked )?posts?, /, null],
  [/ (?:for|on) (?:this|the) (?:included |tracked )?(?:post|subject)$/, null],
  [/ for (?:these|those|each of these|each of those) (?:measures|counts|metrics)$/, "these"],
  [/ for each (?:measure|count|metric)$/, null],
  [/ (?:at|for) (?:the same|a comparable|a similar) age$/, null],
  [/ here$/, null],
];

/** Removes phrases that only say when or for what. Those that change the meaning are kept as flags. */
function trimTails(text: string): { text: string; flags: Partial<Subject> } {
  const flags: Partial<Subject> = {};
  let out = text.trim();
  for (let round = 0; round < 3; round += 1)
    for (const [tail, flag] of TAILS) {
      const next = out.replace(tail, "");
      if (next !== out) {
        out = next;
        if (flag) Object.assign(flags, { [flag]: true });
      }
    }
  return { text: out, flags };
}

const full = (source: string): RegExp => rx(`^${source}$`);
const HEAD: Array<[RegExp, Topic]> = [
  [full(`(${DET})<(\\d+)~?> (?:counts?|totals?|numbers?)(?: and (?:its|their) (pace|speeds?))?`), "count"],
  [full(`(${DET})${N}(?: and (?:its|their) (pace|speeds?))?`), "count"],
  [full(`(${DET})${COUNT} (?:of|for|in|across) (?:the )?${N}`), "count"],
  [full(`(${DET})(?:${COUNT}|totals and counts)`), "count"],
  [full(`(${DET})${SPEED} (?:of|for|in) (?:the )?${N}`), "speed"],
  [full(`(${DET})<(\\d+)~?> (?:${SPEED}|per hour|speed readings)`), "speed"],
  [full(`(${DET})${SPEED}(?: of each(?: count| measure)?)?`), "speed"],
  [full(`(${DET})growth (?:in|of) (?:the )?${N}`), "growth"],
  [full(`(${DET})<(\\d+)~?> growth`), "growth"],
  [full(`(${DET})growth`), "growth"],
  [full(`(${DET})changes? (?:in|of|for) (?:the )?${N}`), "change"],
  [full(`(${DET})<(\\d+)~?> (?:period )?changes?(?: (?:observation|measurement|reading)s?)?`), "change"],
  [full(`(${DET})changes?(?: (?:measurement|reading)s?)?`), "change"],
  [full(`(${DET})(?:start and end (?:counts|readings|measurements)) (?:for|of) (?:${DET})(?:changes in )?${N}`), "change"],
  [full(`(${DET})comparisons? (?:of|for|in|on) (?:the )?${N}(?: (?:with|against|to) ${POSTS})?`), "comparison"],
  [full(`(${DET})<(\\d+)~?> comparisons?(?: (?:with|against|to) ${POSTS})?`), "comparison"],
  [full(`(${DET})comparisons?(?: (?:with|against|to) ${POSTS})?`), "comparison"],
  [full(`(${DET})(?:comparison )?baselines? for (?:the )?${N}`), "comparison"],
  [full(`(${DET})(?:comparison )?baselines?`), "comparison"],
];

function readSubject(raw: string, context: Context): Subject | null {
  const { text, flags } = trimTails(raw);
  const base = {
    these: false,
    recorded: false,
    latest: false,
    total: false,
    interval: false,
    turning: false,
    period: false,
    wide: false,
    ...flags,
  };
  if (/^(?:they|these|those)$/.test(text)) return { ...base, topic: "count", metrics: null, these: true };
  for (const [pattern, topic] of HEAD) {
    const found = pattern.exec(text);
    if (!found) continue;
    const det = found[1] ?? "",
      list = found[2];
    return {
      ...base,
      topic: found[3] ? "both" : topic,
      metrics: list === undefined ? null : context.lists[Number(list)]!,
      these: base.these || /\b(?:these|those|that|this)\b/.test(det),
      recorded: /\b(?:recorded|stored|available)\b/.test(det),
      latest: base.latest || /\blatest\b/.test(det),
      total: /\btotals?\b/.test(text),
      period: base.period || /\bperiod\b/.test(det),
      wide: /\b(?:values?|numbers?|figures?|measures?|measurements?|metrics?|readings?)\b/.test(text),
    };
  }
  return null;
}

// --- Proving ------------------------------------------------------------------------------------

const isPeriod = (context: Context): boolean => context.bundle.subject.type === "account_period";
const levelsOf = (context: Context): EvidenceFact[] =>
  context.bundle.facts.filter((fact) => (fact.kind === "COUNT" || fact.kind === "PERIOD_TOTAL") && fact.status === "AVAILABLE");
const level = (context: Context, metric: string): EvidenceFact | undefined =>
  levelsOf(context).find((fact) => fact.metric === metric);
const cited = (context: Context, metric: string, kinds: FactKind[]): EvidenceFact | undefined =>
  context.cited.find((fact) => kinds.includes(fact.kind) && fact.metric === metric && usable(fact));
/** The measures whose stored count is older than the newest reading. All of them, when the bundle does not tell which. */
function stale(context: Context, metric: string): boolean {
  if (!context.bundle.limitations.includes("LATEST_READING_NOT_EXACT")) return false;
  const newest = context.bundle.latestObservedAt,
    older = (fact: EvidenceFact) => fact.kind === "COUNT" && fact.observedAt !== newest;
  const known = context.bundle.facts.filter(older);
  return known.length === 0 || known.some((fact) => fact.metric === metric);
}
const missingCounts = (context: Context): EvidenceFact[] => context.bundle.facts.filter((fact) => fact.kind === "MISSING");

/** The measures a subject speaks of. One that names none speaks of every measure, so each must be proven. */
function measures(subject: Subject, context: Context): string[] | null {
  if (subject.metrics) return subject.metrics;
  const all = levelsOf(context).map((fact) => fact.metric);
  if (subject.topic === "change" || subject.period)
    return [
      ...new Set(
        context.bundle.facts
          .filter((fact) => fact.kind === "PERIOD_CHANGE" || fact.kind === "FOLLOWER_CHANGE")
          .map((fact) => fact.metric),
      ),
    ];
  // "Every count" includes the missing ones unless the sentence says "recorded".
  return !subject.recorded && missingCounts(context).length > 0 ? null : all;
}
/** Every named measure needs its own cited fact. One that is only implied by "the counts" may be uncited, but one must be cited. */
function each(subject: Subject, context: Context, test: (metric: string, from: Context) => boolean): boolean {
  const found = measures(subject, context);
  if (!found || found.length === 0) return false;
  if (subject.metrics) return found.every((metric) => test(metric, context));
  return (
    found.every((metric) => test(metric, { ...context, cited: context.bundle.facts })) &&
    found.some((metric) => test(metric, context))
  );
}

function moved(subject: Subject, allowed: Direction[], context: Context): boolean {
  // "Over the period" and "over the latest interval" are different facts, and neither stands in for the other.
  if (
    subject.latest ||
    subject.total ||
    subject.topic === "comparison" ||
    (subject.period && !isPeriod(context)) ||
    (subject.interval && isPeriod(context))
  )
    return false;
  if (subject.turning && !["growth", "speed"].includes(subject.topic)) return false;
  return each(subject, context, (metric, from) => {
    if (metric === "rate" || (subject.interval && stale(context, metric))) return false;
    const speed = cited(from, metric, ["SPEED"]),
      change = speed ?? cited(from, metric, ["PERIOD_CHANGE", "FOLLOWER_CHANGE"]),
      turn = cited(from, metric, ["SPEED_CHANGE"]);
    const known = context.bundle.facts.find((fact) => fact.kind === "SPEED" && fact.metric === metric && usable(fact));
    const says = (fact: EvidenceFact | undefined) =>
      fact !== undefined && fact.direction !== null && allowed.includes(fact.direction);
    if (subject.topic === "speed") {
      // A steady pace is no change of speed. With no such fact, only a speed of nothing at all is steady.
      const other = context.bundle.facts.find((fact) => fact.kind === "SPEED_CHANGE" && fact.metric === metric);
      return turn ? says(turn) : allowed.join() === "FLAT" && says(speed) && (!other || other.direction === "FLAT");
    }
    if (subject.topic === "growth") return says(turn) && known?.direction === "UP";
    return subject.topic === "both" ? says(change) && says(turn) : says(change);
  });
}
const turned = (subject: Subject, direction: Direction, context: Context): boolean =>
  moved({ ...subject, topic: subject.topic === "count" ? "growth" : subject.topic }, [direction], context);

function comparedAs(subject: Subject, allowed: Direction[], context: Context): boolean {
  if (
    subject.total ||
    subject.interval ||
    subject.turning ||
    subject.period ||
    subject.topic === "growth" ||
    subject.topic === "change" ||
    subject.topic === "comparison"
  )
    return false;
  const kinds: FactKind[] =
    subject.topic === "speed"
      ? ["SPEED_COMPARISON"]
      : subject.topic === "both"
        ? ["COUNT_COMPARISON", "SPEED_COMPARISON"]
        : ["COUNT_COMPARISON"];
  return each(
    subject,
    context,
    (metric, from) =>
      !(subject.latest && stale(context, metric)) &&
      kinds.every((kind) => {
        const fact = cited(from, metric, [kind]);
        return fact?.status === "AVAILABLE" && fact.direction !== null && allowed.includes(fact.direction);
      }),
  );
}

const amount = (fact: EvidenceFact): number =>
  Number(
    fact.values.count ??
      fact.values.total ??
      fact.values.perHour ??
      fact.values.netChange ??
      fact.values.engagements ??
      fact.values.perHourSquared ??
      0,
  );
/** `ever` is for "had zero" and "zero were recorded", which also speak of the readings before. */
function zero(subject: Subject, denied: boolean, context: Context, ever = false): boolean {
  const { bundle } = context;
  if (subject.interval || subject.turning || subject.period || !["count", "speed"].includes(subject.topic)) return false;
  // "All values were zero" also speaks of every change.
  if (
    !subject.metrics &&
    subject.wide &&
    !denied &&
    bundle.facts.some((fact) => usable(fact) && !fact.kind.endsWith("COMPARISON") && amount(fact) !== 0)
  )
    return false;
  return each(subject, context, (metric, from) => {
    const about = bundle.facts.filter((fact) => fact.metric === metric && usable(fact)),
      change = about.find((fact) => fact.kind === "PERIOD_CHANGE");
    if (metric === "rate") {
      const fact = from.cited.find((item) => RATES.has(item.kind) && item.status === "AVAILABLE");
      return fact !== undefined && (amount(fact) === 0) !== denied;
    }
    if (subject.topic === "speed") {
      const fact = cited(from, metric, ["SPEED"]);
      return fact !== undefined && (amount(fact) === 0) !== denied;
    }
    const fact = cited(from, metric, ["COUNT", "PERIOD_TOTAL"]);
    if (!fact || stale(context, metric)) return false;
    // A lifetime total says nothing about the period, unless the sentence says "total" or the period changed nothing.
    if (isPeriod(context) && !subject.total && (denied || change?.direction !== "FLAT")) return false;
    if (denied) return amount(fact) !== 0;
    return (
      amount(fact) === 0 &&
      Number(fact.values.postsLeftOut ?? 0) === 0 &&
      (!change || amount(change) === 0) &&
      !(ever && about.some((item) => item.kind === "SPEED" && amount(item) !== 0))
    );
  });
}

function recorded(subject: Subject, context: Context): boolean {
  if (subject.topic === "growth" || subject.interval || subject.turning || (subject.period && subject.topic !== "change"))
    return false;
  if (
    !subject.metrics &&
    (missingCounts(context).length > 0 ||
      context.bundle.facts.some((fact) => RATES.has(fact.kind) && fact.status !== "AVAILABLE"))
  )
    return false;
  const kinds: Partial<Record<Topic, FactKind[]>> = {
    count: ["COUNT", "PERIOD_TOTAL"],
    speed: ["SPEED"],
    both: ["COUNT", "PERIOD_TOTAL"],
    change: ["PERIOD_CHANGE", "FOLLOWER_CHANGE"],
    comparison: ["COUNT_COMPARISON"],
  };
  return each(subject, context, (metric, from) =>
    subject.latest && stale(context, metric)
      ? false
      : metric === "rate"
        ? subject.topic === "count" && from.cited.some((fact) => RATES.has(fact.kind) && fact.status === "AVAILABLE")
        : cited(from, metric, kinds[subject.topic]!)?.status === "AVAILABLE",
  );
}

/** The facts that say a value is absent, or null when some part of it is not absent. */
function absent(subject: Subject, blank: boolean, context: Context): Gap[] | null {
  const { bundle } = context,
    from = subject.metrics ? context.cited : bundle.facts;
  if (subject.topic === "growth" || subject.interval) return null;
  const found: Gap[] = [];
  const take = (facts: readonly EvidenceFact[]) => {
    found.push(...facts);
    return facts.length > 0 && facts.every((fact) => !usable(fact));
  };
  if (subject.topic === "comparison") {
    if (blank) return null;
    const about = bundle.facts.filter(
      (fact) => fact.kind === "COUNT_COMPARISON" && (subject.metrics === null || subject.metrics.includes(fact.metric)),
    );
    if (
      !take(about) ||
      !about.some((fact) => context.cited.includes(fact)) ||
      (subject.metrics ?? []).some((metric) => !from.some((fact) => fact.kind === "COUNT_COMPARISON" && fact.metric === metric))
    )
      return null;
    return found;
  }
  const changing = subject.topic === "change";
  const names =
    subject.metrics ??
    (changing
      ? missingCounts(context)
          .filter((fact) => fact.metric.startsWith("period_change.") && fact.metric !== "period_change.followers")
          .map((fact) => fact.metric.slice(14))
      : null);
  if (!names || names.length === 0) return null;
  // "Changes were not recorded" speaks of all of them.
  if (changing && !subject.metrics && bundle.facts.some((fact) => fact.kind === "PERIOD_CHANGE")) return null;
  for (const metric of names) {
    if (subject.topic === "speed" || subject.topic === "both") {
      if (
        blank ||
        isPeriod(context) ||
        !level(context, metric) ||
        bundle.facts.some((fact) => fact.kind === "SPEED" && fact.metric === metric)
      )
        return null;
      found.push({ status: NO_PACE, metric });
    } else if (metric === "rate") {
      if (changing || blank) return null;
      // A bundle without a fact about the rate still shows that its impressions are missing.
      const rates = bundle.facts.some((fact) => RATES.has(fact.kind))
        ? from.filter((fact) => RATES.has(fact.kind))
        : bundle.facts
            .filter((fact) => fact.kind === "MISSING" && fact.metric === "impressions")
            .map((fact) => ({ ...fact, status: `DENOMINATOR_${fact.status}` }));
      if (!take(rates)) return null;
    } else if (metric === "followers" && !changing) {
      // One reading may exist when the change is unknown, so only a period without any reading leaves followers unavailable.
      const none = from.filter(
        (fact) =>
          fact.kind === "MISSING" && fact.metric === "period_change.followers" && /^NO_(?:EXACT_)?OBSERVATION$/.test(fact.status),
      );
      if (blank || !take(none)) return null;
    } else {
      if (!changing && level(context, metric)) return null;
      if (
        !take(
          from.filter(
            (fact) =>
              fact.kind === "MISSING" &&
              (changing
                ? fact.metric === `period_change.${metric}`
                : fact.metric === metric || fact.metric === `period_total.${metric}`),
          ),
        )
      )
        return null;
    }
  }
  if (!subject.metrics && !context.cited.some((fact) => fact.kind === "MISSING" && fact.metric.startsWith("period_change.")))
    return null;
  return blank && found.some((fact) => NOT_A_BLANK.has(fact.status)) ? null : found;
}

// --- Why a value is missing ---------------------------------------------------------------------

const REASONS: Array<[RegExp, RegExp]> = [
  [
    /^BASELINE_INSUFFICIENT$/,
    /^(?:there (?:are|were) )?(?:too few|not enough) (?:(?:earlier|other|previous) )*posts to compare(?: with)?$/,
  ],
  [
    /^BASELINE_INSUFFICIENT$/,
    /^(?:there (?:are|were) )?(?:too few|not enough) (?:(?:earlier|other|previous) )*(?:comparable|compared) (?:earlier )?posts$/,
  ],
  [
    /^BASELINE_INSUFFICIENT$/,
    /^(?:the )?(?:comparison )?baseline (?:is|was) insufficient$|^there is not enough (?:baseline|comparison) data$/,
  ],
  [
    /^BASELINE_ZERO$/,
    /^the (?:median|baseline|typical value)(?: of (?:the )?(?:earlier|other|compared) posts)? (?:is|was) zero$/,
  ],
  [/^UNAVAILABLE$/, /^(?:there is no baseline|the baseline (?:is|was) unavailable)$/],
  [
    /^NO_POST_HAS_A_COMPARABLE_START_AND_END$/,
    rx(
      String.raw`^(?:no post (?:has|had)|(?:the )?posts (?:lack|lacked|had no|did not have|do not have)|there (?:are` +
        String.raw`|were) no) (?:a )?comparable start and end(?: (?:counts?|readings?|values?))?$`,
    ),
  ],
  [/^NO_OBSERVATION$/, /^there (?:is|was) no (?:observation|reading)$|^no observation was recorded$/],
  [
    /^DEFINITION_UNAVAILABLE$/,
    rx(
      String.raw`^(?:it|the rate|the measure|this measure) is not defined (?:for|on) this platform$|^they are not defined ` +
        String.raw`(?:for|on) this platform$`,
    ),
  ],
  [/^DEFINITION_UNAVAILABLE$/, /^(?:its|the) definition is unavailable(?: for this platform)?$/],
  [
    /^APPROXIMATE$/,
    /^the (?:stored |latest )?(?:value|count) is (?:only )?approximate$|^only an approximate (?:value|count) is stored$/,
  ],
  [/^NOT_RETURNED$/, /^the latest reading (?:has|holds) no value(?: for (?:it|them|this measure))?$/],
  [/^ZERO_DENOMINATOR$/, /^(?:the )?<\d+~?>(?: count)? (?:is|are|was|were) zero$|^there were zero <\d+>$/],
];
/** Marks back to words, so two texts can be compared whichever lists they were read into. */
const spell = (text: string, lists: string[][]): string =>
  text.replace(/<(\d+)(~?)>/g, (_, at: string, one: string) => `${lists[Number(at)]!.join("+")}${one}`);
function reasonFits(raw: string, gap: Gap, context: Context): boolean {
  const text = raw.trim(),
    { platform } = context.bundle,
    { status } = gap;
  const given = fold(gapReason(gap, platform), callsRepliesComments(platform));
  if (spell(text, context.lists) === spell(given.text, given.lists)) return true;
  if (gap.metric.endsWith("followers") && /^NO_(?:EXACT_)?OBSERVATION$/.test(status))
    return status === "NO_OBSERVATION" && /^no reading was recorded (?:in|within|during) the period$/.test(text);
  if (REASONS.some(([code, form]) => code.test(status) && form.test(text))) return partsNamed(text, status, context);
  // A missing part: the reason must name that part, and any other part it names must be missing too.
  const part = /^(?:COMPONENT_(LIKES|REPLIES|REPOSTS)|(DENOMINATOR))_([A-Z_]+)$/.exec(status);
  if (!part) return false;
  const metric = part[2] ? "impressions" : part[1]!.toLowerCase(),
    approximate = part[3] === "APPROXIMATE";
  const form = rx(
    String.raw`^(?:(?:the )?<(\d+)~?>(?: counts?)? (?:is|are|was|were) (.+)|(?:the )?(missing|absent) <(\d+)~?>(?: ` +
      String.raw`counts?)?|no <(\d+)> were (recorded|returned))$`,
  ).exec(text);
  if (!form) return false;
  const named = context.lists[Number(form[1] ?? form[4] ?? form[5])]!,
    says = form[2] ?? form[3] ?? `not ${form[6]!}`;
  if (!named.includes(metric)) return false;
  if (approximate) return named.length === 1 && /^(?:only )?approximate$/.test(says);
  // An older count is stored, so "not recorded" would be untrue; only the newest reading lacks it.
  return (
    /^(?:not (?:recorded|returned|reported|provided|available)|missing|absent|unavailable)$/.test(says) &&
    /^(?:NOT_RETURNED|NO_OBSERVATION)$/.test(part[3]!) &&
    named.every(
      (other) =>
        !level(context, other) &&
        context.bundle.facts.some((fact) => fact.kind === "MISSING" && fact.metric === other && !NOT_A_BLANK.has(fact.status)),
    )
  );
}
/** A reason that names a measure names exactly the one its status names. */
function partsNamed(text: string, status: string, context: Context): boolean {
  const named = [...text.matchAll(/<(\d+)~?>/g)].flatMap((found) => context.lists[Number(found[1])]!);
  const part =
    /^COMPONENT_(LIKES|REPLIES|REPOSTS)_/.exec(status)?.[1]?.toLowerCase() ??
    (/^(?:DENOMINATOR_|ZERO_DENOMINATOR)/.test(status) ? "impressions" : null);
  return named.length === 0 || (named.length === 1 && named[0] === part);
}

// --- Forms --------------------------------------------------------------------------------------

const MEDIAN =
  `(?:(?:the|their|its|a) )?(?:(?:comparison|respective|typical|usual) )*(?:medians?|baselines?)(?: (?:of` +
  `|for|from) ${POSTS})?|(?:(?:the|their|its) )?(?:typical|usual) (?:level|value)(?: (?:of|for|from) ` +
  `${POSTS})?|(?:the )?(?:typical|usual|median) (?:(?:earlier|previous) )?post|usual|typical`;
const BLANK = "(?:not (?:recorded|returned)|missing|absent)",
  UNAVAILABLE = "(?:unavailable|not available)";
const ABSENT = rx(`^(.+?) ${BE} ${ALSO}(${BLANK}|${UNAVAILABLE})(, not zero|, and not zero| rather than zero)?$`);
const CANNOT = rx(
  String.raw`^(.+?) (?:cannot|could not|can not) be (calculated|measured|compared|assessed|judged|shown|made|interpreted)` +
    String.raw`(?: (?:with|to|against) (.+)| from this record)?$`,
);
const MOVES: Array<[RegExp, Direction[], "move" | "turn"]> = [
  [
    rx(`^(.+?) (?:grew|rose|increased|climbed|went up|${BE} ${ALSO}(?:up|rising|growing|increasing|climbing|moving upward))$`),
    ["UP"],
    "move",
  ],
  [
    rx(
      `^(.+?) (?:fell|dropped|decreased|declined|went down|${BE} ${ALSO}(?:down|falling|dropping|decreasing` +
        `|declining|moving downward))$`,
    ),
    ["DOWN"],
    "move",
  ],
  [
    rx(`^(.+?) (?:did not (?:change|move)|held steady|stayed (?:flat|steady|the same)|${BE} ${ALSO}(?:flat|steady|unchanged))$`),
    ["FLAT"],
    "move",
  ],
  [
    rx(`^(.+?) (?:did not (?:grow|rise|increase)|${BE} not (?:still )?(?:up|rising|growing|increasing))$`),
    ["DOWN", "FLAT"],
    "move",
  ],
  [
    rx(`^(.+?) (?:did not (?:fall|drop|decrease|decline)|${BE} not (?:down|falling|dropping|decreasing|declining))$`),
    ["UP", "FLAT"],
    "move",
  ],
  [rx(`^(.+?) (?:slowed|slowed down|${BE} ${ALSO}slowing)$`), ["DOWN"], "turn"],
  [rx(`^(.+?) (?:sped up|accelerated|picked up|${BE} ${ALSO}(?:speeding up|accelerating))$`), ["UP"], "turn"],
  [/^(.+?) (?:point|points|pointed) upward$/, ["UP"], "move"],
  [/^(.+?) (?:point|points|pointed) downward$/, ["DOWN"], "move"],
];
const COMPARE: Array<[RegExp, Direction[]]> = [
  [rx(`^(.+?) (?:${BE} ${ALSO}(?:above|higher than)|stand above|stood above|exceeded) (${MEDIAN}|it|them)$`), ["UP"]],
  [rx(`^(.+?) (?:${BE} ${ALSO}(?:below|lower than)|stand below|stood below) (${MEDIAN}|it|them)$`), ["DOWN"]],
  [rx(`^(.+?) (?:${ALSO}(?:match|matched|matches|equalled)|${BE} ${ALSO}(?:at|equal to)) (${MEDIAN}|it|them)$`), ["FLAT"]],
  [rx(`^(.+?) (?:${BE} not (?:above|higher than)) (${MEDIAN})$`), ["DOWN", "FLAT"]],
  [rx(`^(.+?) (?:${BE} not (?:below|lower than)) (${MEDIAN})$`), ["UP", "FLAT"]],
];
const FEW_TO_COMPARE = rx(
  `^(?:there (?:is|are|was|were) )?(?:too few|not enough|insufficient) (?:(?:${POSTS}|(?:baseline|comparison` +
    `|earlier) data)(?: exist| are available)?) to (?:compare|judge|assess|tell whether|tell how) (?:the ` +
    `|this post's )?${N}(?: with| against(?: usual ${N})?| with usual ${N}| performed above or below (?:your` +
    `|the) usual level)?$`,
);
const HARMLESS: RegExp[] = [
  /^(?:the|this) (?:post|account|period) (?:was|is) (?:tracked|recorded|observed|measured)$/,
  /^(?:this|the) report rests on the cited facts$/,
  /^(?:the )?(?:facts|counts|readings|measurements) are (?:stored|self reported)$/,
  /^(?:there is )?(?:a|the)(?: latest)?(?: stored)? reading(?: is stored| to start from)?$/,
];

const no = (): Proof => ({ ...PROVEN, ok: false });
const proof = (ok: boolean, subject: Subject | null, extra: Partial<Proof> = {}): Proof => ({ ...PROVEN, ok, subject, ...extra });

/** One clause without connecting words. `before` is the clause it may lean on for "it" or for its subject. */
function proveClause(raw: string, context: Context, before: Proof | null): Proof | null {
  let clause = raw.trim();
  if (HARMLESS.some((form) => form.test(clause))) return proof(true, null);
  // "Comparable start and end counts were not recorded for changes in likes" says that the changes are missing.
  clause = clause.replace(
    /^(?:comparable )?start and end (?:counts|readings|measurements) ((?:was|were) .+?) for (?:period )?changes in (<\d+>)$/,
    "changes in $2 $1",
  );
  const limit = proveKnownLimit(clause, context);
  if (limit) return proof(true, null);
  let both = false;
  clause = clause.replace(/,? both in (?:total|count) and in (?:pace|speed)$/, () => {
    both = true;
    return "";
  });
  // "rising ... for likes and replies": the measures come last.
  const bind = rx(`^(.+) (?:across|for) (?:the )?${N}$`).exec(clause);
  const { text, flags } = trimTails(clause);
  const subjectOf = (part: string): Subject | null => {
    const subject = part === "" ? (before?.subject ?? null) : readSubject(part, context);
    // "Likes grew, while their pace fell": the pace of the measures named before.
    if (subject && !subject.metrics && /^(?:their|its) /.test(part) && before?.subject) subject.metrics = before.subject.metrics;
    // "They" and "those measures" mean the ones just named in the same sentence, or nothing that can be checked.
    if (subject?.these && !subject.metrics) {
      if (!before?.subject?.metrics) return null;
      subject.metrics = before.subject.metrics;
    }
    return subject ? { ...subject, ...flags, topic: both && subject.topic === "count" ? "both" : subject.topic } : null;
  };
  const read = (source: string, own: Partial<Subject>): Proof | null => {
    const subject = (part: string) => {
      const found = subjectOf(part);
      return found && !(own.metrics && found.metrics) ? { ...found, ...own } : null;
    };
    for (const [form, directions, kind] of MOVES) {
      const found = form.exec(source),
        about = found && subject(found[1]!);
      if (about)
        return proof(kind === "turn" ? turned(about, directions[0]!, context) : moved(about, directions, context), about);
    }
    for (const [form, directions] of COMPARE) {
      const found = form.exec(source),
        about = found && subject(found[1]!);
      if (about)
        return proof(
          (!/^(?:it|them)$/.test(found[2]!) || before?.compared === true) && comparedAs(about, directions, context),
          about,
          { compared: true },
        );
    }
    let found = rx(`^(.+?) ${BE} (?:also |each |all |both )*(not )?(?:at )?zero$`).exec(source);
    let about = found && subject(found[1]!);
    if (found && about) return proof(zero(about, found[2] !== undefined, context), about);
    found = ABSENT.exec(source);
    about = found && subject(found[1]!);
    if (found && about) {
      const blank = rx(`^${BLANK}$`).test(found[2]!),
        gaps = absent(about, blank, context);
      return proof(
        gaps !== null &&
          (found[3] === undefined ||
            (about.topic === "count" && !about.metrics?.includes("rate") && gaps.every((gap) => !NOT_A_BLANK.has(gap.status)))),
        about,
        { gaps },
      );
    }
    found = rx(`^(.+?) (?:(?:has|have) been|${BE}) ${ALSO}(?:recorded|stored|available|measured|tracked)$`).exec(source);
    about = found && subject(found[1]!);
    if (found && about) return proof(recorded(about, context), about);
    found =
      rx(
        `^(.+?) (?:have|had|has|${BE} (?:marked as )?having) (?:an? )?insufficient baselines?( for (?:both ` +
          `)?(?:counts|totals) and (?:pace|speeds?))?$`,
      ).exec(source) ??
      rx(`^(.+?) ${BE} insufficient$`).exec(
        source.replace(/ (?:for|to) (?:judg|assess|compar)\w* (.+)$/, (all: string, open: string) =>
          within(open, OPEN_WORDS) ? "" : all,
        ),
      );
    about = found && subject(found[1]!);
    if (found && about) {
      const gaps = absent({ ...about, topic: "comparison" }, false, context);
      return proof(
        gaps !== null &&
          gaps.every((gap) => gap.status === "BASELINE_INSUFFICIENT") &&
          (found[2] === undefined ||
            context.bundle.facts.every((fact) => fact.kind !== "SPEED_COMPARISON" || fact.status === "BASELINE_INSUFFICIENT")),
        about,
        { gaps },
      );
    }
    return null;
  };
  const direct = read(text, {});
  if (direct) return direct;
  if (bind) {
    const late = trimTails(bind[1]!),
      found = read(late.text, { ...late.flags, metrics: context.lists[Number(bind[2])]! });
    if (found && found.subject) return found;
  }

  let found = CANNOT.exec(text);
  let about = found && (/^(?:the|this) post$/.test(found[1]!) ? readSubject("comparisons", context) : subjectOf(found[1]!));
  if (found && about) {
    const against = found[3] === undefined ? null : rx(`^(?:${POSTS}|usual ${N}|usual performance)$`).exec(found[3]);
    if (
      found[3] !== undefined &&
      (against === null || (against[1] !== undefined && context.lists[Number(against[1])]!.join() !== about.metrics?.join()))
    )
      return no();
    const gaps = absent(
      /^(?:compared|assessed|judged)$/.test(found[2]!) ? { ...about, topic: "comparison" } : about,
      false,
      context,
    );
    return proof(gaps !== null, about, { gaps });
  }
  found = FEW_TO_COMPARE.exec(text);
  if (found) {
    const usual = found[2] ?? found[3];
    if (usual !== undefined && context.lists[Number(usual)]!.join() !== context.lists[Number(found[1])]!.join()) return no();
    about = readSubject(`<${found[1]!}>`, context)!;
    const gaps = absent({ ...about, topic: "comparison" }, false, context);
    return proof(gaps !== null && gaps.every((gap) => gap.status === "BASELINE_INSUFFICIENT"), about, { gaps });
  }
  found = rx(
    `^(?:there (?:is|was|are|were) )?no (recorded )?(?:${N})(?: (?:to show|was calculated|(?:was|were) (?:recorded|returned)))?$`,
  ).exec(text);
  if (found) {
    about = readSubject(`<${found[2]!}>`, context)!;
    const isRate = about.metrics!.length === 1 && about.metrics![0] === "rate";
    if (!isRate && !/(?:recorded|returned)/.test(text)) return no();
    const gaps = absent(about, !isRate, context);
    return proof(gaps !== null, about, { gaps });
  }
  found = rx(`^(?:there (?:was|were) zero ${N}|(?:the|this) (?:post|account) had zero ${N}|zero ${N} were recorded)$`).exec(text);
  if (found) {
    about = readSubject(`<${found[1] ?? found[2] ?? found[3]}>`, context)!;
    return proof(zero(about, false, context, true), about);
  }
  // The post or account as the subject. "The post recorded replies" would mislead when there were none.
  const agent = isPeriod(context) ? "account" : "post";
  found = rx(
    `^(?:the|this) (?:included |tracked )?${agent} (?:also )?(?:has |had )?(?:also )?(?:recorded |lifetime ` +
      `|a |an |the )*(?:${COUNT} (?:of|for) )?<(\\d+)~?>(?: (?:counts?|totals?))?(?: recorded)?$`,
  ).exec(text);
  if (found && /\brecorded\b/.test(text)) {
    about = { ...readSubject(`<${found[1]!}>`, context)!, ...flags };
    return proof(
      recorded(about, context) && about.metrics!.every((metric) => metric === "rate" || amount(level(context, metric)!) > 0),
      about,
    );
  }
  found = rx(`^the (?:recorded )?measures include (?:the |an? )?${N}$`).exec(text);
  if (found) {
    about = readSubject(`<${found[1]!}>`, context)!;
    return proof(recorded(about, context), about);
  }
  found = rx(`^(?:the|this) post (?:has|had) no recorded ${N}$`).exec(text);
  if (found) {
    about = readSubject(`<${found[1]!}>`, context)!;
    return proof(
      about.metrics!.every((metric) => {
        const one = { ...about!, metrics: [metric] };
        return absent(one, true, context) !== null || zero(one, false, context, true);
      }),
      about,
    );
  }
  found = rx(`^${N} (?:each |all )?(?:had|have|has) a (?:recorded|stored) (?:total|count)$`).exec(text);
  if (found) {
    about = readSubject(`<${found[1]!}>`, context)!;
    return proof(recorded(about, context), about);
  }
  found = rx(`^only ${N} (?:was|were) recorded$`).exec(text);
  if (found) {
    about = readSubject(`<${found[1]!}>`, context)!;
    return proof(
      recorded(about, context) &&
        levelsOf(context).every((fact) => fact.metric === "core_engagements" || about!.metrics!.includes(fact.metric)) &&
        !context.bundle.facts.some((fact) => fact.kind === "FOLLOWER_CHANGE"),
      about,
    );
  }
  found = rx(
    `^(?:the |an? )?(?:recorded )?<(\\d+)> (?:is|was|are|were) (?:based on|calculated from|built from|the ` +
      `ratio of) <(\\d+)>(?: (?:relative to|and|to|per) <(\\d+)>)?$`,
  ).exec(text);
  if (found) {
    about = readSubject(`<${found[1]!}>`, context)!;
    return proof(
      about.metrics!.join() === "rate" &&
        [...context.lists[Number(found[2])]!, ...(found[3] === undefined ? [] : context.lists[Number(found[3])]!)].every(
          (metric) => ["core_engagements", "impressions", "rate"].includes(metric),
        ) &&
        recorded(about, context),
      about,
    );
  }
  // What a period total is, and what it leaves out.
  if (
    rx(
      `^(?:these|they|(?:the |these )?(?:recorded |reported |period )*totals) (?:are|describe|show) (?:the ` +
        `)?lifetime (?:counts?|totals?|activity)(?: (?:for|on|of) (?:the )?(?:included )?posts?(?: published ` +
        `(?:in|during) the period)?)?(?:, (?:and )?not (?:(?:counts of )?changes?|(?:amounts|counts) (?:gained` +
        `|added)) (?:during|in|over|across) (?:it|the period))?(?:, so they do not show (?:how much each measure ` +
        `changed|changes) (?:during|in|over) (?:it|the period))?$`,
    ).test(clause)
  )
    return proof(
      context.cited.some((fact) => fact.kind === "PERIOD_TOTAL" && fact.status === "AVAILABLE"),
      null,
    );
  if (/^(?:they|these) cover only the (?:recorded|tracked|included|comparable) posts?$/.test(text))
    return proof(leftOut("changes", context), null);
  if (
    rx(
      String.raw`^(?:some|other) posts (?:are|were) (?:left out|excluded)(?: (?:of|from) (?:the |these )?(?:totals?` +
        String.raw`|changes?|period changes?|figures|period change readings)(?: in <\d+>)?(?: and (?:the )?<\d+>)?)?(?:, ` +
        String.raw`so (?:they|these measurements|the figures|these figures) do not cover every post)?$`,
    ).test(clause)
  )
    return proof(leftOut(clause, context), null);
  if (/^other posts left out$/.test(text)) return proof(leftOut("", context), null);
  return null;
}
function leftOut(text: string, context: Context): boolean {
  const kinds: FactKind[] = /totals?/.test(text)
    ? ["PERIOD_TOTAL"]
    : /change/.test(text)
      ? ["PERIOD_CHANGE"]
      : ["PERIOD_TOTAL", "PERIOD_CHANGE", "PERIOD_ENGAGEMENT_RATE"];
  const named = [...text.matchAll(/<(\d+)>/g)].flatMap((found) => context.lists[Number(found[1])]!);
  const lacks = (test: (fact: EvidenceFact) => boolean) =>
    context.cited.some((fact) => test(fact) && fact.status === "AVAILABLE" && Number(fact.values.postsLeftOut ?? 0) > 0);
  return named.length === 0
    ? lacks((fact) => kinds.includes(fact.kind))
    : named.every((metric) =>
        lacks((fact) => (metric === "rate" ? RATES.has(fact.kind) : kinds.includes(fact.kind) && fact.metric === metric)),
      ) && lacks((fact) => kinds.includes(fact.kind));
}

const CONNECT =
  /, (?:and|but|while|whereas|although|though|yet) | (?:and|but|while|whereas|although|though) |, with (?=<|the |other )|; |, /g;
/** At most this many joins are read in one sentence; a longer chain is refused, which also bounds the work. */
const MAX_JOINS = 8;

function proveBecause(sentence: string, context: Context): Proof | null {
  const found = /^(.+?),? (?:because|since|due to|owing to|because of) (.+)$/.exec(sentence) ?? null;
  const front = /^(?:because|since) (.+), (.+)$/.exec(sentence);
  // "Impressions were not recorded, so there is no engagement rate."
  const so = /^(.+), so (.+)$/.exec(sentence);
  const [effect, reason] = front ? [front[2]!, front[1]!] : found ? [found[1]!, found[2]!] : so ? [so[2]!, so[1]!] : [null, null];
  if (effect === null || reason === null) return null;
  const said = proveClause(effect, context, null);
  // Without a fact about the rate itself, missing impressions still explain it.
  if (said?.gaps && said.ok)
    return proof(
      said.gaps.every((gap) => reasonFits(reason, gap, context)),
      said.subject,
      { gaps: said.gaps },
    );
  return no();
}

/** One sentence: a clause, a reason, or clauses joined by plain connecting words, each proven alone. */
function proveSentence(sentence: string, context: Context): boolean {
  const because = proveBecause(sentence, context);
  if (because?.ok) return true;
  if (/^(?:although|while|though) /.test(sentence)) sentence = sentence.replace(/^\w+ /, "");
  const joins = [...sentence.matchAll(CONNECT)];
  if (joins.length > MAX_JOINS) return false;
  const starts = [0, ...joins.map((join) => join.index + join[0].length)],
    ends = [...joins.map((join) => join.index), sentence.length];
  // Longest clause first; what follows must be proven too.
  const walk = (at: number, before: Proof | null, sofar: number): boolean => {
    if (at === starts.length) return true;
    if (sofar > 6) return false;
    for (let end = ends.length - 1; end >= at; end -= 1) {
      let clause = sentence.slice(starts[at], ends[end]);
      if (at > 0 && joins[at - 1]![0].startsWith(", with"))
        clause = clause.replace(
          rx(
            String.raw`^(.+?) (rising|falling|growing|declining|increasing|decreasing|dropping|climbing|moving upward|moving ` +
              String.raw`downward|below|above|matching)\b`,
          ),
          (_, who: string, verb: string) => `${who} ${verb === "matching" ? "matched" : `were ${verb}`}`,
        );
      // A part may give its own reason, but only beside "while": after "and" the reason could be read as one for both.
      const apart = [joins[at - 1], joins[end]].every((join) => join === undefined || /while|whereas|;/.test(join[0]));
      const because = apart && clause.includes(" because ") ? proveBecause(clause, context) : null;
      const read =
        (because?.ok ? because : null) ??
        proveClause(clause, context, before) ??
        (at > 0 && before?.subject
          ? (proveClause(` ${clause}`, context, before) ?? proveLeaning(clause, context, before))
          : null);
      if (read?.ok && walk(end + 1, read.subject ? read : before, sofar + 1)) return true;
    }
    return false;
  };
  return walk(0, null, 0);
}
/** "Likes grew and stand above the median": the second part borrows the subject of the first. */
function proveLeaning(clause: string, context: Context, before: Proof): Proof | null {
  const { subject } = before;
  if (!subject?.metrics || !/^(?:grew|rose|fell|were|are|was|is|stand|stood|match|matched|did|held|stayed|slowed)\b/.test(clause))
    return null;
  const at = context.lists.findIndex((list) => list === subject.metrics);
  return at < 0 ? null : proveClause(`<${at}> ${clause}`, context, before);
}

// --- What the data cannot show --------------------------------------------------------------------

const DATA =
  "(?:(?:the|these|this|recorded|available|self reported) )*(?:data|measurements?|counts|figures|numbers" +
  "|readings|record|facts|comparisons?|totals)";
const UNABLE =
  "(?:do not|does not|cannot|can not)(?: independently)? (?:show|establish|prove|identify|explain|tell" +
  "|say|determine|confirm|reveal|indicate)";
const RESULT =
  "(?:(?:the|these|this|those|any|recorded|measured) )*(?:results?|counts|totals|changes?|figures|values" +
  "|rate|measurements)(?: or rate)?";
/**
 * Things every post has. They may be named in a guess or varied in an experiment. A picture, a link or a question may
 * not be there at all, so a guess never names one. The time of posting is stored; the others are not.
 */
const OF_POST = "(?:(?:the|its|this post's|the post's) )?",
  TIME = `${OF_POST}(?:time of (?:posting|publishing|day)|(?:posting|publishing) (?:time|day)|timing)`;
const CONTENT = `${OF_POST}(?:topic|subject|format|length|opening line|opening|wording|style|tone|structure)(?: of the post)?`,
  CHOICE = `(?:${TIME}|${CONTENT})`;
const WHY = `(?:the |a |any )?(?:cause|causes|reason|reasons)(?: (?:of|for|behind) ${RESULT})?`;

/** Asks how something compares. The list holds no claim, so any order of these words stays a question. */
const OPEN_WORDS = wordsOf(
  "whether how the this that these its your account's post post's posts result results count counts total " +
    "totals rate rates pace speed speeds performance measures and or is are was were performed did compare " +
    "compares with to against usual typical strong weak above below level other earlier median for of",
);
function proveOpen(open: string, context: Context): boolean {
  if (
    rx(
      `^(?:what caused ${RESULT}|${WHY}|why (?:the|this) (?:post|account) (?:performed|did) (?:as it did|what ` +
        `it did|this way)|why ${RESULT} (?:happened|occurred|came about))$`,
    ).test(open)
  )
    return true;
  const found = /^(?:why|whether|that) (.+?)(?: because of (.+))?$/.exec(open);
  if (found && (found[2] === undefined || rx(`^${CHOICE}$`).test(found[2])) && (found[2] !== undefined || open.startsWith("why")))
    return proveClause(found[1]!, context, null)?.ok === true;
  const shift = rx(
    `^(?:what caused|${WHY.replace(/\(\?: \(\?:of.*$/, "")}(?: (?:of|for|behind))?) the (rise|increase|growth` +
      `|fall|drop|decrease|decline) in ${N}$`,
  ).exec(open);
  if (shift)
    return moved(
      readSubject(`<${shift[2]!}>`, context)!,
      [/^(?:rise|increase|growth)$/.test(shift[1]!) ? "UP" : "DOWN"],
      context,
    );
  // An open comparison is only open when none is available.
  if (
    /^(?:whether|how) /.test(open) &&
    within(open, OPEN_WORDS) &&
    /\b(?:compares?|compared|usual|typical|above|below)\b/.test(open)
  )
    return !context.bundle.facts.some((fact) => fact.kind.endsWith("COMPARISON") && fact.status === "AVAILABLE");
  if (/^how (?:quickly|fast) (?:the )?counts (?:changed|grew|moved)$/.test(open))
    return !context.bundle.facts.some((fact) => fact.kind === "SPEED");
  return false;
}
/** What counts entered by hand can never show, in a few fixed forms. They are true of every report or checked here. */
function proveKnownLimit(sentence: string, context: Context): boolean {
  const unable = rx(`^${DATA} ${UNABLE} (.+)$`).exec(sentence);
  if (unable) return proveOpen(unable[1]!, context);
  const provide = rx(
    `^${DATA} (?:do not|does not|cannot) provide (?:a sufficient|an adequate|enough of a) baseline(?: (?:for` +
      `|to) (?:judg|assess|compar)\\w* (.+))?$`,
  ).exec(sentence);
  if (provide)
    return (
      (provide[1] === undefined || within(provide[1], OPEN_WORDS)) &&
      absent(readSubject("comparisons", context)!, false, { ...context, cited: context.bundle.facts })?.every(
        (gap) => gap.status === "BASELINE_INSUFFICIENT",
      ) === true
    );
  const source = rx(
    `^(?:${DATA}|they) (?:are|is|were|was) (self reported|entered by hand)(?:,? (?:and|so)(?: they| it)? ` +
      `(?:cannot be|have not been|are not|were not) (?:independently )?(?:verified|confirmed)(?: here)?)?$`,
  ).exec(sentence);
  // Imported counts were not typed in.
  if (source) return source[1] === "self reported" || context.bundle.sources.every((item) => item.sourceKind === "MANUAL");
  if (
    rx(`^because ${DATA} (?:are|is) self reported, they cannot be (?:independently )?(?:verified|confirmed)(?: here)?$`).test(
      sentence,
    )
  )
    return true;
  if (
    rx(`^(?:${WHY}|what caused ${RESULT}) (?:is|are|was|were) (?:unknown|not known|not measured|not recorded)$`).test(sentence) ||
    rx(
      String.raw`^(?:a|the) cause cannot be (?:identified|established|determined|shown)(?: (?:because|as) only counts ` +
        String.raw`(?:were|are) recorded)?$`,
    ).test(sentence)
  )
    return true;
  if (
    rx(`^(?:the )?(?:effect|role) of ${CHOICE} (?:is|was) not (?:measured|tested|known)$`).test(sentence) ||
    rx(`^${CONTENT} (?:is|was) not measured$`).test(sentence)
  )
    return true;
  if (/^a missing (?:value|count) is not (?:the same as )?(?:a )?zero$/.test(sentence)) return true;
  const credited = /^changes? in <(\d+)> cannot be (?:credited|attributed) to (?:a|one|any) post$/.exec(sentence);
  if (credited) return isPeriod(context) && context.lists[Number(credited[1])]!.join() === "followers";
  if (
    rx(
      `^${DATA} (?:was|were) (?:last )?observed before the (?:stated |selected )?period ended(?:, so they ` +
        `do not cover (?:it|its full span|the full period|all of it))?$`,
    ).test(sentence)
  ) {
    const { subject, latestObservedAt } = context.bundle;
    return (
      subject.type === "account_period" &&
      latestObservedAt !== null &&
      Date.parse(latestObservedAt) < Date.parse(`${subject.to}T23:59:59.999Z`)
    );
  }
  return false;
}
function proveLimit(sentence: string, context: Context): boolean {
  if (proveSentence(sentence, context)) return true;
  // Two limits in one sentence, each of them whole. "So" draws a conclusion, which may only be another limit.
  for (const join of sentence.matchAll(/,? and |, so |; /g)) {
    const left = sentence.slice(0, join.index),
      right = sentence.slice(join.index + join[0].length).replace(/^(?:they|it) /, "the data ");
    if (
      !/,? and |, so |; /.test(left) &&
      proveLimit(left, context) &&
      (join[0] === ", so " ? proveKnownLimit(right, context) : proveLimit(right, context))
    )
      return true;
  }
  return false;
}

// --- Guesses and experiments ----------------------------------------------------------------------

/** A guess: something the writer chose, that may have played a part in something the facts show. */
function proveGuess(sentence: string, context: Context): boolean {
  const target = (text: string, directions: Direction[] | null): boolean => {
    if (rx(`^(?:${RESULT}|(?:the |this )?(?:result|difference|comparison))$`).test(text)) return directions === null;
    const subject = readSubject(text.replace(/^the (?:growth|rise|fall|drop|difference) in /, ""), context);
    // A change in followers cannot be credited to anything about the posts.
    if (!subject || subject.topic === "comparison" || subject.metrics?.includes("followers")) return false;
    if (/^the (?:growth|rise) in /.test(text)) return moved(subject, ["UP"], context);
    if (/^the (?:fall|drop) in /.test(text)) return moved(subject, ["DOWN"], context);
    // "Affected likes" gives no direction, so any measured fact about likes is enough.
    return directions === null
      ? each(subject, context, (metric, from) =>
          from.cited.some((fact) => usable(fact) && (metric === "rate" ? RATES.has(fact.kind) : fact.metric === metric)),
        )
      : isPeriod(context)
        ? moved(subject, directions, context)
        : comparedAs(subject, directions, context);
  };
  let found = rx(
    `^${CHOICE} (?:may|might|could)(?: also)? (?:have (?:played a part|mattered|made a difference)|be a ` +
      `factor|matter)(?: (?:in|for) (.+))?$`,
  ).exec(sentence);
  if (found) return found[1] === undefined || target(found[1], null);
  found = rx(
    `^${CHOICE} (?:may|might|could)(?: also)? (?:have )?(affected?|influenced?|shaped?|helped?|limited?` +
      `|held back|contribute(?:d)? to|explain|be (?:linked|related) to|be (?:one |a )?(?:possible )?(?:reason` +
      `|explanation) for) (.+)$`,
  ).exec(sentence);
  if (found) {
    if (/^(?:help|contribute)/.test(found[1]!)) return target(found[2]!, ["UP"]);
    if (/^(?:limit|held)/.test(found[1]!)) return target(found[2]!, ["DOWN"]);
    const why = /^why (.+)$/.exec(found[2]!);
    return why ? proveClause(why[1]!, context, null)?.ok === true : target(found[2]!, null);
  }
  found = rx(`^(.+?),? (?:perhaps|possibly) because of ${CHOICE}$`).exec(sentence);
  return found !== null && proveClause(found[1]!, context, null)?.ok === true;
}

const PLAN =
  "another a an the this these those that its your same one only first next new second future later different " +
  "similar comparable or and of in on at to for with from post posts time times hour day days week weekday " +
  "morning afternoon evening over";
/** What may be changed. No measure, no result and no praise is in the list, and nothing a post may not have. */
const CHANGE_WORDS = wordsOf(
  `${PLAN} topic subject format length line lines opening closing wording style tone structure question ` +
    `timing call action end start shorter longer short long direct simple single clear keep kept rest everything ` +
    `else else's something thing change changing text posting publishing include includes including without ` +
    `ending but again period`,
);
const DATA_WORDS = wordsOf(
  `${PLAN} all each both more other earlier previous every measure measures count counts total totals ` +
    `reading readings data value values age ages matching consistent interval intervals period window reporting ` +
    `review start starting end ending alongside together after before publishing published again regular ` +
    `set comparison baseline median exact it them their result results basis when as well record recording ` +
    `against once is available check checks post's this pace speed changes change`,
);
const CHANGE_VERBS =
  "keep|change|shorten|lengthen|vary|try|test|use|repeat|reuse|add|end|open|start|write|ask|publish|post" +
  "|move|switch|swap|replace|put|include|remove|make|pick|choose|give";
const DATA_VERBS = "record|track|log|enter|note|collect|compare|review|keep recording|keep tracking|continue recording|measure";
const LOOK = "(?:check|see|review|compare|watch|note|learn|find out)(?: to see)? (?:whether|if|how)";
const LOOK_SUBJECT =
  "(?:(?:the|their|its|your) )*(?:<\\d+>|<\\d+~?> (?:counts?|pace|speeds?)|(?:pace|speed|counts?|changes)" +
  " (?:of|for|in) <\\d+>|they|it|counts|results|the results)";
const LOOK_VERB =
  "(?:differ|change|compare|above|below|higher|lower|higher or lower|above or below|rise|fall|grow|rising" +
  "|falling|growing|at|near|different|the same)";
const LOOK_FOR = rx(
  `^${LOOK_SUBJECT}(?: (?:is|are|were|was|come out))? ${LOOK_VERB}(?: than| with| from| to)?(?: ${MEDIAN})?(?: ` +
    `(?:this|the) post(?:'s)?| those of this post| this period| earlier posts)?${AGE}$`,
);

/** An aim is one of these, and never a result. */
const AIMED =
  "(?:(?:the|its|their|an?) )?(?:results|measures|counts|pace(?: of <\\d+>)?|changes?(?: in <\\d+>)?(?: " +
  "(?:in|during|over) the (?:next )?period)?|(?:(?:future|later|other) )?posts|<\\d+>)";
const AIMS: RegExp[] = [
  rx(
    `^(?:${AIMED}|they|it) can be (?:measured|compared|calculated)(?: (?:on the same basis|with (?:earlier` +
      `|later|other|future) posts|over the period|at the same age))?$`,
  ),
  rx(
    String.raw`^(?:(?:future|later|the|its) )*comparisons? (?:have|has) (?:an? )?(?:(?:more complete|complete|fuller` +
      String.raw`|larger|useful) )?baseline$`,
  ),
  /^(?:a|the) (?:comparison )?baseline is available(?: for <\d+>)?$/,
  /^the only difference is (?:that|the opening) line$/,
  /^<\d+> have a comparable baseline$/,
  /^(?:the )?changes in <\d+> have comparable readings$/,
];
/** The counts whose absence leaves the engagement rate out. Null when recording more would not give one. */
function rateNeeds(context: Context): string[] | null {
  const rate = context.bundle.facts.find((fact) => RATES.has(fact.kind));
  const parts = ["impressions", "likes", "replies", "reposts"],
    missing = missingCounts(context)
      .map((fact) => fact.metric.replace("period_total.", ""))
      .filter((metric) => parts.includes(metric));
  if (!rate || rate.status === "DEFINITION_UNAVAILABLE" || rate.status.endsWith("_DEFINITION_UNAVAILABLE")) return null;
  const part = /^(?:COMPONENT_(LIKES|REPLIES|REPOSTS)|DENOMINATOR)_/.exec(rate.status);
  if (part) return [...new Set([part[1]?.toLowerCase() ?? "impressions", ...missing])];
  return rate.status === "NO_POST_HAS_EXACT_COMPONENTS_AND_POSITIVE_IMPRESSIONS" && missing.length > 0 ? missing : null;
}
function proveAim(aim: string, steps: string, context: Context): boolean {
  if (!/^(?:the |an )?<\d+> can be calculated$/.test(aim))
    return AIMS.some((form) => form.test(aim)) && !(/\bcalculated$/.test(aim) && /<\d+>/.test(aim));
  const named = (text: string) => [...text.matchAll(/<(\d+)~?>/g)].flatMap((found) => context.lists[Number(found[1])]!);
  const needs = rateNeeds(context),
    recording = named(steps);
  return (
    named(aim).join() === "rate" &&
    needs !== null &&
    /^(?:record|track|log|enter|note|collect|add|keep recording) /.test(steps) &&
    needs.every((metric) => recording.includes(metric))
  );
}

const AHEAD = rx(
  String.raw`^(?:for|in|on|with) (?:an? |the |your )?(?:future|next|later|new|similar|future similar) (?:posts?` +
    String.raw`|period|reporting window|reporting period|week), `,
);
/** One experiment: steps that change or record something, a look at one measure, and an aim that is only about data. */
function proveExperiment(sentence: string, context: Context): boolean {
  // "This post" means nothing in a report about a period, nor "this period" in one about a post.
  if (isPeriod(context) ? /\b(?:this|the) post\b|\bmedian\b/.test(sentence) : /\bperiod\b/.test(sentence)) return false;
  let text = sentence.replace(AHEAD, "").replace(/^(?:next|then|also),? /, "");
  // "Likes fell, so change the opening line": the first part is a claim.
  const claim = /^(.+?), so (.+)$/.exec(text);
  if (claim && rx(`^(?:${CHANGE_VERBS}|${DATA_VERBS}) `).test(claim[2]!) && proveSentence(claim[1]!, context)) text = claim[2]!;
  const aim = /^(.+?),? so (?:that )?([^,]+)(, then .+)?$/.exec(text);
  if (aim) {
    if (!proveAim(aim[2]!, aim[1]!, context)) return false;
    text = `${aim[1]!}${aim[3] ?? ""}`;
  }
  text = text.replace(
    / to build (?:a|the) (?:(?:more complete|larger|fuller) )?baseline(?: for (?:comparisons?|counts|the counts|<\d+>))?$/,
    "",
  );
  const next = `(?:${CHANGE_VERBS}|${DATA_VERBS}|check|see|watch|learn|find out)`,
    noun = "(?:end|start|post|open) (?:counts?|readings?|values?|of|time|date|data)";
  const steps = text.split(
    rx(`(?:, then |, and then |; then |; |, and |, | and then | and | then )(?=(?!${noun}\\b)${next}\\b)`),
  );
  if (steps.length > MAX_JOINS) return false;
  return steps.every((step) => {
    const look = rx(`^${LOOK} (.+)$`).exec(step);
    if (look) return LOOK_FOR.test(look[1]!) && !(/\bhow </.test(step) && !/\b(?:compare|change|differ)\b/.test(look[1]!));
    const changes = rx(`^(?:${CHANGE_VERBS})(?: only)? (.+)$`).exec(step),
      data = rx(`^(?:${DATA_VERBS}|add|check|see|watch) (.+)$`).exec(step);
    return (
      (changes !== null && within(changes[1]!, CHANGE_WORDS) && !/<\d/.test(changes[1]!)) ||
      (data !== null && within(data[1]!, DATA_WORDS))
    );
  });
}

export type Section = "measured" | "hypothesis" | "suggestion" | "gap";
/** Whether every sentence of a text is a known form that the facts prove. A gap cites nothing, so it gets every fact. */
export function isProven(text: string, section: Section, citedFacts: readonly EvidenceFact[], bundle: EvidenceBundle): boolean {
  const folded = fold(text, callsRepliesComments(bundle.platform));
  const context: Context = { cited: citedFacts, bundle, lists: folded.lists };
  const sentences = folded.text
    .split(/[.!](?: |$)/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
  if (sentences.length === 0 || sentences.length > 6) return false;
  const prove = { measured: proveSentence, gap: proveLimit, hypothesis: proveGuess, suggestion: proveExperiment }[section];
  return sentences.every(
    (sentence) => prove(sentence, context) || (section === "suggestion" && proveSentence(sentence, context)),
  );
}
