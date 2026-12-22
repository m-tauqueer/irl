import assert from "node:assert/strict";
import test from "node:test";
import { handleOf } from "../lib/health.ts";
import { linkedInAddress, linkedInCollectionText, linkedInKind, linkedInKindText } from "../lib/linkedin.ts";

test("the type comes only from a recognized address", () => {
  for (const value of ["https://www.linkedin.com/in/ada-l/", "linkedin.com/in/ada-l", "HTTPS://IN.LinkedIn.com/IN/ada-l?x=1"]) assert.equal(linkedInKind(value), "PROFILE", value);
  assert.equal(linkedInKind("https://www.linkedin.com/company/acme/"), "PAGE");
  for (const value of [null, "", "acme", "Acme Company", "in/ada", "company/acme", "https://notlinkedin.com/in/ada", "https://linkedin.com.evil.test/in/ada", "https://evil.test/linkedin.com/in/ada", "linkedin.com/school/acme", "linkedin.com/in/"]) assert.equal(linkedInKind(value), "UNSTATED", String(value));
  assert.equal(linkedInKindText("acme"), "type not stated");
});

test("no text claims a connection or a verified identity", () => {
  for (const value of ["linkedin.com/in/ada", "linkedin.com/company/acme", "acme"]) {
    assert.match(linkedInCollectionText(value), /^Automatic collection is unavailable\./);
    assert.doesNotMatch(`${linkedInCollectionText(value)} ${linkedInKindText(value)}`, /verified|connect/i);
  }
  assert.doesNotMatch(linkedInCollectionText("linkedin.com/company/acme"), /personal/);
  assert.doesNotMatch(linkedInCollectionText("linkedin.com/in/ada"), /company page/);
});

test("an address is shown without an at sign; other handles are unchanged", () => {
  const account = { accountId: "12345678-0000", platform: "linkedin" };
  assert.equal(linkedInAddress("https://www.linkedin.com/company/acme/?a=1"), "linkedin.com/company/acme");
  assert.equal(handleOf({ ...account, displayHandle: "https://www.linkedin.com/in/ada/" }), "linkedin.com/in/ada");
  assert.equal(handleOf({ ...account, displayHandle: "acme" }), "@acme");
  assert.equal(handleOf({ ...account, platform: "x", displayHandle: "acme" }), "@acme");
});
