import type { EvidenceBundle, EvidenceFact, FactKind } from "./report-evidence.js";

/**
 * Three kinds of sentence that are only accepted when the facts prove them: a count that is zero, the reason a value
 * is missing, and a value being recorded or not. The first two use closed word lists. A word outside the list makes
 * the sentence unproven, so an added cause, ranking or judgment can never ride along with a true part.
 */
export interface MetricName { name: RegExp; matches: (metric: string) => boolean }
/** Platforms whose stored reply count is a count of comments (decision 0022, docs/METRICS.md). */
const COMMENT_PLATFORMS: ReadonlySet<string> = new Set(["instagram", "linkedin"]);
export const callsRepliesComments = (platform: string | undefined): boolean => platform !== undefined && COMMENT_PLATFORMS.has(platform);

const endsWith = (name: string) => (metric: string) => metric === name || metric.endsWith(`.${name}`);
const never = () => false;
export function metricNames(platform: string | undefined): MetricName[] {
  const comments = callsRepliesComments(platform);
  return [
    { name: /\bimpressions?\b/iu, matches: (metric) => /impression/.test(metric) }, { name: /\blikes\b|\blike[ -](?:counts?|totals?|speeds?|pace|rates?|readings?|changes?|comparisons?)\b/iu, matches: endsWith("likes") },
    { name: /\brepl(?:y|ies)\b/iu, matches: comments ? never : endsWith("replies") }, { name: /\bcomments\b|\bcomment[ -](?:counts?|totals?|speeds?|pace|rates?|readings?|changes?|comparisons?)\b/iu, matches: comments ? endsWith("replies") : never },
    { name: /\breposts?\b/iu, matches: endsWith("reposts") }, { name: /\bengagements?\b/iu, matches: (metric) => /engagements/.test(metric) },
    { name: /\bfollowers? (?:count|total|change|growth)\b|\bchanges? in (?:the )?followers?\b|\b(?:gained|lost|added) followers\b|\bfollowers (?:grew|rose|fell|increased|decreased|declined|dropped)\b/iu, matches: endsWith("followers") },
  ];
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));
const only = (text: string, allowed: ReadonlySet<string>): boolean => (text.toLowerCase().match(/[\p{L}']+/gu) ?? []).every((word) => allowed.has(word.replace(/'s?$/, "")));
const METRIC_WORDS = "core engagement engagements rate impression impressions like likes reply replies comment comments repost reposts";
const RATE = /\b(?:core[ -])?engagements?[ -]rates?(?: per impression)?\b|\b(?:core[ -])?engagements?[ -]per[ -]impression(?:[ -]rate)?\b/giu;
const RATES: ReadonlySet<FactKind> = new Set(["ENGAGEMENT_RATE", "PERIOD_ENGAGEMENT_RATE"]);
const LEVELS: ReadonlySet<FactKind> = new Set(["COUNT", "PERIOD_TOTAL"]);

/** The single metrics a text names, apart from the engagement rate, which is built from two of them. */
function readMetrics(text: string, names: MetricName[]): { rate: boolean; metrics: string[]; unknown: boolean } {
  const rate = text.match(RATE) !== null, rest = text.replace(RATE, " ");
  const known = ["impressions", "likes", "replies", "reposts", "core_engagements", "followers"];
  const found = names.filter(({ name }) => name.test(rest)).map(({ matches }) => known.find(matches));
  return { rate, metrics: found.filter((metric): metric is string => metric !== undefined), unknown: found.includes(undefined) };
}

// --- Zero ---------------------------------------------------------------------------------------

export const ZERO = /\bzero\b/iu;
const ZERO_WORDS = words(`${METRIC_WORDS} a all also an and are at both check count counts each for had has hourly hour in is latest measure measures not of pace per post reading readings received recorded speed speeds the these this total totals value values was were with zero`);
const SPEED_WORD = /\b(?:pace|speeds?|hourly|per hour)\b/iu;
/** "Missing, not zero" says what a gap is. It gives no count, and the gap itself is checked with the other claims. */
const NOT_THE_SAME = /\b(?:missing|absent|unavailable|not (?:recorded|returned|available)|unknown)\b[^.;!?]*\b(?:not|never|rather than)\b[^.;!?]*\bzero\b\s*$/iu;

