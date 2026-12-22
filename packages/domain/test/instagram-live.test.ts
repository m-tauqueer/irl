import assert from "node:assert/strict";
import test from "node:test";
import { ContractError } from "@ca/contracts";
import { FIXTURE_COLLECTORS, LIVE_INSTAGRAM_COLLECTOR, createCollectorRegistry, fixtureCollectorRuntime, productionCollectorRegistry, runtimeFor } from "../src/index.js";

const refused = (error: unknown) => error instanceof ContractError && error.code === "CAPABILITY_UNAVAILABLE";
const adapter = "instagram-professional-v1";

test("the live Instagram collector is the production one, refuses every call and requests no permission", async () => {
  const production = productionCollectorRegistry();
  assert.equal(production.resolve(adapter), LIVE_INSTAGRAM_COLLECTOR);
  for (const purpose of ["DISCOVERY", "POST_METRICS", "ACCOUNT_METRICS"] as const) assert.throws(() => runtimeFor(production, adapter, purpose), refused);
  const context = { scopeId: "s", accountId: "a", bindingId: "b", signal: new AbortController().signal };
  await assert.rejects(() => LIVE_INSTAGRAM_COLLECTOR.discoverPage(context, null), refused);
  await assert.rejects(() => LIVE_INSTAGRAM_COLLECTOR.fetchPostMetrics(context, { externalPostIds: ["1"], fields: ["views"] }), refused);
  await assert.rejects(() => LIVE_INSTAGRAM_COLLECTOR.fetchAccountMetrics(context), refused);
  assert.throws(() => LIVE_INSTAGRAM_COLLECTOR.estimateUnits("POST_METRICS", 1), refused);
  assert.deepEqual(LIVE_INSTAGRAM_COLLECTOR.definition.authorization.permissions, []);
  assert.equal(Object.isFrozen(LIVE_INSTAGRAM_COLLECTOR), true);
  assert.equal(Object.hasOwn(LIVE_INSTAGRAM_COLLECTOR, "publish"), false);
});

test("a fixture or a copy cannot take the Instagram adapter name in production", () => {
  const renamed = fixtureCollectorRuntime({ adapterVersion: adapter, definition: { ...FIXTURE_COLLECTORS[2]!, platform: "instagram" } });
  assert.throws(() => createCollectorRegistry([renamed], { allowFixtures: true, nodeEnv: "production" }));
  assert.throws(() => createCollectorRegistry([renamed], { allowFixtures: false }));
  assert.throws(() => createCollectorRegistry([{ ...LIVE_INSTAGRAM_COLLECTOR, available: true }], { allowFixtures: false }));
});
