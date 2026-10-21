-- Official observation keys are stored scoped to their account:
--   sha256 hex of JSON.stringify(["official", scope_id, account_id, provider_key]).
-- Rewrite official rows stored with a raw provider key so a replay matches them instead of inserting a duplicate.
-- Rows already in the hashed form (64 lowercase hex characters) are left alone. A raw row whose hashed form
-- already exists is a duplicate written by the new code; it keeps its raw key so an operator can see and remove it.
-- The JSON text is built by hand so it matches JavaScript JSON.stringify byte for byte (no spaces).

UPDATE "post_snapshots" AS raw
SET "observation_key" = encode(sha256(convert_to(
  '["official",' || to_json(raw."scope_id"::text)::text || ',' || to_json(raw."account_id"::text)::text || ',' || to_json(raw."observation_key")::text || ']',
  'UTF8')), 'hex')
WHERE raw."source_kind" = 'OFFICIAL_API'
  AND raw."observation_key" !~ '^[0-9a-f]{64}$'
  AND NOT EXISTS (
    SELECT 1 FROM "post_snapshots" AS hashed
    WHERE hashed."observation_key" = encode(sha256(convert_to(
      '["official",' || to_json(raw."scope_id"::text)::text || ',' || to_json(raw."account_id"::text)::text || ',' || to_json(raw."observation_key")::text || ']',
      'UTF8')), 'hex')
  );
