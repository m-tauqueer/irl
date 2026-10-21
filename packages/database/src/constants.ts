export const BASELINE_MIGRATION = "20261007113000_baseline" as const;

export const REQUIRED_MIGRATIONS = [
  BASELINE_MIGRATION,
  "20261007143000_login_attempts",
  "20261007160000_phase2_logic_guards",
  "20261007200000_oauth_attempt_binding",
  "20261008110000_credential_grantor",
  "20261221100000_account_identity_evidence",
  "20261221110000_credential_envelope",
  "20261221120000_official_observation_keys",
] as const;
