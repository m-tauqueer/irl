#!/usr/bin/env python3
"""Real PostgreSQL constraints without a server; concurrency still needs pnpm test."""
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
ASSERTIONS = r"""
CREATE FUNCTION pg_temp.assert_rejected(statement text, expected_state text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = expected_state THEN RETURN; ELSE RAISE; END IF;
  END;
  RAISE EXCEPTION 'expected SQL rejection did not occur';
END;
$$;
INSERT INTO users (id, google_issuer, google_subject, email, hosted_domain) VALUES
('00000000-0000-4000-8000-000000000001', 'https://accounts.google.com', 'owner', 'owner@example.com', 'example.com'),
('00000000-0000-4000-8000-000000000002', 'https://accounts.google.com', 'other', 'other@example.com', 'example.com');
INSERT INTO scopes (id, kind, workspace_name) VALUES
('00000000-0000-4000-8000-000000000010', 'WORKSPACE', 'One'),
('00000000-0000-4000-8000-000000000011', 'WORKSPACE', 'Two');
INSERT INTO memberships (scope_id, user_id, role, status) VALUES
('00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000001', 'OWNER', 'ACTIVE');
SELECT pg_temp.assert_rejected($q$UPDATE memberships SET status = 'REMOVED' WHERE user_id = '00000000-0000-4000-8000-000000000001'$q$, '23514');
SELECT pg_temp.assert_rejected($q$UPDATE memberships SET role = 'ADMIN' WHERE user_id = '00000000-0000-4000-8000-000000000001'$q$, '23514');
SELECT pg_temp.assert_rejected($q$DELETE FROM memberships WHERE user_id = '00000000-0000-4000-8000-000000000001'$q$, '23514');
SELECT pg_temp.assert_rejected($q$UPDATE memberships SET scope_id = '00000000-0000-4000-8000-000000000011' WHERE user_id = '00000000-0000-4000-8000-000000000001'$q$, '23514');
INSERT INTO memberships (scope_id, user_id, role, status) VALUES
('00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000002', 'OWNER', 'ACTIVE');
UPDATE memberships SET role = 'ADMIN' WHERE user_id = '00000000-0000-4000-8000-000000000001';
DO $$ BEGIN
  IF (SELECT count(*) FROM memberships WHERE role = 'OWNER' AND status = 'ACTIVE') <> 1 THEN RAISE EXCEPTION 'ownership transfer lost the last owner'; END IF;
END $$;
INSERT INTO usage_policies (id, enabled_collectors, manual_cooldown, refresh_request_limit, ai_request_limit, ai_token_limit, effective_version)
VALUES ('00000000-0000-4000-8000-000000000020', '[]', '15m', 0, 0, 0, 1);
SELECT pg_temp.assert_rejected($q$UPDATE usage_policies SET refresh_request_limit = -1$q$, '23514');
SELECT pg_temp.assert_rejected($q$UPDATE usage_policies SET ai_request_limit = -1$q$, '23514');
SELECT pg_temp.assert_rejected($q$UPDATE usage_policies SET ai_token_limit = -1$q$, '23514');
DO $$ BEGIN
  IF (SELECT refresh_request_limit FROM usage_policies LIMIT 1) <> 0 THEN RAISE EXCEPTION 'failed policy write changed the allowance'; END IF;
END $$;
INSERT INTO sessions (id, token_hash, user_id, issued_at, idle_expires_at, absolute_expires_at, authentication_domain)
VALUES ('00000000-0000-4000-8000-000000000030', 'fixture-hash', '00000000-0000-4000-8000-000000000001', clock_timestamp(), clock_timestamp() + interval '12 hours', clock_timestamp() + interval '7 days', 'example.com');
INSERT INTO invites (id, scope_id, token_hash, intended_email, role, invited_by_user_id, expires_at)
VALUES ('00000000-0000-4000-8000-000000000031', '00000000-0000-4000-8000-000000000010', 'invite-hash', 'next@example.com', 'MEMBER', '00000000-0000-4000-8000-000000000001', clock_timestamp() + interval '7 days');
UPDATE users SET status = 'DEACTIVATED' WHERE id = '00000000-0000-4000-8000-000000000001';
UPDATE users SET status = 'ACTIVE' WHERE id = '00000000-0000-4000-8000-000000000001';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM sessions WHERE revoked_at IS NULL) THEN RAISE EXCEPTION 'reactivation revived an old session'; END IF;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM invites WHERE revoked_at IS NULL) THEN RAISE EXCEPTION 'reactivation revived an old invitation'; END IF;
END $$;

"""

def main():
    with tempfile.TemporaryDirectory(prefix="irl-schema-check-") as temporary:
        data = str(Path(temporary) / "postgres")
        subprocess.run(["initdb", "-D", data, "-U", "irl", "--auth=trust"], check=True, capture_output=True, text=True, timeout=60)
        migrations = sorted((ROOT / "packages/database/prisma/migrations").glob("*/migration.sql"))
        sql = "\n".join(path.read_text() for path in migrations) + ASSERTIONS
        result = subprocess.run(["postgres", "--single", "-j", "-D", data, "postgres"], input=sql, capture_output=True, text=True, timeout=60)
        if result.returncode or re.search(r"(?:ERROR|FATAL|PANIC):", result.stderr):
            raise RuntimeError(result.stderr or "PostgreSQL assertions failed")
        print(f"{len(migrations)} migrations applied; 11 PostgreSQL owner/allowance/revocation assertions passed (single-user mode).")

if __name__ == "__main__":
    main()