function zeroHolds(clause: string, cited: readonly EvidenceFact[], bundle: EvidenceBundle, names: MetricName[]): boolean {
  if (!only(clause, ZERO_WORDS) || clause.match(/\bzero\b/giu)!.length !== 1) return false;
  const denials = clause.match(/\bnot\b/giu)?.length ?? 0, denied = /\bnot zero\b/iu.test(clause);
  if (denials !== (denied ? 1 : 0)) return false;
  const { rate, metrics, unknown } = readMetrics(clause, names);
  const speed = SPEED_WORD.test(clause), rest = clause.replace(RATE, " ").replace(/\bhourly rates?\b/giu, " ");
  // A bare "rate" could be a speed or a ratio.
  if (unknown || /\brates?\b/iu.test(rest) || (rate && speed)) return false;
  const holds = (fact: EvidenceFact): boolean => {
    if (fact.status !== "AVAILABLE") return false;
    const value = fact.kind === "COUNT" ? fact.values.count : fact.kind === "PERIOD_TOTAL" ? fact.values.total : fact.kind === "SPEED" ? fact.values.perHour : RATES.has(fact.kind) ? fact.values.engagements : null;
    // A total that leaves posts out cannot say that nothing was counted.
    if (value === null || value === undefined || (!denied && Number(fact.values.postsLeftOut ?? 0) > 0)) return false;
    return (Number(value) === 0) !== denied;
  };
  const wanted = (fact: EvidenceFact) => speed ? fact.kind === "SPEED" : LEVELS.has(fact.kind);
  if (rate && !cited.some((fact) => RATES.has(fact.kind) && holds(fact))) return false;
  if (metrics.length > 0) return metrics.every((metric) => {
    const about = cited.filter((fact) => fact.metric === metric && wanted(fact));
    const moved = bundle.facts.some((fact) => fact.kind === "PERIOD_CHANGE" && fact.metric === metric && fact.direction !== "FLAT");
    return about.length > 0 && about.every(holds) && !moved;
  });
  if (rate) return true;
  // No measure is named, so it speaks of every measure the report has.
  const all = bundle.facts.filter(wanted);
  return cited.some(wanted) && all.every(holds) && (/\brecorded\b/iu.test(clause) || !bundle.facts.some((fact) => fact.kind === "MISSING"));
}

/** Every clause that says "zero" is proven by the facts, or is a definition of a gap. */
export function zeroIsProven(clauses: string[] | null, cited: readonly EvidenceFact[], bundle: EvidenceBundle, names: MetricName[]): boolean {
  return clauses !== null && clauses.every((clause) => !ZERO.test(clause) || NOT_THE_SAME.test(clause) || zeroHolds(clause, cited, bundle, names));
}

// --- The reason a value is missing --------------------------------------------------------------

