// Ed25519 through Web Crypto, with keys as raw 32-byte values.

// Fixed DER header of a PKCS#8 Ed25519 private key (RFC 8410); the 32-byte seed follows it.
const PKCS8_PREFIX = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

export interface SigningKey {
  privateKey: CryptoKey;
  publicKey: Uint8Array<ArrayBuffer>;
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

export async function signingKeyFromSeed(seed: Uint8Array): Promise<SigningKey> {
  if (seed.length !== 32) throw new Error("an Ed25519 seed is 32 bytes");
  const der = new Uint8Array([...PKCS8_PREFIX, ...seed]);
  try {
    // Web Crypto only reveals the public half through an extractable key, so import twice.
    const readable = await crypto.subtle.importKey("pkcs8", der, "Ed25519", true, ["sign"]);
    const { x } = await crypto.subtle.exportKey("jwk", readable);
    const privateKey = await crypto.subtle.importKey("pkcs8", der, "Ed25519", false, ["sign"]);
    return { privateKey, publicKey: fromBase64Url(x!) };
  } finally {
    der.fill(0);
  }
}

/** Domain-separated: a signature made for one `context` never verifies for another. */
function message(context: string, payload: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(`${context}\0${payload}`));
}

export async function sign(key: SigningKey, context: string, payload: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.sign("Ed25519", key.privateKey, message(context, payload)));
}

export async function verifySignature(
  publicKey: Uint8Array<ArrayBuffer>,
  context: string,
  payload: string,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, signature, message(context, payload));
  } catch {
    return false;
  }
}
