// Writes a small vault kit plus its shares, for scripts/interop-vault.py. Usage: make-vault-kit.ts <out-dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { version } from "../package.json";
import {
  certifyDevice, createVaultKey, encryptFile, encryptIndex, flat, kitFiles, sealVaultKey, signManifest, signingKeyFromSeed,
} from "../src/core/index";

const out = process.argv[2];
if (!out) throw new Error("usage: make-vault-kit.ts <out-dir>");
const write = (path: string, data: Uint8Array | string) => {
  mkdirSync(dirname(join(out, path)), { recursive: true });
  writeFileSync(join(out, path), data);
};

const now = new Date();
const key = await createVaultKey();
const plain = { "will.txt": crypto.getRandomValues(new Uint8Array(40_000)), "empty file": new Uint8Array(0) };
const files = await Promise.all(Object.values(plain).map((p) => encryptFile(key.recipient, p)));
const names = Object.fromEntries(Object.keys(plain).map((n, i) => [files[i]!.entry.id, n]));
const index = await encryptIndex(key.recipient, files.map((f) => f.entry), { names, note: "for interop" });
const device = await signingKeyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
const manifest = await signManifest(key.recipient, device, await certifyDevice(key, device.publicKey, now), {
  version: 1, created: now.toISOString(), index: index.entry, files: files.map((f) => f.entry),
});
const sealed = await sealVaultKey(key, flat(2, 3));
const kit = kitFiles({
  keyFile: sealed.ciphertext, manifest, index, files, schemeSummary: "any 2 of 3 shares", identifier: sealed.identifier, version,
});
for (const [path, data] of Object.entries(kit)) write(`kit/${path}`, data);
for (const [name, data] of Object.entries(plain)) write(`plain/${name}`, data);
write("shares.txt", sealed.shares.map((s) => s.mnemonic).join("\n") + "\n");