/** "Since the last reading" is a time; "since the topic was timely" is a reason. */
const REASON = /\b(?:because(?: of)?|due to|owing to|since(?! (?:the |its |this |that |your )?(?:last|previous|first|latest|start|earlier|prior|beginning|publication|publishing|posting|reading|check|then|(?:it|post) (?:was|went)\b)))\b/giu;
const ABSENT = "absent available calculated cannot compared could did enough few fewer insufficient isn't aren't wasn't weren't lack lacked lacking measured missing no not possible provide provided recorded reported return returned shown stored too unavailable unknown without";
const EFFECT_WORDS = words(`${METRIC_WORDS} ${ABSENT} a an and any are at be both change changes comparable compare comparison comparisons count counts during each earlier end ending follower followers for hour hourly in is it of other pace per period post posts reading readings same age speed speeds start starting the there these this to total totals value values was were with`);
const REASON_WORDS = words(`${METRIC_WORDS} ${ABSENT} a age an and any are at baseline both by comparable comparison comparisons count counts data during earlier end ending for had has have in is needed observation observations of other period post posts previous reading readings same source start starting than the there these this to total totals value values was were with yet zero`);
/** Words that turn a clause into "this is absent". Exactly one, so a denied absence is never read as an absence. */
const DENIES = /\b(?:no|not|cannot|without|missing|absent|unavailable|unknown|insufficient|lack(?:s|ed|ing)?|fewer|few|\w+n't)\b/giu;
const deniedOnce = (text: string): boolean => text.match(DENIES)?.length === 1;
const COMPARING = /\bcompar(?:isons?|ed?)\b/iu;
const CHANGING = /\bchanges?\b/iu;

/** What a reason says, matched against the engine's own code for the gap. */
function reasonFits(reason: string, status: string, bundle: EvidenceBundle, names: MetricName[]): boolean {
  if (!only(reason, REASON_WORDS)) return false;
  const { rate, metrics, unknown } = readMetrics(reason, names);
  if (rate || unknown) return false;
  if (status === "ZERO_DENOMINATOR") return ZERO.test(reason) && !DENIES_ANY.test(reason) && metrics.join() === "impressions";
  if (ZERO.test(reason) || !deniedOnce(reason)) return false;
  const few = /\b(?:enough|few|fewer|insufficient|lack\w*)\b/iu.test(reason), ends = /\bstart(?:ing)?\b/iu.test(reason) && /\bend(?:ing)?\b/iu.test(reason);
  const plain = !/\b(?:enough|few|fewer|insufficient|start|starting|end|ending|earlier|other|previous|posts|baseline|comparable|comparisons?|compared|period|calculated|age|than)\b/iu.test(reason);
  const part = /^(?:COMPONENT_(LIKES|REPLIES|REPOSTS)|(DENOMINATOR))_(?:NOT_RETURNED|NO_OBSERVATION)$/.exec(status);
  if (part) {
    const metric = part[2] ? "impressions" : part[1]!.toLowerCase();
    return plain && metrics.includes(metric) && metrics.every((other) => other === metric || bundle.facts.some((fact) => fact.kind === "MISSING" && fact.metric === other));
  }
  if (metrics.length > 0) return false;
  if (status === "BASELINE_INSUFFICIENT") return few && /\b(?:posts|baseline|comparison data)\b/iu.test(reason) && !/\b(?:start|starting|end|ending|recorded|returned|counts?|readings?|observations?|period)\b/iu.test(reason);
  if (status === "NO_POST_HAS_A_COMPARABLE_START_AND_END") return ends && /\bcomparable\b/iu.test(reason) && !/\b(?:enough|few|fewer|insufficient|earlier|other|previous|baseline)\b/iu.test(reason);
  if (status === "NO_OBSERVATION") return plain && /\bno (?:observations?|readings?)\b/iu.test(reason);
  return false;
}
const DENIES_ANY = new RegExp(DENIES.source, "iu");

/** True when the first clause only says that something is missing, and the second is the recorded reason for each such thing. */
function reasonHolds(effect: string, reason: string, cited: readonly EvidenceFact[], bundle: EvidenceBundle, names: MetricName[]): boolean {
  if (!only(effect, EFFECT_WORDS) || !deniedOnce(effect)) return false;
  const { rate, metrics, unknown } = readMetrics(effect, names);
  if (unknown || (!rate && metrics.length === 0) || (/\bfollowers?\b/iu.test(effect) && !metrics.includes("followers"))) return false;
  const comparing = COMPARING.test(effect), changing = CHANGING.test(effect), speed = SPEED_WORD.test(effect);
  if (comparing && changing) return false;
  const kind: FactKind = speed ? "SPEED_COMPARISON" : "COUNT_COMPARISON";
  // Only a comparison of speeds has a fact that says why it is absent.
  if (speed && !comparing) return false;
  const gaps = (metric: string): EvidenceFact[] => cited.filter((fact) => comparing ? fact.kind === kind && fact.metric === metric
    : fact.kind === "MISSING" && (changing ? fact.metric === `period_change.${metric}` : fact.metric === metric || fact.metric === `period_total.${metric}`));
  const explained = (facts: EvidenceFact[]) => facts.length > 0 && facts.every((fact) => fact.status !== "AVAILABLE" && reasonFits(reason, fact.status, bundle, names));
  if (rate && (comparing || changing)) return false;
  if (rate && !explained(cited.filter((fact) => RATES.has(fact.kind)))) {
    // Without a fact about the rate itself, missing impressions still explain it.
    const denominator = bundle.facts.find((fact) => fact.kind === "MISSING" && fact.metric === "impressions");
    if (bundle.facts.some((fact) => RATES.has(fact.kind)) || !denominator || !reasonFits(reason, "DENOMINATOR_NOT_RETURNED", bundle, names)) return false;
  }
  return metrics.every((metric) => explained(gaps(metric)));
}

/** Drops each proven reason for a gap. What is left still goes through every other check; an unproven reason stays. */
export function withoutProvenReasons(text: string, cited: readonly EvidenceFact[], bundle: EvidenceBundle, names: MetricName[]): string {
  return text.split(/(?<=[.;!?])/).map((sentence) => {
    const found = [...sentence.matchAll(REASON)];
    if (found.length !== 1) return sentence;
    const before = sentence.slice(0, found[0]!.index), after = sentence.slice(found[0]!.index + found[0]![0].length).replace(/[.;!?]+$/, "");
    if (before.trim() !== "") return reasonHolds(before, after, cited, bundle, names) ? `${before.trimEnd()}.` : sentence;
    // "Because impressions were not recorded, the rate is unavailable."
    const comma = after.lastIndexOf(",");
    return comma > 0 && reasonHolds(after.slice(comma + 1), after.slice(0, comma), cited, bundle, names) ? `${after.slice(comma + 1)}.` : sentence;
  }).join("");
}

/** A limitation may leave a cause open, but may not give one: "cannot show whether likes grew because of the topic". */
const OPEN_CAUSE = /\b(?:not|cannot|unknown|unclear|\w+n't)\b[^,.;!?]*\bwhether\b[^,.;!?]*$|\b(?:not|cannot|\w+n't) (?:show|prove|establish|confirm|tell|say|indicate|mean) that\b[^,.;!?]*$/iu;
/** What counts entered by hand can never tell. True of every report, so it needs no fact. */
const UNKNOWABLE = words("a an and any be by cannot cause causes confirmed count counts data determined established explained figures here identified independently it known measurements not of or reason reasons result results self the their these they this verified");
const COUNTS_ONLY = words("are by contain counts data entered figures hand is it measurements measures only recorded reported self the these they was were");
const unknowable = (effect: string, reason: string): boolean => only(effect, UNKNOWABLE) && deniedOnce(effect) && /\bbe\b/iu.test(effect) && only(reason, COUNTS_ONLY) && /\bself[ -]reported\b|\bby hand\b|\bonly (?:contain )?counts\b/iu.test(reason);
export const givesReason = (text: string): boolean => text.split(/[.;!?]+/).some((sentence) => [...sentence.matchAll(REASON)].some((match) => {
  const before = sentence.slice(0, match.index), after = sentence.slice(match.index + match[0].length), comma = after.lastIndexOf(",");
  return !OPEN_CAUSE.test(before) && !unknowable(before, after) && !(before.trim() === "" && comma > 0 && unknowable(after.slice(comma + 1), after.slice(0, comma)));
}));

// --- Recorded or not ----------------------------------------------------------------------------

const OTHER_SUBJECT = /\b(?:chang\w*|compar\w*|rates?|speeds?|pace|start\w*|end\w*|baseline|period|why|how|what|who|whether|if|reasons?|causes?)\b/iu;
const NOT_RECORDED = String.raw`(?: counts?| totals?)? (?:was|were|is|are) (?:also )?(?:(?:not|never) (?:recorded|returned|available|stored|reported)|missing|absent|unavailable)\b`;
/** Says a stored count is missing, or a missing one is recorded. */
export function misstatesRecord(clause: string, bundle: EvidenceBundle, names: MetricName[]): boolean {
  const level = (matches: MetricName["matches"]) => bundle.facts.filter((fact) => LEVELS.has(fact.kind) && fact.status === "AVAILABLE" && matches(fact.metric));
  if (!OTHER_SUBJECT.test(clause)) for (const { name, matches } of names) {
    const stored = level(matches);
    if (stored.length > 0 && new RegExp(`(?:${name.source})${NOT_RECORDED}`, "iu").test(clause)) return true;
    const none = new RegExp(String.raw`\bno (?:recorded )?(?:${name.source})`, "iu").test(clause);
    if (none && stored.some((fact) => Number(fact.values.count ?? fact.values.total) !== 0)) return true;
  }
  if (!/\b(?:was|were|is|are) (?:also |all |each )?recorded\b/iu.test(clause) || new RegExp(`${DENIES.source}|\\bnever\\b|\\b(?:whether|if|once|when)\\b`, "iu").test(clause)) return false;
  const { rate, metrics } = readMetrics(clause, names);
  // "Only likes were recorded" also speaks of every other count.
  if (/^\s*only\b/iu.test(clause) && bundle.facts.some((fact) => LEVELS.has(fact.kind) && fact.status === "AVAILABLE" && fact.metric !== "core_engagements" && !metrics.includes(fact.metric))) return true;
  const known = (test: (fact: EvidenceFact) => boolean) => bundle.facts.some((fact) => fact.status !== "BASELINE_INSUFFICIENT" && fact.kind !== "MISSING" && (fact.status === "AVAILABLE" || fact.status === "COUNTER_DECREASE") && test(fact));
  return (rate && !known((fact) => RATES.has(fact.kind))) || metrics.some((metric) => !known((fact) => fact.metric === metric));
}
