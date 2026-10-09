import assert from "node:assert/strict";
import test from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { verifyGoogleIdToken, sha256, assertSameOrigin } from "../src/index.js";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const keys = createLocalJWKSet({ keys: [await exportJWK(publicKey)] });
const valid = { iss: "https://accounts.google.com", aud: "client", sub: "google-sub", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, email: "user@example.com", email_verified: true, hd: "example.com", nonce: "nonce" };
async function verify(claims: Record<string, unknown>) {
  return verifyGoogleIdToken({ idToken: await new SignJWT(claims).setProtectedHeader({ alg: "RS256" }).sign(privateKey), audience: "client", allowedHostedDomains: ["example.com"], expectedNonceHash: sha256("nonce"), keys });
}
for (const claim of ["exp", "iat", "sub", "nonce", "email", "email_verified", "hd"]) {
  test(`Google identity rejects missing ${claim}`, async () => {
    const claims: Record<string, unknown> = { ...valid };
    delete claims[claim];
    await assert.rejects(verify(claims));
  });
}
for (const [field, value] of [["nonce", "other"], ["sub", ""], ["email", " "], ["email_verified", false], ["azp", "another-client"], ["iss", "https://evil.example"]] as const) {
  test(`Google identity rejects invalid ${field}`, async () => { await assert.rejects(verify({ ...valid, [field]: value })); });
}
test("both valid Google issuer spellings map to one canonical issuer", async () => {
  assert.equal((await verify(valid)).issuer, (await verify({ ...valid, iss: "accounts.google.com" })).issuer);
});
test("a valid signature with an unapproved algorithm cannot authenticate", async () => {
  const ec = await generateKeyPair("ES256");
  const token = await new SignJWT(valid).setProtectedHeader({ alg: "ES256" }).sign(ec.privateKey);
  await assert.rejects(verifyGoogleIdToken({ idToken: token, audience: "client", allowedHostedDomains: ["example.com"], expectedNonceHash: sha256("nonce"), keys: createLocalJWKSet({ keys: [await exportJWK(ec.publicKey)] }) }));
});
test("CSRF compares normalized origins and rejects missing or foreign origins", () => {
  assert.doesNotThrow(() => assertSameOrigin("https://irl.example", "https://irl.example/"));
  assert.throws(() => assertSameOrigin(undefined, "https://irl.example"));
  assert.throws(() => assertSameOrigin("https://evil.example", "https://irl.example"));
});
