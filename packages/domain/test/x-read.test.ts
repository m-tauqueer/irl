import assert from "node:assert/strict";
import test from "node:test";
import { ContractError } from "@ca/contracts";
import {
  LIVE_X_COLLECTOR, ProviderAnswerError, ProviderCallError, ProviderNotSentError, X_ADAPTER_VERSION, X_MAX_UNITS, X_PROTOCOL_UNITS, classifyProviderFailure, createCollectorRegistry,
  fixtureXCollector, fixtureXIdentity, isFixtureRuntime, productionCollectorRegistry, productionXIdentity, runtimeFor, type CollectorRuntime, type XTransport,
} from "../src/index.js";

// Shapes as documented at docs.x.com on 2026-12-22. Nothing here came from an account, and nothing is sent.
const NOW = new Date("2026-12-22T12:00:00.000Z");
const SINCE = new Date("2026-10-07T00:00:00.500Z");
const post = (id: string, extra: object = {}) => ({ id, text: "not kept", author_id: "42", created_at: "2026-12-20T10:00:00.000Z", public_metrics: { retweet_count: 2, reply_count: 1, like_count: 9, quote_count: 4, bookmark_count: 3, impression_count: 120 }, ...extra });
const page = (data: unknown[], meta: object = {}) => ({ data, meta: { result_count: data.length, ...meta } });
const me = (extra: object = {}) => ({ data: { id: "42", name: "Own\u0007er", username: "owner", public_metrics: { followers_count: 0, following_count: 7, tweet_count: 55, listed_count: 1 }, ...extra } });
interface Reply { status?: number; body?: unknown; headers?: Record<string, string> }
const asked: string[] = [];
const answer = (reply: Reply): XTransport => async ({ url }) => {
  asked.push(url);
  return { status: reply.status ?? 200, headers: new Headers(reply.headers), body: reply.body === undefined ? null : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body) };
};
const runtime = (reply: Reply, options = {}): CollectorRuntime => fixtureXCollector(answer(reply), { now: () => NOW, ...options });
const context = () => ({ scopeId: "s", accountId: "a", bindingId: "b", signal: new AbortController().signal, session: { accessToken: "token-value", externalAccountId: "42", since: SINCE } });
const discover = (reply: Reply, cursor: string | null = null) => runtime(reply).discoverPage(context(), cursor);
const failure = async (work: Promise<unknown>) => work.then(() => assert.fail("expected an error"), (error: unknown) => error as Error & { status?: number; reason?: string; retryAfterSeconds?: number | null });

test("X is refused unless the operator opted in, and the opted-in source has no write and no lookup", async () => {
  for (const config of [undefined, {}, { xLiveReads: false }, { xLiveReads: "true" as unknown as boolean }]) {
    assert.equal(productionCollectorRegistry(config).resolve(X_ADAPTER_VERSION), LIVE_X_COLLECTOR);
    assert.equal(productionXIdentity(config ?? {}), null);
  }
  const live = productionCollectorRegistry({ xLiveReads: true }).resolve(X_ADAPTER_VERSION)!;
  assert.deepEqual([live.available, isFixtureRuntime(live), live.needsSession, Object.isFrozen(live), Object.isFrozen(live.spending)], [true, false, true, true, true]);
  assert.deepEqual(Object.keys(live).filter((name) => typeof live[name as keyof CollectorRuntime] === "function").sort(), ["discoverPage", "estimateUnits", "fetchAccountMetrics", "fetchPostMetrics"]);
  assert.throws(() => runtimeFor(productionCollectorRegistry({ xLiveReads: true }), X_ADAPTER_VERSION, "POST_METRICS"), ContractError);
  await assert.rejects(live.fetchPostMetrics(context(), { externalPostIds: ["1"], fields: ["likes"] }), ContractError);
  // Without an opened login nothing is sent, even by the live source.
  await assert.rejects(live.discoverPage({ ...context(), session: undefined }, null), ProviderNotSentError);
  assert.throws(() => createCollectorRegistry([runtime({})], { allowFixtures: false }));
  // Two passes of the protocol: US$0.07 at the standard price, and a hard end at twice that.
  assert.deepEqual([live.estimateUnits("DISCOVERY", 5), live.estimateUnits("ACCOUNT_METRICS", 1), X_PROTOCOL_UNITS, X_MAX_UNITS, live.spending!.maxInstallationUnits], [25n, 10n, 70n, 140n, 140n]);
  assert.equal(live.definition.discovery!.maxPagesPerPass, 1);
});

