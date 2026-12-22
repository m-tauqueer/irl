import { ConfigError, loadOperatorConfig, type OperatorConfig } from "@ca/config";
import { dependencyReport, openPool } from "@ca/database";
import { checkCredentials, countLostCalls, credentialKeyring, lostProviderCalls, outboundHold } from "@ca/identity";
import { X_LOGIN_PENDING, X_MAX_UNITS, X_OWN_READS, X_PRICING_VERSION, X_USER_UNITS } from "@ca/domain";
import { connectionLossLogger } from "@ca/observability";

// Operator command for the live X test (decision 0023). It talks to the irl database only, never to X.
//   preflight          says yes or no to every condition, and changes nothing
//   count-lost-calls   after a lost answer: counts it as charged in full, so that reading may go on
// It prints counts and irl's own limits, never a secret, a name or a credit balance. Exit 0: ready or done; 2: not yet.
const [command, ...rest] = process.argv.slice(2);
if ((command !== "preflight" && command !== "count-lost-calls") || rest.length > 0) {
  process.stderr.write("usage: x-live.js preflight | count-lost-calls\n");
  process.exit(64);
}

let config: OperatorConfig | undefined;
try { config = loadOperatorConfig(); }
catch (error) {
  process.stdout.write(`no   settings are complete (check: ${error instanceof ConfigError ? error.keys.join(", ") : "unknown"})\n`);
  process.exitCode = 2;
}

