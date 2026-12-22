import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { withTransaction } from "@ca/database";
import { fixtureReportRuntime, type ActiveReportRuntime } from "@ca/domain";
import { reportCeilings } from "@ca/identity";
import { freshDatabase, insertUser, insertWorkspace } from "./helpers.js";

const runbook = readFileSync(new URL("../../../../docs/SECURITY_AND_OPERATIONS.md", import.meta.url), "utf8");
/** The SQL an operator would paste, with psql variables filled in the way psql fills them. */
function step(name: string, values: Record<string, string | number> = {}): string {
  const block = new RegExp(`~~~sql\\n-- runbook:${name}\\n([\\s\\S]*?)~~~`).exec(runbook)?.[1];
  assert.ok(block, `the runbook has no ${name} step`);
  return block.replace(/:'(\w+)'|(?<!:):(\w+)/g, (_, text: string | undefined, plain: string | undefined) => {
    const value = values[text ?? plain!];
    assert.ok(value !== undefined, `${name}: no value for ${text ?? plain}`);
    return text ? `'${value}'` : String(value);
  });
}

test("the operator runbook's SQL opens, reports, replaces and stops the AI limits", async () => {
  const { pool } = await freshDatabase("irl_ai_runbook");
  try {
    const userId = await insertUser(pool, "operator-check");
    const scopeId = await insertWorkspace(pool, [{ userId, role: "OWNER" }]);
    const runtime = fixtureReportRuntime({ provider: "claude", model: "model-a", respond: async () => ({ delivery: "NOT_SENT" }) }) as ActiveReportRuntime;
    const state = () => withTransaction(pool, async (client) => (await reportCeilings(client, { scopeId, userId, runtime, now: new Date(), newRequest: true })).state);
    const price = { provider: "claude", model: "model-a", price_version: "2999-01", input_price: 5_000_000, output_price: 25_000_000, valid_until: "2999-02-01" };
    const limits = { requests: 20, tokens: 1_000_000, calls_at_once: 1, money: 5_000_000, price_version: "2999-01" };
    assert.equal(await state(), "LIMITS_UNSET");
    await pool.query(step("limits", limits));
    assert.equal(await state(), "RATE_CARD_MISSING");
    await pool.query(step("price-list", price));
    assert.equal(await state(), "OPEN");
    // A later limit row replaces the first and keeps what it does not mention.
    await pool.query("UPDATE usage_policies SET refresh_request_limit = 77, provider_unit_limit = 5");
    await pool.query(step("limits", { ...limits, money: 0 }));
    assert.equal(await state(), "LIMITS_UNSET");
    assert.deepEqual((await pool.query("SELECT refresh_request_limit, provider_unit_limit::text FROM usage_policies ORDER BY effective_version DESC LIMIT 1")).rows, [{ refresh_request_limit: 77, provider_unit_limit: "5" }]);
    await pool.query(step("limits", limits));
    assert.equal(await state(), "OPEN");
    assert.deepEqual((await pool.query(step("usage"))).rows, []);
    await pool.query(step("stop"));
    assert.equal(await state(), "RATE_CARD_MISSING");
  } finally { await pool.end(); }
});
