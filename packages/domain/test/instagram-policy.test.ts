import assert from "node:assert/strict";
import test from "node:test";
import { buildEvidenceBundle, permitSource } from "../src/index.js";
import { input, manual } from "./report-fixture.js";

test("Instagram data read through an API never reaches a model; the gate looks at the source, not the platform", () => {
  for (const sourceKind of ["OFFICIAL_API", "INSTAGRAM_API", "instagram"]) for (const trust of ["API_VERIFIED", "SELF_REPORTED"]) {
    assert.notEqual(permitSource({ sourceKind, trust }), "ALLOW");
    const built = buildEvidenceBundle(input({ lineage: [manual(1), manual(2), manual(3), manual(9, { sourceKind, trust })] }));
    assert.equal(built.ok ? "OK" : built.reason, "POLICY_BLOCKED");
  }
});
