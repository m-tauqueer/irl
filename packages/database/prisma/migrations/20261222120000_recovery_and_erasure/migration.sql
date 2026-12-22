-- P08.S02: an installation-wide hold on outside calls, and erasure of a scope or a sign-in (decision 0020).
-- (No blank line follows a semicolon inside a function: the offline check reads one as the end of a statement.)
-- The erasing functions live in the database so the application and a restore run exactly the same steps. A later
-- migration that adds a table with a scope_id must replace erase_scope; a test fails until it does.

-- While the hold is set, no provider or model call may be marked as sent. A restore sets it; an operator clears it.
ALTER TABLE "installation_config"
    ADD COLUMN "outbound_hold_at" TIMESTAMPTZ(3),
    ADD COLUMN "outbound_hold_reason" TEXT;
ALTER TABLE "installation_config" ADD CONSTRAINT "installation_config_hold_check" CHECK (
    ("outbound_hold_at" IS NULL) = ("outbound_hold_reason" IS NULL)
    AND ("outbound_hold_reason" IS NULL OR "outbound_hold_reason" IN ('RESTORED', 'OPERATOR'))
);

-- The application refuses earlier and says why. This is the backstop: every call is marked as sent here first.
CREATE FUNCTION "refuse_dispatch_on_hold"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "installation_config" WHERE "outbound_hold_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'outside calls are on hold' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "budget_reservations_hold" BEFORE UPDATE OF "dispatched_at" ON "budget_reservations"
  FOR EACH ROW WHEN (OLD."dispatched_at" IS NULL AND NEW."dispatched_at" IS NOT NULL) EXECUTE FUNCTION "refuse_dispatch_on_hold"();

-- What was erased: an opaque id, its kind and the time. Never a name, an address, an account or a person's id next
-- to a scope's. Rows stay for the life of the installation, because an old backup can always come back.
CREATE TABLE "erasure_tombstones" (
    "subject_id" UUID NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "erased_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "erasure_tombstones_pkey" PRIMARY KEY ("subject_id"),
    CONSTRAINT "erasure_tombstones_kind_check" CHECK ("subject_kind" IN ('PERSONAL', 'WORKSPACE', 'SIGN_IN'))
);

-- A short-lived question: "do you really want to erase this?" Bound to one person, session and scope.
CREATE TABLE "erasure_confirmations" (
    "id" UUID NOT NULL,
    "scope_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    -- Set while the erasure runs: new requests are refused, so a busy scope cannot keep it waiting. Ignored after two minutes.
    "started_at" TIMESTAMPTZ(3),

    CONSTRAINT "erasure_confirmations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "erasure_confirmations_scope_fkey" FOREIGN KEY ("scope_id") REFERENCES "scopes"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "erasure_confirmations_scope_idx" ON "erasure_confirmations" ("scope_id");

-- Usage already spent must keep counting after an erasure, or erasing a scope would refill every limit. Totals stay
-- as one row per scope id, person, kind and price list, with no account, post, request or operation.
ALTER TABLE "budget_reservations" ADD COLUMN "erased_at" TIMESTAMPTZ(3);
ALTER TABLE "budget_reservations" DROP CONSTRAINT "budget_reservations_provider_shape_check";
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_provider_shape_check" CHECK (
    "erased_at" IS NOT NULL OR "allowance_type" <> 'provider' OR (
        "account_id" IS NOT NULL AND "provider_allowance_id" IS NOT NULL AND "purpose" IN ('DISCOVERY', 'POST_METRICS', 'ACCOUNT_METRICS')
        AND "operation_id" IS NOT NULL AND "attempt" >= 1 AND "lease_until" IS NOT NULL AND "generation" >= 1
    )
) NOT VALID;
ALTER TABLE "budget_reservations" DROP CONSTRAINT "budget_reservations_ai_shape_check";
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_ai_shape_check" CHECK (
    "erased_at" IS NOT NULL OR "allowance_type" <> 'ai_attempt' OR (
        "report_request_id" IS NOT NULL AND "account_id" IS NOT NULL AND "actor_user_id" IS NOT NULL AND "attempt" >= 1 AND "lease_until" IS NOT NULL
        AND "pricing_version" IS NOT NULL AND "reserved_tokens" > 0 AND "reserved_cost_micros" > 0
    )
);
ALTER TABLE "budget_reservations" ADD CONSTRAINT "budget_reservations_erased_check" CHECK (
    "erased_at" IS NULL OR (
        "state" IN ('CONFIRMED', 'UNCERTAIN') AND "account_id" IS NULL AND "purpose" IS NULL AND "operation_id" IS NULL AND "attempt" IS NULL AND "capability_version" IS NULL
        AND "lease_until" IS NULL AND "dispatched_at" IS NULL AND "request_attempt_id" IS NULL AND "generation" IS NULL AND "report_request_id" IS NULL
    )
);

