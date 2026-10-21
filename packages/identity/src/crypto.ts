import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { inspect } from "node:util";

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

function aesKey(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) throw new Error("encryption key must be 32 bytes");
  return key;
}

// Short-lived attempt secrets (PKCE verifiers, return paths) use the active key without a binding.
export function encryptString(keyBase64: string, plaintext: string): Buffer {
  return sealGcm(aesKey(keyBase64), plaintext);
}

function sealGcm(key: Buffer, plaintext: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptString(keyBase64: string, payload: Buffer): string {
  return openGcm(aesKey(keyBase64), payload, null);
}

function openGcm(key: Buffer, payload: Buffer, associatedData: Buffer | null): string {
  if (payload.length < 28) throw new Error("ciphertext is malformed");
  const decipher = createDecipheriv("aes-256-gcm", key, payload.subarray(0, 12));
  if (associatedData) decipher.setAAD(associatedData);
  decipher.setAuthTag(payload.subarray(12, 28));
  return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString("utf8");
}

const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;

// Key material lives only in this module-private map; the keyring object exposes ids, never keys.
const KEY_MATERIAL = new WeakMap<CredentialKeyring, ReadonlyMap<string, Buffer>>();

function material(keyring: CredentialKeyring): ReadonlyMap<string, Buffer> {
  const keys = KEY_MATERIAL.get(keyring);
  if (!keys) throw new Error("credential keyring is invalid");
  return keys;
}

/**
 * Credential keys by id. The active key encrypts; every listed key decrypts.
 * Key material never appears in JSON, inspection, error messages or a public accessor.
 */
export class CredentialKeyring {
  readonly activeKeyId: string;

  constructor(activeKeyId: string, keys: ReadonlyMap<string, Buffer>) {
    const checked = new Map<string, Buffer>();
    for (const [id, key] of keys) {
      if (!KEY_ID.test(id) || Buffer.byteLength(id, "utf8") > 64 || key.length !== 32) throw new Error("credential keyring is invalid");
      checked.set(id, Buffer.from(key));
    }
    if (!checked.has(activeKeyId)) throw new Error("credential keyring is invalid");
    this.activeKeyId = activeKeyId;
    KEY_MATERIAL.set(this, checked);
  }

  keyIds(): string[] {
    return [...material(this).keys()];
  }

  /** Encrypt a short-lived attempt secret (PKCE verifier, return path) under the active key. */
  sealAttemptSecret(plaintext: string): Buffer {
    return sealGcm(material(this).get(this.activeKeyId)!, plaintext);
  }

  /** Open a short-lived attempt secret written under the active or a previous key. */
  openAttemptSecret(payload: Buffer): string {
    for (const key of material(this).values()) {
      try {
        return openGcm(key, payload, null);
      } catch {
        // Try the next key; a rotation may have happened while the attempt was open.
      }
    }
    throw new Error("attempt secret cannot be opened");
  }

  toJSON(): { activeKeyId: string; keyIds: string[] } {
    return { activeKeyId: this.activeKeyId, keyIds: this.keyIds() };
  }

  [inspect.custom](): string {
    return `CredentialKeyring(active=${this.activeKeyId}, keys=${this.keyIds().join(",")})`;
  }
}

/**
 * Build a keyring from the active key and an optional `id:base64key,id:base64key` list of previous keys.
 * Throws without echoing any key material.
 */
export function credentialKeyring(input: { activeKeyId: string; activeKey: string; previousKeys?: string | null }): CredentialKeyring {
  const invalid = () => new Error("credential keyring is invalid");
  if (!KEY_ID.test(input.activeKeyId)) throw invalid();
  const keys = new Map<string, Buffer>();
  try {
    keys.set(input.activeKeyId, aesKey(input.activeKey));
  } catch {
    throw invalid();
  }
  for (const entry of (input.previousKeys ?? "").split(",").map((item) => item.trim()).filter(Boolean)) {
    const separator = entry.indexOf(":");
    const id = entry.slice(0, separator);
    if (separator < 1 || !KEY_ID.test(id) || keys.has(id)) throw invalid();
    try {
      keys.set(id, aesKey(entry.slice(separator + 1)));
    } catch {
      throw invalid();
    }
  }
  return new CredentialKeyring(input.activeKeyId, keys);
}

/** What a credential ciphertext is bound to. Moving it to another row, field or version fails closed. */
export interface CredentialBinding {
  scopeId: string;
  accountId: string;
  credentialId: string;
  provider: string;
  credentialVersion: number;
  field: "access" | "refresh";
}

/** 1: legacy `iv|tag|ciphertext` under the row's key id, no binding. 2: keyed envelope with associated data. */
export const CREDENTIAL_ENVELOPE_VERSION = 2;

function associatedData(binding: CredentialBinding): Buffer {
  return Buffer.from(JSON.stringify([
    "irl-credential", CREDENTIAL_ENVELOPE_VERSION, binding.scopeId, binding.accountId, binding.credentialId,
    binding.provider, binding.credentialVersion, binding.field,
  ]), "utf8");
}

/** Envelope v2: [2][key id length][key id][iv 12][tag 16][ciphertext]. Always uses the active key. */
export function sealCredential(keyring: CredentialKeyring, binding: CredentialBinding, plaintext: string): Buffer {
  const keyId = Buffer.from(keyring.activeKeyId, "utf8");
  // Key ids are at most 64 bytes, so the one-byte length cannot wrap.
  if (keyId.length < 1 || keyId.length > 64) throw new Error("credential keyring is invalid");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", material(keyring).get(keyring.activeKeyId)!, iv);
  cipher.setAAD(associatedData(binding));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([CREDENTIAL_ENVELOPE_VERSION, keyId.length]), keyId, iv, cipher.getAuthTag(), ciphertext]);
}

/**
 * Open a stored credential. Any mismatch of key, binding, header or envelope version throws.
 * Legacy envelope 1 carries no binding, so it is readable only by the re-encryption path.
 */
export function openCredential(
  keyring: CredentialKeyring,
  binding: CredentialBinding,
  payload: Buffer,
  stored: { envelopeVersion: number; keyId: string },
  options: { allowLegacy?: boolean } = {},
): string {
  if (stored.envelopeVersion === 1) {
    if (!options.allowLegacy) throw new Error("legacy credential must be re-encrypted");
    const legacy = material(keyring).get(stored.keyId);
    if (!legacy) throw new Error("credential key is unavailable");
    return openGcm(legacy, payload, null);
  }
  if (stored.envelopeVersion !== CREDENTIAL_ENVELOPE_VERSION || payload.length < 2 || payload[0] !== CREDENTIAL_ENVELOPE_VERSION) {
    throw new Error("credential envelope is unsupported");
  }
  const keyIdLength = payload[1]!;
  const keyId = payload.subarray(2, 2 + keyIdLength).toString("utf8");
  if (keyId !== stored.keyId) throw new Error("credential key id does not match");
  const key = material(keyring).get(keyId);
  if (!key) throw new Error("credential key is unavailable");
  return openGcm(key, payload.subarray(2 + keyIdLength), associatedData(binding));
}
