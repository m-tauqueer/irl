import assert from "node:assert/strict";
import test from "node:test";
import {
  ContractError,
  SchemaError,
  apiErrorBody,
  decodeCursor,
  encodeCursor,
  parseMetricValue,
  parsePageRequest,
  parseScopeId,
  parseVersionEnvelope,
} from "../src/index.js";

const SCOPE_ID = "018f1c3a-6c2b-7a10-8c2d-5b6a7c8d9e0f";

test("scope ids are explicit uuids", () => {
  assert.equal(parseScopeId(SCOPE_ID), SCOPE_ID);
  assert.throws(() => parseScopeId(undefined), (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE");
  assert.throws(() => parseScopeId(""), (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE");
  assert.throws(() => parseScopeId("personal"), (error: unknown) => error instanceof ContractError && error.code === "FORBIDDEN_SCOPE");
});

test("api errors serialize without extra fields", () => {
  assert.deepEqual(apiErrorBody("ACCOUNT_OWNERSHIP_CONFLICT"), {
    code: "ACCOUNT_OWNERSHIP_CONFLICT",
    message: "That social profile cannot be connected.",
  });
  assert.equal(JSON.stringify(apiErrorBody("FORBIDDEN_SCOPE")).includes("secret"), false);
});

test("cursor pagination round-trips and rejects a bad cursor", () => {
  const cursor = encodeCursor({ version: 1, id: SCOPE_ID, sort: "2026-10-07T00:00:00.000Z" });
  const page = parsePageRequest({ limit: 25, cursor });
  assert.equal(page.limit, 25);
  assert.deepEqual(decodeCursor(page.cursor ?? ""), {
    version: 1,
    id: SCOPE_ID,
    sort: "2026-10-07T00:00:00.000Z",
  });
  assert.throws(() => parsePageRequest({ cursor: "not-a-cursor" }), SchemaError);
  assert.throws(() => parsePageRequest({ limit: 0 }), SchemaError);
});

test("exact zero stays exact and approximate displays stay approximate", () => {
  const exactZero = parseMetricValue({
    availability: "PRESENT",
    quality: "EXACT",
    value: "0",
    unit: "count",
    metricDefinitionVersion: "observation-manual-stub-v1",
    sourceVersion: "manual",
  });
  assert.equal(exactZero.value, "0");

  const approximate = parseMetricValue({
    availability: "PRESENT",
    quality: "APPROXIMATE",
    value: "1.2K",
    unit: "count",
    metricDefinitionVersion: "observation-manual-stub-v1",
    sourceVersion: "import",
  });
  assert.equal(approximate.value, "1.2K");

  const missing = parseMetricValue({
    availability: "NOT_RETURNED",
    quality: "EXACT",
    value: null,
    unit: "count",
    metricDefinitionVersion: "observation-manual-stub-v1",
    sourceVersion: "x",
  });
  assert.equal(missing.value, null);

  assert.throws(
    () =>
      parseMetricValue({
        availability: "NOT_RETURNED",
        quality: "EXACT",
        value: "0",
        unit: "count",
        metricDefinitionVersion: "observation-manual-stub-v1",
        sourceVersion: "x",
      }),
    SchemaError,
  );
  assert.throws(
    () =>
      parseMetricValue({
        availability: "PRESENT",
        quality: "APPROXIMATE",
        value: "1200",
        unit: "count",
        metricDefinitionVersion: "observation-manual-stub-v1",
        sourceVersion: "import",
      }),
    SchemaError,
  );
});

test("version envelopes require definition and source versions", () => {
  assert.deepEqual(
    parseVersionEnvelope({
      metricDefinitionVersion: "observation-manual-stub-v1",
      sourceVersion: "x-public-metrics",
      algorithmVersion: "metrics-v1",
    }),
    {
      metricDefinitionVersion: "observation-manual-stub-v1",
      sourceVersion: "x-public-metrics",
      algorithmVersion: "metrics-v1",
    },
  );
  assert.throws(
    () => parseVersionEnvelope({ metricDefinitionVersion: " ", sourceVersion: "x" }),
    SchemaError,
  );
});