-- Erasing walks these by scope or by parent; without the indexes each deleted parent scans its children.
CREATE INDEX "post_snapshots_collection_run_id_idx" ON "post_snapshots" ("collection_run_id");
CREATE INDEX "post_snapshots_binding_id_idx" ON "post_snapshots" ("binding_id");
CREATE INDEX "account_snapshots_collection_run_id_idx" ON "account_snapshots" ("collection_run_id");
CREATE INDEX "account_snapshots_binding_id_idx" ON "account_snapshots" ("binding_id");
CREATE INDEX "budget_reservations_request_attempt_id_idx" ON "budget_reservations" ("request_attempt_id") WHERE "request_attempt_id" IS NOT NULL;
CREATE INDEX "usage_ledger_entries_attempt_id_idx" ON "usage_ledger_entries" ("attempt_id") WHERE "attempt_id" IS NOT NULL;
CREATE INDEX "report_requests_report_id_idx" ON "report_requests" ("report_id") WHERE "report_id" IS NOT NULL;
CREATE INDEX "credential_refresh_attempts_credential_id_idx" ON "credential_refresh_attempts" ("credential_id");

-- Removes everything a scope holds and leaves a tombstone and usage totals. The caller decided it may happen.
-- Returns false when the scope is not here (any more).
CREATE FUNCTION "erase_scope"("target" uuid, "at" timestamptz) RETURNS boolean
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  erased_kind scope_kind;
  person uuid;
  profiles uuid[];
  limits usage_policies[];
  one_limit usage_policies;
  fresh uuid := gen_random_uuid();
BEGIN
  -- Every write in a scope holds this row in share mode, so none is halfway when this lock is granted, and a later
  -- one finds no scope.
  SELECT kind, personal_owner_user_id INTO erased_kind, person FROM scopes WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE scopes SET lifecycle = 'DELETING' WHERE id = target;
  INSERT INTO budget_reservations (id, request_identity, scope_id, actor_user_id, allowance_type, reserved_quantity, state, estimate_version,
                                   provider_allowance_id, pricing_version, reserved_tokens, reserved_cost_micros, created_at, updated_at, erased_at)
  SELECT gen_random_uuid(), 'erased:' || gen_random_uuid(), target, actor_user_id, allowance_type, sum(reserved_quantity), counted, max(estimate_version),
         provider_allowance_id, pricing_version, sum(reserved_tokens), sum(reserved_cost_micros), at, at, at
  FROM (
    -- A call in flight may be charged, so it counts in full. One that was never sent does not count.
    SELECT *, CASE WHEN state = 'UNCERTAIN' OR (state = 'PENDING' AND dispatched_at IS NOT NULL) THEN 'UNCERTAIN' ELSE 'CONFIRMED' END::reservation_state AS counted
    FROM budget_reservations
    WHERE scope_id = target AND erased_at IS NULL
      AND (state IN ('CONFIRMED', 'UNCERTAIN') OR (state = 'PENDING' AND (dispatched_at IS NOT NULL OR allowance_type IN ('refresh', 'generate_ai'))))
  ) spent
  GROUP BY actor_user_id, allowance_type, counted, provider_allowance_id, pricing_version;
  SELECT array_agg(social_profile_id) INTO profiles FROM scope_accounts WHERE scope_id = target AND social_profile_id IS NOT NULL;
  DELETE FROM usage_ledger_entries WHERE scope_id = target;
  DELETE FROM budget_reservations WHERE scope_id = target AND erased_at IS NULL;
  DELETE FROM report_requests WHERE scope_id = target;
  DELETE FROM analysis_reports WHERE scope_id = target;
  DELETE FROM post_snapshots WHERE scope_id = target;
  DELETE FROM account_snapshots WHERE scope_id = target;
  DELETE FROM request_attempts WHERE scope_id = target;
  DELETE FROM collection_schedules WHERE scope_id = target;
  DELETE FROM import_batches WHERE scope_id = target;
  DELETE FROM collection_runs WHERE scope_id = target;
  DELETE FROM credential_refresh_attempts WHERE scope_id = target;
  DELETE FROM credentials WHERE scope_id = target;
  DELETE FROM account_identity_evidence WHERE scope_id = target;
  DELETE FROM collector_bindings WHERE scope_id = target;
  DELETE FROM posts WHERE scope_id = target;
  DELETE FROM scope_accounts WHERE scope_id = target;
  DELETE FROM social_profiles WHERE id = ANY(profiles);
  DELETE FROM oauth_attempts WHERE scope_id = target;
  DELETE FROM invites WHERE scope_id = target;
  DELETE FROM application_jobs WHERE scope_id = target;
  SELECT array_agg(usage_policies) INTO limits FROM usage_policies WHERE scope_id = target;
  DELETE FROM usage_policies WHERE scope_id = target;
  DELETE FROM memberships WHERE scope_id = target;
  DELETE FROM audit_events WHERE scope_id = target;
  -- Queued commands carry the scope's ids. The queue has its own schema, which a new installation may not have yet.
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    EXECUTE 'DELETE FROM pgboss.job WHERE data ->> ''scopeId'' = $1' USING target::text;
  END IF;
  DELETE FROM scopes WHERE id = target;
  -- A limit the operator set for a Personal scope is not escaped by erasing it: the person's new, empty scope takes
  -- over the limit and what was used under it.
  IF person IS NOT NULL AND limits IS NOT NULL THEN
    INSERT INTO scopes (id, kind, personal_owner_user_id, lifecycle) VALUES (fresh, 'PERSONAL', person, 'ACTIVE');
    FOREACH one_limit IN ARRAY limits LOOP
      one_limit.scope_id := fresh;
      INSERT INTO usage_policies VALUES (one_limit.*);
    END LOOP;
    UPDATE budget_reservations SET scope_id = fresh WHERE scope_id = target;
  END IF;
  INSERT INTO erasure_tombstones (subject_id, subject_kind, erased_at) VALUES (target, erased_kind::text, at) ON CONFLICT (subject_id) DO NOTHING;
  RETURN true;
