export const BASELINE_MIGRATION = "20261007113000_baseline" as const;

export const REQUIRED_MIGRATIONS = [
  BASELINE_MIGRATION,
  "20261007143000_login_attempts",
  "20261007160000_phase2_logic_guards",
] as const;
