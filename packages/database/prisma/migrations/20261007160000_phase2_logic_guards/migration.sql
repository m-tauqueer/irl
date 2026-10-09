ALTER TABLE login_attempts ADD COLUMN return_path_ciphertext bytea;

-- Command admission is distinct from AI requests and never enables spending.
ALTER TABLE usage_policies ADD COLUMN refresh_request_limit integer NOT NULL DEFAULT 0;
ALTER TABLE usage_policies ADD CONSTRAINT usage_limits_nonnegative CHECK (
  refresh_request_limit >= 0 AND ai_request_limit >= 0 AND ai_token_limit >= 0
);
CREATE INDEX budget_reservations_action_state_idx ON budget_reservations (allowance_type, state, scope_id, actor_user_id);

-- Deleted local policy rows must not become global installation policies.
ALTER TABLE usage_policies DROP CONSTRAINT usage_policies_scope_id_fkey;
ALTER TABLE usage_policies ADD CONSTRAINT usage_policies_scope_id_fkey
  FOREIGN KEY (scope_id) REFERENCES scopes(id) ON DELETE CASCADE ON UPDATE CASCADE;

-- Serialize owner removal even when callers bypass the application service.
CREATE OR REPLACE FUNCTION protect_last_workspace_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  removing_owner boolean;
  scope_lifecycle scope_lifecycle;
  remaining integer;
BEGIN
  removing_owner := OLD.role = 'OWNER' AND OLD.status = 'ACTIVE'
    AND (TG_OP = 'DELETE' OR NEW.role <> 'OWNER' OR NEW.status <> 'ACTIVE' OR NEW.scope_id <> OLD.scope_id);
  IF removing_owner THEN
    SELECT lifecycle INTO scope_lifecycle FROM scopes WHERE id = OLD.scope_id FOR UPDATE;
    IF scope_lifecycle = 'ACTIVE' THEN
      SELECT count(*) INTO remaining FROM memberships
      WHERE scope_id = OLD.scope_id AND role = 'OWNER' AND status = 'ACTIVE' AND user_id <> OLD.user_id;
      IF remaining = 0 THEN RAISE EXCEPTION 'active workspace owner required' USING ERRCODE = '23514'; END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

-- Deactivation is a persistent revocation, not a temporary login check.
CREATE FUNCTION revoke_deactivated_principal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE sessions SET revoked_at = clock_timestamp() WHERE user_id = NEW.id AND revoked_at IS NULL;
  UPDATE invites SET revoked_at = clock_timestamp()
  WHERE invited_by_user_id = NEW.id AND revoked_at IS NULL AND accepted_at IS NULL;
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_revoke_deactivated_principal
  AFTER UPDATE OF status ON users FOR EACH ROW
  WHEN (OLD.status = 'ACTIVE' AND NEW.status <> 'ACTIVE')
  EXECUTE FUNCTION revoke_deactivated_principal();
