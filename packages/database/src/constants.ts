export const BASELINE_MIGRATION = "20261007113000_baseline" as const;

/** Every migration this version needs; a test compares the list with the migrations directory. */
export const REQUIRED_MIGRATIONS = [
  BASELINE_MIGRATION,
  "20261007143000_login_attempts",
  "20261007160000_phase2_logic_guards",
  "20261007200000_oauth_attempt_binding",
  "20261008110000_credential_grantor",
  "20261221100000_account_identity_evidence",
  "20261221110000_credential_envelope",
  "20261221120000_official_observation_keys",
  "20261221130000_provider_admission",
  "20261221140000_collection_schedule",
  "20261221150000_import_batches",
  "20261221160000_analytics_indexes",
  "20261222100000_report_requests",
  "20261222120000_recovery_and_erasure",
  "20261222140000_live_x_reads",
  "20261223100000_manual_entry",
  "20261224100000_export_file_imports",
] as const;
