import { hkdf } from "@noble/hashes/hkdf.js";
import { scrypt } from "@noble/hashes/scrypt.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { fromBase64, toBase64 } from "./bytes";
import { sign, signingKeyFromSeed, verifySignature, type SigningKey } from "./ed25519";
import { decodeMnemonic } from "./slip39/mnemonic";
import { WORDLIST } from "./slip39/wordlist";

// Ways for a holder to show they still have their share without ever typing its words.

// Crockford base32: no I, L, O or U, so a code survives being read aloud or copied by hand.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, dkLen: 32 };

/** A random code stored next to a share but unrelated to it, so revealing it reveals nothing. */
export function generateCheckCode(): string {
  const chars = Array.from(crypto.getRandomValues(new Uint8Array(CODE_LENGTH)), (b) => ALPHABET[b & 31]!);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

function normalizeCode(input: string): string | undefined {
  const code = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : undefined;
}

export interface CheckCodeRecord {
  salt: string;
  hash: string;
}

export function hashCheckCode(code: string): CheckCodeRecord {
  const normal = normalizeCode(code);
  if (!normal) throw new Error("not a check code");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: toBase64(salt), hash: toBase64(scrypt(normal, salt, SCRYPT)) };
}

export function matchesCheckCode(input: string, record: CheckCodeRecord): boolean {
  const code = normalizeCode(input);
  const salt = fromBase64(record.salt);
  const expected = fromBase64(record.hash);
  if (!code || !salt || expected?.length !== SCRYPT.dkLen) return false;
  const actual = scrypt(code, salt, SCRYPT);
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i]! ^ expected[i]!;
  return diff === 0;
}

const WORDS = new Set(WORDLIST);

/** True when text looks like part of a share, so a check-in can refuse it before it is sent anywhere. */
export function looksLikeShareWords(text: string): boolean {
  const tokens = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const words = tokens.filter((t) => WORDS.has(t)).length;
  const indices = tokens.filter((t) => /^\d{1,4}$/.test(t) && Number(t) < WORDLIST.length).length;
  return words >= 3 || indices >= 6;
}

const POSSESSION_CONTEXT = "luthen/share-possession/v1";

/** For apps that store the share: a key only the share's holder can derive. Register its public half. */
export async function possessionKey(mnemonic: string): Promise<SigningKey> {
  const { value } = decodeMnemonic(mnemonic);
  const seed = hkdf(sha256, value, undefined, new TextEncoder().encode(POSSESSION_CONTEXT), 32);
  try {
    return await signingKeyFromSeed(seed);
  } finally {
    seed.fill(0);
    value.fill(0);
  }
}

export async function provePossession(mnemonic: string, challenge: string): Promise<string> {
  return toBase64(await sign(await possessionKey(mnemonic), POSSESSION_CONTEXT, challenge));
}

export async function checkPossession(
  publicKey: Uint8Array<ArrayBuffer>,
  challenge: string,
  proof: string,
): Promise<boolean> {
  const signature = fromBase64(proof);
  return signature !== undefined && verifySignature(publicKey, POSSESSION_CONTEXT, challenge, signature);
}