test("exactly two requests exist, with minimal fields, for the account's own id", async () => {
  asked.length = 0;
  await discover({ body: page([]) });
  await discover({ body: page([]) }, "next_1");
  await runtime({ body: me() }).fetchAccountMetrics(context());
  const [first, second, profile] = asked.map((url) => new URL(url));
  assert.deepEqual([first!.origin, first!.pathname, Object.fromEntries(first!.searchParams)], ["https://api.x.com", "/2/users/42/tweets", { max_results: "5", exclude: "replies,retweets", "tweet.fields": "created_at,author_id,public_metrics", start_time: "2026-10-07T00:00:00Z" }]);
  assert.equal(second!.searchParams.get("pagination_token"), "next_1");
  assert.deepEqual([profile!.origin, profile!.pathname, Object.fromEntries(profile!.searchParams)], ["https://api.x.com", "/2/users/me", { "user.fields": "public_metrics" }]);
  asked.length = 0;
  await assert.rejects(discover({ body: page([]) }, "../users/1"), ProviderNotSentError);
  await assert.rejects(runtime({ body: page([]) }).discoverPage({ ...context(), session: { accessToken: "t", externalAccountId: "42/../7", since: SINCE } }, null), ProviderNotSentError);
  assert.deepEqual(asked, []);
});

test("counts keep absent, unreadable and zero apart, under both names X documents", async () => {
  const { posts, observedAt, nextCursor } = await discover({ body: page([
    post("1"), post("2", { public_metrics: { like_count: 0, repost_count: 6 } }), post("3", { public_metrics: { like_count: "9", reply_count: -1, impression_count: 1.5 } }), post("4", { public_metrics: undefined }),
  ]) });
  assert.deepEqual([observedAt, nextCursor], [NOW, null]);
  const values = posts.map((item) => Object.fromEntries(item.metrics.map((metric) => [metric.name, metric.availability === "PRESENT" ? metric.value : metric.availability])));
  assert.deepEqual(values, [
    { impressions: "120", likes: "9", replies: "1", reposts: "2" },
    { impressions: "NOT_RETURNED", likes: "0", replies: "NOT_RETURNED", reposts: "6" },
    { impressions: "FETCH_ERROR", likes: "FETCH_ERROR", replies: "FETCH_ERROR", reposts: "NOT_RETURNED" },
    { impressions: "NOT_RETURNED", likes: "NOT_RETURNED", replies: "NOT_RETURNED", reposts: "NOT_RETURNED" },
  ]);
  assert.doesNotMatch(JSON.stringify(posts), /not kept/);
  const account = await runtime({ body: me({ public_metrics: { followers_count: 0, post_count: 8 } }) }).fetchAccountMetrics(context());
  assert.deepEqual(account.metrics.map((metric) => [metric.name, metric.availability, metric.value]), [["followers", "PRESENT", "0"], ["following", "NOT_RETURNED", null], ["totalPosts", "PRESENT", "8"]]);
});

test("post kinds, times, the cutoff and paging", async () => {
  const { posts, nextCursor } = await discover({ body: page([
    post("1"), post("2", { referenced_tweets: [{ type: "quoted", id: "9" }] }), post("3", { referenced_tweets: [{ type: "replied_to", id: "9" }] }),
    post("4", { referenced_posts: [{ type: "reposted", id: "9" }] }), post("5", { created_at: "2026-12-22T12:00:01.000Z" }),
  ], { next_token: "n1" }) });
  assert.deepEqual(posts.map((item) => [item.externalPostId, item.kind, item.publishedAt !== null]), [["1", "post", true], ["2", "post", true], ["3", "reply", true], ["4", "repost", true], ["5", "post", false]]);
  assert.equal(nextCursor, "n1");
  // A page that reaches the cutoff is the last one, whatever X offers next. An empty page may still have a next one.
  assert.equal((await discover({ body: page([post("1", { created_at: "2026-10-06T00:00:00.000Z" })], { next_token: "n2" }) })).nextCursor, null);
  assert.deepEqual((await discover({ body: { meta: { result_count: 0, next_token: "n3" } } })).nextCursor, "n3");
  assert.deepEqual((await discover({ body: { meta: { result_count: 0 } } })).posts, []);
});

