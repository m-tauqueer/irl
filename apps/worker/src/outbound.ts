import { loadOperatorConfig } from "@ca/config";
import { dependencyReport, openPool } from "@ca/database";
import { checkCredentials, credentialKeyring, holdOutbound, outboundHold, resumeOutbound } from "@ca/identity";
import { connectionLossLogger } from "@ca/observability";

// Operator command for the hold on outside calls: status, hold or resume. A restored installation starts held.
// It prints counts, ids and times, never a key or a secret. Exit 0: done; 2: not allowed yet, or something is missing.
const [command, option, ...rest] = process.argv.slice(2);
const forget = option === "--forget-unreadable";
if (!["status", "hold", "resume"].includes(command ?? "") || (option !== undefined && !(forget && command === "resume")) || rest.length > 0) {
  process.stderr.write("usage: outbound.js status | hold | resume [--forget-unreadable]\n");
  process.exit(64);
}
const config = loadOperatorConfig();
const keyring = credentialKeyring({ activeKeyId: config.credentialEncryptionKeyId, activeKey: config.credentialEncryptionKey, previousKeys: config.credentialEncryptionPreviousKeys ?? null });
const pool = openPool({ connectionString: config.databaseUrl, max: 2 }, connectionLossLogger("worker"));
try {
  const ready = await dependencyReport(config.databaseUrl);
  if (!ready.migration) {
    process.stdout.write(`database: ${ready.database ? "reachable, but its migrations do not match this version; run migrate first" : "not reachable"}\n`);
    process.exitCode = 2;
  } else if (command === "hold") {
    await holdOutbound(pool, { workerId: "outbound-command" });
    process.stdout.write("outside calls: on hold. A call already sent cannot be recalled.\n");
  } else {
    const result = command === "resume" ? await resumeOutbound(pool, { keyring, workerId: "outbound-command", forgetUnreadable: forget }) : { ...await checkCredentials(pool, keyring), forgotten: 0 };
    const hold = await outboundHold(pool);
    process.stdout.write(`outside calls: ${hold ? `on hold since ${hold.since.toISOString()} (${hold.reason})` : "allowed by the hold; switches and limits still apply"}\n`);
    process.stdout.write(`saved logins: ${result.total} in use, ${result.readable} readable with the configured keys, ${result.unreadable.length} not readable\n`);
    if (result.forgotten > 0) process.stdout.write(`${result.forgotten} unreadable logins were removed; their accounts ask to be connected again\n`);
    if (result.unreadable.length > result.forgotten) {
      process.stdout.write("Add the missing key to CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS. If it is lost for good, run resume with --forget-unreadable.\n");
      process.exitCode = 2;
    }
  }
} finally { await pool.end(); }
