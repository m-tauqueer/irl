-- The granting user is recorded separately from scope ownership.
-- Deleting that user keeps the team credential and clears only the grantor.

ALTER TABLE "credentials"
  ADD COLUMN "granted_by_user_id" UUID;

ALTER TABLE "credentials"
  ADD CONSTRAINT "credentials_granted_by_user_id_fkey"
  FOREIGN KEY ("granted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