test("an answer that cannot be trusted is refused whole, and never read as an empty account", async () => {
  const cases: Array<[string, unknown]> = [
    ["WRONG_ACCOUNT", page([post("1"), post("2", { author_id: "43" })])], ["INVALID_RESPONSE", page([post("1", { author_id: undefined })])], ["INVALID_RESPONSE", page([post("abc")])],
    ["INVALID_RESPONSE", page([post("1"), post("1")])], ["INVALID_RESPONSE", page(["1", "2", "3", "4", "5", "6"].map((id) => post(id)))], ["INVALID_RESPONSE", page([post("1")], { next_token: "a b" })],
    ["INVALID_RESPONSE", {}], ["INVALID_RESPONSE", { meta: {} }], ["INVALID_RESPONSE", { data: null, meta: { result_count: 3 } }], ["INVALID_RESPONSE", "<html>"], ["INVALID_RESPONSE", undefined], ["INVALID_RESPONSE", []],
    ["PERMISSION", { errors: [{ resource_type: "user", title: "Authorization Error", type: "https://api.x.com/2/problems/not-authorized-for-resource" }] }],
    ["NOT_FOUND", { errors: [{ title: "Not Found Error", type: "https://api.twitter.com/2/problems/resource-not-found" }] }],
  ];
  for (const [reason, body] of cases) {
    const error = await failure(discover({ body }));
    assert.ok(error instanceof ProviderAnswerError, JSON.stringify(body));
    assert.equal(error.reason, reason, JSON.stringify(body));
  }
  // The same cursor again would loop for ever.
  assert.equal((await failure(discover({ body: page([post("1")], { next_token: "same" }) }, "same"))).reason, "INVALID_RESPONSE");
  assert.equal((await failure(runtime({ body: me({ id: "43" }) }).fetchAccountMetrics(context()))).reason, "WRONG_ACCOUNT");
  assert.equal((await failure(runtime({ body: { errors: [{ type: "https://api.x.com/2/problems/resource-not-found" }] } }).fetchAccountMetrics(context()))).reason, "NOT_FOUND");
});

test("refusals: credit, cap, app, grant, throttle, redirect and outage are told apart", async () => {
  const problem = (type: string) => ({ title: "x", detail: "private words", type: `https://api.x.com/2/problems/${type}` });
  const reset = String(NOW.getTime() / 1000 + 300);
  const cases: Array<[Reply, string, number | null]> = [
    [{ status: 402, body: problem("credits-depleted") }, "PAYMENT_REQUIRED", null], [{ status: 402, body: "not json" }, "PAYMENT_REQUIRED", null],
    [{ status: 403, body: problem("credits-depleted") }, "PAYMENT_REQUIRED", null], [{ status: 429, body: problem("usage-capped") }, "PAYMENT_REQUIRED", null],
    [{ status: 401 }, "PERMISSION", null], [{ status: 403, body: problem("not-authorized-for-resource") }, "PERMISSION", null], [{ status: 403, body: problem("client-forbidden") }, "UNSUPPORTED", null],
    [{ status: 400 }, "UNSUPPORTED", null], [{ status: 302, headers: { location: "https://elsewhere.example" } }, "UNSUPPORTED", null], [{ status: 404 }, "DELETION", null],
    [{ status: 429, headers: { "x-rate-limit-reset": reset } }, "THROTTLE", 300], [{ status: 429, headers: { "x-rate-limit-reset": reset, "retry-after": "900" } }, "THROTTLE", 900],
    [{ status: 429, headers: { "x-rate-limit-reset": "1" } }, "THROTTLE", 60], [{ status: 429, headers: { "retry-after": "99999999" } }, "THROTTLE", 86_400], [{ status: 429, headers: { "retry-after": "soon" } }, "THROTTLE", null],
    [{ status: 500 }, "TRANSIENT", null], [{ status: 503, body: problem("x") }, "TRANSIENT", null],
  ];
  for (const [reply, kind, seconds] of cases) {
    const error = await failure(discover(reply));
    assert.ok(error instanceof ProviderCallError, JSON.stringify(reply));
    assert.deepEqual([classifyProviderFailure({ status: error.status }).kind, error.retryAfterSeconds], [kind, seconds], JSON.stringify(reply));
    assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /private words|token-value/);
  }
  const { meta } = await discover({ body: page([]), headers: { "x-request-id": "abcdef0123456789", "x-rate-limit-limit": "900", "x-rate-limit-remaining": "0", "x-rate-limit-reset": reset } });
  assert.deepEqual(meta, { requestId: "abcdef0123456789", limit: 900, remaining: 0, resetAt: "2026-12-22T12:05:00.000Z" });
});

