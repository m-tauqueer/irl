-- Credential ciphertext records its envelope format.
-- 1: legacy iv|tag|ciphertext under encryption_key_version, without associated data.
-- 2: keyed envelope bound to scope, account, credential, provider, version and field.
-- Existing rows stay readable as version 1 until they are re-encrypted. New rows must state a version.

ALTER TABLE "credentials"
  ADD COLUMN "envelope_version" SMALLINT NOT NULL DEFAULT 1;

ALTER TABLE "credentials"
  ALTER COLUMN "envelope_version" DROP DEFAULT;

ALTER TABLE "credentials"
  ADD CONSTRAINT "credentials_envelope_version_check"
  CHECK ("envelope_version" IN (1, 2));