END;
$$;

-- Removes who a person is: address, Google id, domain, sessions. The empty row stays because other people's workspaces
-- refer to it. The person's Personal scope must be erased first.
CREATE FUNCTION "erase_sign_in"("target" uuid, "at" timestamptz) RETURNS boolean
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  address text;
BEGIN
  SELECT email INTO address FROM users WHERE id = target FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  -- A workspace never loses its last owner this way; a restore reports the ones left with an erased owner.
  UPDATE memberships SET status = 'REMOVED', changed_at = at
  WHERE user_id = target AND status = 'ACTIVE' AND NOT (role = 'OWNER' AND NOT EXISTS (
    SELECT 1 FROM memberships other WHERE other.scope_id = memberships.scope_id AND other.user_id <> target AND other.role = 'OWNER' AND other.status = 'ACTIVE'));
  UPDATE invites SET revoked_at = COALESCE(revoked_at, CASE WHEN accepted_at IS NULL THEN at END), intended_email = ''
  WHERE accepted_by_user_id = target OR lower(intended_email) = lower(address);
  UPDATE users SET google_issuer = 'erased', google_subject = target::text, email = '', hosted_domain = '', status = 'DEACTIVATED', last_login_at = NULL WHERE id = target;
  DELETE FROM oauth_attempts WHERE actor_user_id = target;
  UPDATE budget_reservations SET actor_user_id = NULL WHERE actor_user_id = target AND erased_at IS NOT NULL;
  DELETE FROM sessions WHERE user_id = target;
  INSERT INTO erasure_tombstones (subject_id, subject_kind, erased_at) VALUES (target, 'SIGN_IN', at) ON CONFLICT (subject_id) DO NOTHING;
  RETURN true;
END;
$$;

-- Run by scripts/restore.sh in the same transaction as the restored rows, so nobody sees them without it. What was
-- open at the backup may have gone further afterwards, so nothing is run again: calls count as possibly charged,
-- work is closed, and old sessions and invitations end.
CREATE FUNCTION "settle_after_restore"("at" timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE installation_config SET outbound_hold_at = at, outbound_hold_reason = 'RESTORED';
  IF NOT FOUND THEN RAISE EXCEPTION 'the backup holds no installation record, so outside calls cannot be held'; END IF;
  UPDATE budget_reservations SET state = 'UNCERTAIN', updated_at = at WHERE state = 'PENDING' AND allowance_type IN ('provider', 'ai_attempt');
  UPDATE request_attempts SET reconciliation_state = 'UNCERTAIN', outcome = 'RESTORED' WHERE reconciliation_state = 'PENDING';
  UPDATE report_requests SET state = 'FAILED', failure_code = 'UNCERTAIN', updated_at = at WHERE state IN ('QUEUED', 'RUNNING');
  UPDATE collection_runs SET state = 'FAILED', failure_reason = 'RESTORED', finished_at = at WHERE state IN ('PENDING', 'RUNNING');
  UPDATE application_jobs SET state = 'FAILED', updated_at = at WHERE state IN ('PENDING', 'RUNNING');
  UPDATE sessions SET revoked_at = at WHERE revoked_at IS NULL;
  UPDATE invites SET revoked_at = at WHERE revoked_at IS NULL AND accepted_at IS NULL;
  DELETE FROM login_attempts;
  DELETE FROM oauth_attempts;
  DELETE FROM erasure_confirmations;
  IF to_regclass('pgboss.job') IS NOT NULL THEN
    EXECUTE 'UPDATE pgboss.job SET state = ''cancelled'', completed_on = $1 WHERE state IN (''created'', ''retry'', ''active'')' USING at;
  END IF;
  INSERT INTO audit_events (id, worker_id, action, target_ids, metadata, created_at) VALUES (gen_random_uuid(), 'restore', 'installation.restored', '[]', '{}', at);
END;
$$;