test("the identity check names the login's own profile and only posts X listed for it", async () => {
  const collector = fixtureXIdentity(async (request, signal) => answer({ body: request.url.includes("/users/me") ? me() : page([post("7"), post("8")]) })(request, signal))({ accessToken: "t" });
  await assert.rejects(collector.lookupPostAuthors(["7"]), ProviderNotSentError);
  assert.deepEqual(await collector.resolveAuthenticatedProfile(), { platform: "x", identityNamespace: "x", externalAccountId: "42", entityType: "profile", displayHandle: "owner", displayName: "Owner" });
  assert.deepEqual(await collector.lookupPostAuthors(["7", "99"]), [{ externalPostId: "7", authorExternalAccountId: "42" }]);
  assert.deepEqual([collector.metering!.profileUnits, collector.metering!.postUnits], [10n, 25n]);
});

test("the live transport keeps the token to one host and out of every error, follows no redirect and bounds the answer", async (context_) => {
  const network = globalThis.fetch;
  context_.after(() => { globalThis.fetch = network; });
  const live = productionCollectorRegistry({ xLiveReads: true }).resolve(X_ADAPTER_VERSION)!;
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const reply = (make: () => Response | Error) => { globalThis.fetch = (async (url: string, init: RequestInit) => { seen.push({ url, init }); const made = make(); if (made instanceof Error) throw made; return made; }) as typeof fetch; };
  reply(() => new Response(JSON.stringify(page([post("1")]))));
  assert.equal((await live.discoverPage(context(), null)).posts.length, 1);
  assert.deepEqual([new URL(seen[0]!.url).host, seen[0]!.init.method, seen[0]!.init.redirect, (seen[0]!.init.headers as Record<string, string>).authorization, seen[0]!.init.body], ["api.x.com", "GET", "manual", "Bearer token-value", undefined]);
  reply(() => new Response("x".repeat(300 * 1024)));
  assert.equal((await failure(live.discoverPage(context(), null))).reason, "INVALID_RESPONSE");
  reply(() => new Response(null, { status: 307, headers: { location: "https://elsewhere.example" } }));
  assert.equal((await failure(live.discoverPage(context(), null))).status, 307);
  reply(() => Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }));
  assert.ok(await failure(live.discoverPage(context(), null)) instanceof ProviderNotSentError);
  for (const [cause, unsent] of [
    [{ code: "ETIMEDOUT", errors: [{ code: "ETIMEDOUT", syscall: "connect" }, { code: "ECONNREFUSED", syscall: "connect" }] }, true], [{ code: "ETIMEDOUT", syscall: "connect" }, true],
    [{ code: "ETIMEDOUT", syscall: "read" }, false], [{ code: "ETIMEDOUT", errors: [{ code: "ETIMEDOUT", syscall: "connect" }, { code: "ECONNRESET", syscall: "read" }] }, false], [{ code: "UND_ERR_HEADERS_TIMEOUT" }, false],
  ] as const) {
    reply(() => Object.assign(new TypeError("fetch failed"), { cause }));
    assert.equal(await failure(live.discoverPage(context(), null)) instanceof ProviderNotSentError, unsent, JSON.stringify(cause));
  }
  // A broken connection may have reached X. The native text could hold a header, so it is replaced.
  reply(() => new TypeError("bad header Bearer token-value"));
  const broken = await failure(live.discoverPage(context(), null));
  assert.deepEqual([broken instanceof ProviderNotSentError, broken.message, broken.cause], [false, "the X request failed", undefined]);
  const sent = seen.length;
  const spoiled = context(); spoiled.session.accessToken = "a\nb";
  assert.ok(await failure(live.discoverPage(spoiled, null)) instanceof ProviderNotSentError);
  assert.equal(seen.length, sent);
});
