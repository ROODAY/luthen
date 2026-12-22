import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from "age-encryption";
import { signingKeyFromSeed, type SigningKey } from "./ed25519";
import { LuthenError } from "./errors";
import { singleShareOpens, type Scheme } from "./scheme";
import { open, seal, type Sealed } from "./vault";

// A vault has one long-lived post-quantum age key. Files are encrypted to its public half, so they can
// change without touching the shares. The private half is sealed into a small key file (`key.age`) with
// the ordinary `seal`, and it is that key file the shares open: replacing the shares means replacing the
// key file, not re-encrypting the files.

export interface VaultKey {
  /** Private: AGE-SECRET-KEY-PQ-1… */
  identity: string;
  /** Public: age1pq1… */
  recipient: string;
}

const IDENTITY_RE = /^AGE-SECRET-KEY-PQ-1[0-9A-Z]+$/;
const utf8 = new TextEncoder();

/** Whether decrypted contents are a vault's private key, which someone opening a kit's key.age alone would get. */
export function isVaultKey(plaintext: Uint8Array): boolean {
  return plaintext.length < 200 && IDENTITY_RE.test(new TextDecoder().decode(plaintext).trim());
}

export async function createVaultKey(): Promise<VaultKey> {
  return vaultKeyFromIdentity(await generateHybridIdentity());
}

/** Accepts the identity as saved by the owner or as recovered from a key file. */
export async function vaultKeyFromIdentity(text: string): Promise<VaultKey> {
  const identity = text.trim();
  try {
    if (!IDENTITY_RE.test(identity)) throw new Error("not a hybrid identity");
    return { identity, recipient: await identityToRecipient(identity) };
  } catch {
    throw new LuthenError("BAD_VAULT_KEY", "This is not a valid vault key");
  }
}

/**
 * Seal the vault key into a new key file with new shares. Calling this again for the same vault key
 * reissues it: the old shares do not open the new key file (they still open any copy of the old one).
 */
export async function sealVaultKey(
  key: VaultKey,
  scheme: Scheme,
  opts: { scryptWorkFactor?: number } = {},
): Promise<Sealed> {
  if (singleShareOpens(scheme)) {
    throw new LuthenError("BAD_SCHEME", "A vault must need at least 2 shares to open");
  }
  const { identity } = await vaultKeyFromIdentity(key.identity);
  const plaintext = utf8.encode(`${identity}\n`);
  try {
    return await seal(plaintext, scheme, opts);
  } finally {
    plaintext.fill(0);
  }
}

export async function openVaultKey(keyFile: Uint8Array, mnemonics: string[]): Promise<VaultKey> {
  const plaintext = await open(keyFile, mnemonics);
  try {
    return await vaultKeyFromIdentity(new TextDecoder().decode(plaintext));
  } finally {
    plaintext.fill(0);
  }
}

/**
 * `recipient` must come from the owner's own device or vault key, never from whoever stores the files:
 * a swapped recipient would encrypt new files to someone else, and nothing here could notice.
 */
export async function encryptToVault(recipient: string, plaintext: Uint8Array): Promise<Uint8Array> {
  const e = new Encrypter();
  try {
    if (!recipient.startsWith("age1pq1")) throw new Error("not a hybrid recipient");
    e.addRecipient(recipient);
  } catch {
    throw new LuthenError("BAD_VAULT_KEY", "This is not a valid vault public key");
  }
  return e.encrypt(plaintext);
}

export async function decryptFromVault(key: VaultKey, ciphertext: Uint8Array): Promise<Uint8Array> {
  const d = new Decrypter();
  d.addIdentity(key.identity);
  try {
    return await d.decrypt(ciphertext);
  } catch {
    throw new LuthenError("DECRYPT_FAILED", "Could not decrypt: the file belongs to another vault, or it is damaged");
  }
}

/** The signing key every device certificate chains to. Whoever recovers the vault key can rederive it. */
export async function rootSigningKey(key: VaultKey): Promise<SigningKey> {
  const seed = hkdf(sha256, utf8.encode(key.identity), undefined, utf8.encode("luthen/vault-root-signing/v1"), 32);
  try {
    return await signingKeyFromSeed(seed);
  } finally {
    seed.fill(0);
  }
}