if (config) {
  const pool = openPool({ connectionString: config.databaseUrl, max: 2, ...(command === "preflight" ? { options: "-c default_transaction_read_only=on" } : {}) }, connectionLossLogger("worker"));
  try {
    const ready = await dependencyReport(config.databaseUrl);
    if (!ready.migration) {
      process.stdout.write(`no   database is up to date (${ready.database ? "run the migrate step" : "it cannot be reached"})\n`);
      process.exitCode = 2;
    } else if (command === "count-lost-calls") {
      process.stdout.write(`${(await countLostCalls(pool, { provider: "x" })).counted} lost calls are now counted as charged\n`);
    } else await preflight(config);
  } finally { await pool.end(); }

  async function preflight(settings: OperatorConfig): Promise<void> {
    let missing = 0;
    const say = (ok: boolean, what: string, help: string) => { if (!ok) missing += 1; process.stdout.write(`${ok ? "yes" : "no "}  ${what}${ok ? "" : ` (${help})`}\n`); };
    const keyring = credentialKeyring({ activeKeyId: settings.credentialEncryptionKeyId, activeKey: settings.credentialEncryptionKey, previousKeys: settings.credentialEncryptionPreviousKeys ?? null });
    const logins = (await pool.query<{ pending: number; stale: number; active: number }>(
      `SELECT count(*) FILTER (WHERE capability_version = $1 AND expires_at > now() + interval '1 minute')::int AS pending,
              count(*) FILTER (WHERE capability_version = $1 AND (expires_at IS NULL OR expires_at <= now() + interval '1 minute'))::int AS stale,
              count(*) FILTER (WHERE capability_version = $2 AND scope_accounts.connection_status = 'ACTIVE' AND scope_accounts.identity_status = 'VERIFIED')::int AS active
       FROM collector_bindings JOIN credentials ON credentials.binding_id = collector_bindings.id AND credentials.revoked_at IS NULL
       JOIN scope_accounts ON scope_accounts.id = collector_bindings.account_id AND scope_accounts.scope_id = collector_bindings.scope_id
       WHERE collector_bindings.source_kind = 'OFFICIAL_API' AND superseded_at IS NULL AND scope_accounts.platform = 'x'`, [X_LOGIN_PENDING, X_OWN_READS],
    )).rows[0]!;
    // The same conditions admission checks: free, unexpired, recharge seen off, and this price list.
    const allowance = (await pool.query<{ recorded: number; stopped: number; left: string }>(
      `SELECT count(*) FILTER (WHERE usable)::int AS recorded, count(*) FILTER (WHERE stopped_reason IS NOT NULL)::int AS stopped, COALESCE(max(total_units - used) FILTER (WHERE usable), 0)::text AS left
       FROM (SELECT total_units, stopped_reason, disabled_at IS NULL AND funding = 'FREE_GRANT' AND expires_at > now() AND recharge_off_checked_at <= now() AND pricing_version = $1 AS usable,
                    COALESCE((SELECT sum(reserved_quantity) FROM budget_reservations WHERE provider_allowance_id = provider_allowances.id AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN')), 0) AS used
             FROM provider_allowances WHERE provider = 'x') recorded`, [X_PRICING_VERSION],
    )).rows[0]!;
    const limit = (await pool.query<{ units: string; used: string }>(
      `SELECT COALESCE((SELECT provider_unit_limit FROM usage_policies WHERE scope_id IS NULL AND user_id IS NULL ORDER BY effective_version DESC, id LIMIT 1), 0)::text AS units,
              (SELECT COALESCE(sum(reserved_quantity), 0) FROM budget_reservations WHERE allowance_type = 'provider' AND state IN ('PENDING', 'CONFIRMED', 'UNCERTAIN'))::text AS used`,
    )).rows[0]!;
    const closed = (await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM (
         SELECT DISTINCT ON (scope_id, user_id) provider_unit_limit FROM usage_policies
         WHERE scope_id IN (SELECT scope_id FROM scope_accounts WHERE platform = 'x') OR user_id IN (SELECT granted_by_user_id FROM credentials WHERE revoked_at IS NULL)
         ORDER BY scope_id, user_id, effective_version DESC, id) latest WHERE provider_unit_limit <= 0`,
    )).rows[0]!.count;
    const since = (await pool.query<{ since: Date | null }>("SELECT COALESCE((SELECT min(eligible_posts_since) FROM scope_accounts WHERE platform = 'x'), (SELECT deployment_cutoff_at FROM installation_config LIMIT 1)) AS since")).rows[0]!.since;
    const readable = await checkCredentials(pool, keyring);
    const units = BigInt(limit.units), ceiling = units > X_MAX_UNITS ? X_MAX_UNITS : units;
    const left = [ceiling - BigInt(limit.used), BigInt(allowance.left)].reduce((a, b) => a < b ? a : b);
    say(true, "settings are complete and the database is up to date", "");
    say(Boolean(settings.xClientId && settings.xClientSecret), "the X app's id and secret are set", "X_CLIENT_ID, X_CLIENT_SECRET");
    say(!settings.paidCollectionEnabled, "paid collection is off", "PAID_COLLECTION_ENABLED=false");
    say(await outboundHold(pool) === null, "outside calls are not on hold", "outbound:resume");
    say(logins.pending + logins.active > 0, logins.active > 0 ? "an X account is verified" : "an X login is saved and still valid", logins.stale > 0 ? "the saved one has ended: connect X again" : "Accounts, Connect X");
    say(readable.unreadable.length === 0, "saved logins open with the configured key", "CREDENTIAL_ENCRYPTION_KEY");
    say(allowance.recorded > 0, "free credits, their expiry and recharge off are recorded", allowance.stopped > 0 ? "X asked for payment and use was stopped; see the runbook" : "runbook step x-allowance");
    say(units > 0n && units <= X_MAX_UNITS, `the unit limit is between 1 and ${X_MAX_UNITS}`, "runbook step x-limits");
    say(closed === 0, "no scope or person limit for an X account is 0", "raise that provider_unit_limit");
    say(left >= X_USER_UNITS, "units are left for the next call", "the test's limit is used up");
    say(await lostProviderCalls(pool, { provider: "x" }) === 0, "no lost call waits to be counted", "compare with X's usage page, then x:count-lost-calls");
    say(settings.xLiveReads, "reading X is switched on", "X_LIVE_READS=true, the last step");
    process.stdout.write(`${missing === 0 ? "READY" : `NOT READY: ${missing} to do`}. Used ${limit.used} of ${ceiling} units; one unit is US$0.001 at X's published standard price. Nothing was sent to X.\n`);
    process.stdout.write(`Posts published before ${since?.toISOString() ?? "the installation"} are not read. Without a newer original post (no reply, no repost) a reading costs units and shows nothing.\n`);
    process.stdout.write("Only you can see in X's console that credits are free and recharge is off. This command cannot check that.\n");
    if (missing > 0) process.exitCode = 2;
  }
}
