import { beforeAll, expect, test } from "bun:test";
import { signingKeyFromSeed, type SigningKey } from "../../src/core/ed25519";
import {
  certifyDevice, checkFileName, decryptListed, encryptFile, encryptIndex, readIndex, signManifest, verifyManifest,
  type DeviceCertificate, type EncryptedFile,
} from "../../src/core/manifest";
import { createVaultKey, encryptToVault, type VaultKey } from "../../src/core/vaultkey";

const bytes = (s: string) => new TextEncoder().encode(s);
const now = new Date("2026-12-21T00:00:00Z");
const newDevice = () => signingKeyFromSeed(crypto.getRandomValues(new Uint8Array(32)));

let key: VaultKey, device: SigningKey, cert: DeviceCertificate, a: EncryptedFile, b: EncryptedFile, index: EncryptedFile;
let text: string;

const manifestOf = (files: EncryptedFile[], idx = index, version = 1) =>
  ({ version, created: now.toISOString(), index: idx.entry, files: files.map((f) => f.entry) });

beforeAll(async () => {
  key = await createVaultKey();
  device = await newDevice();
  cert = await certifyDevice(key, device.publicKey, now);
  a = await encryptFile(key.recipient, bytes("first"));
  b = await encryptFile(key.recipient, bytes("second"));
  index = await encryptIndex(key.recipient, { names: { [a.entry.id]: "a.txt", [b.entry.id]: "b.txt" }, note: "hi" });
  text = await signManifest(key.recipient, device, cert, manifestOf([a, b]));
});

const refused = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: "BAD_MANIFEST" });

test("a signed manifest verifies and its files and names can be read", async () => {
  const m = await verifyManifest(key, text);
  expect(m).toEqual(manifestOf([a, b]));
  expect(new TextDecoder().decode(await decryptListed(key, m.files[0]!, a.ciphertext))).toBe("first");
  expect(await readIndex(key, m, index.ciphertext)).toEqual({
    names: { [a.entry.id]: "a.txt", [b.entry.id]: "b.txt" }, note: "hi",
  });
  expect(text).not.toContain("a.txt");
});

test("changes to the signed list are refused", async () => {
  const outer = JSON.parse(text);
  const payload = JSON.parse(outer.payload);
  for (const change of [{ version: 9 }, { files: [] }, { files: [payload.files[0]] }]) {
    await refused(verifyManifest(key, JSON.stringify({ ...outer, payload: JSON.stringify({ ...payload, ...change }) })));
  }
  await refused(verifyManifest(key, "not json"));
  await refused(verifyManifest(key, JSON.stringify({ ...outer, format: "other" })));
  await refused(verifyManifest(key, JSON.stringify({ ...outer, signature: "" })));
});

test("someone with only the public key cannot sign for the vault", async () => {
  const attacker = await newDevice();
  const other = await createVaultKey();
  // Reusing the real certificate, certifying themselves, or using a certificate from another vault.
  await refused(verifyManifest(key, await signManifest(key.recipient, attacker, cert, manifestOf([a]))));
  const forged = await certifyDevice({ ...other, recipient: key.recipient }, attacker.publicKey, now);
  await refused(verifyManifest(key, await signManifest(key.recipient, attacker, forged, manifestOf([a]))));
  await refused(verifyManifest(other, text));
});

test("a certificate signature cannot be replayed as a manifest signature", async () => {
  const outer = JSON.parse(text);
  await refused(verifyManifest(key, JSON.stringify({ ...outer, payload: cert.payload, signature: cert.signature })));
});

test("a swapped file is refused even though it decrypts", async () => {
  const fake = await encryptToVault(key.recipient, bytes("first"));
  await refused(decryptListed(key, a.entry, fake));
  await refused(decryptListed(key, a.entry, b.ciphertext));
});

test("malformed lists are refused before signing", async () => {
  const sign = (m: ReturnType<typeof manifestOf>) => signManifest(key.recipient, device, cert, m);
  await refused(sign(manifestOf([a, a])));
  await refused(sign(manifestOf([a], index, 0)));
  await refused(sign({ ...manifestOf([a]), files: [{ ...a.entry, id: "../../etc/passwd" }] }));
});

test("the index must name every file, safely and distinctly", async () => {
  const check = async (names: Record<string, string>) => {
    // Bypasses encryptIndex, as a faulty or hostile client would.
    const idx = await encryptFile(key.recipient, bytes(JSON.stringify({ names })));
    const m = await verifyManifest(key, await signManifest(key.recipient, device, cert, manifestOf([a, b], idx)));
    return readIndex(key, m, idx.ciphertext);
  };
  await refused(check({ [a.entry.id]: "a.txt" }));
  await refused(check({ [a.entry.id]: "a.txt", [b.entry.id]: "../b" }));
  await refused(check({ [a.entry.id]: "Same.txt", [b.entry.id]: "same.TXT" }));
  await refused(encryptIndex(key.recipient, { names: { x: "a/b" } }));
  for (const name of ["", ".", "..", "a/b", "a\\b", "a\nb"]) expect(checkFileName(name)).toBeDefined();
  expect(checkFileName("Résumé (final).pdf")).toBeUndefined();
});
