import pg from "pg";
import { loadOperatorConfig } from "@ca/config";
import { credentialKeyring, reencryptCredentials } from "@ca/identity";

// Operator command for credential key rotation. Set the new key as CREDENTIAL_ENCRYPTION_KEY(_ID),
// list the retired keys in CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS, run this, and remove a retired key
// only after it reports remaining=0. It prints counts only, never key material or secrets.
const config = loadOperatorConfig();
const keyring = credentialKeyring({
  activeKeyId: config.credentialEncryptionKeyId,
  activeKey: config.credentialEncryptionKey,
  previousKeys: config.credentialEncryptionPreviousKeys ?? null,
});
const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 2 });
try {
  const result = await reencryptCredentials(pool, { keyring, workerId: "credential-reencrypt" });
  process.stdout.write(`credential re-encryption: reencrypted=${result.reencrypted} failed=${result.failed} remaining=${result.remaining} active=${keyring.activeKeyId}\n`);
  process.exitCode = result.remaining === 0 ? 0 : 2;
} finally {
  await pool.end();
}
