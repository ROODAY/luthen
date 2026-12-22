import {
  certifyDevice, createVaultKey, encryptFile, encryptIndex, signManifest, type EncryptedFile,
} from "../src/core/index";
import { signingKeyFromSeed } from "../src/core/ed25519";
import { kitFiles } from "../src/core/kit";
import { flat } from "../src/core/scheme";
import { sealVaultKey } from "../src/core/vaultkey";

export interface TestKit {
  /** Path in the kit -> contents. */
  files: Record<string, Uint8Array | string>;
  /** Any two of these three open it. */
  shares: string[];
  /** Path in the kit of the encrypted file with this real name. */
  pathOf: (name: string) => string;
}

/** A 2-of-3 vault kit holding `plain` (real name -> text), with a fast key file. */
export async function makeKit(plain: Record<string, string>, note?: string): Promise<TestKit> {
  const now = new Date("2026-12-21T00:00:00Z");
  const key = await createVaultKey();
  const ids = new Map<string, string>();
  const files: EncryptedFile[] = [];
  for (const [name, text] of Object.entries(plain)) {
    const f = await encryptFile(key.recipient, new TextEncoder().encode(text));
    ids.set(name, f.entry.id);
    files.push(f);
  }
  const entries = files.map((f) => f.entry);
  const names = Object.fromEntries([...ids].map(([name, id]) => [id, name]));
  const index = await encryptIndex(key.recipient, entries, { names, note });
  const device = await signingKeyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
  const manifest = await signManifest(key.recipient, device, await certifyDevice(key, device.publicKey, now), {
    version: 3, created: now.toISOString(), index: index.entry, files: entries,
  });
  const sealed = await sealVaultKey(key, flat(2, 3), { scryptWorkFactor: 10 });
  return {
    files: kitFiles({
      keyFile: sealed.ciphertext, manifest, index, files,
      schemeSummary: "any 2 of 3 shares", identifier: sealed.identifier, version: "test",
    }),
    shares: sealed.shares.map((s) => s.mnemonic),
    pathOf: (name) => `files/${ids.get(name)!}.age`,
  };
}
