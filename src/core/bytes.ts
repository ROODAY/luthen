import { sha256 } from "@noble/hashes/sha2.js";

const utf8 = new TextEncoder();

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

/** Strict: returns undefined for anything that `toBase64` would not have produced. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    return toBase64(bytes) === text ? bytes : undefined;
  } catch {
    return undefined;
  }
}

export function sha256Hex(data: Uint8Array | string): string {
  const digest = sha256(typeof data === "string" ? utf8.encode(data) : data);
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}
