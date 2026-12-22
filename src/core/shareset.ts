import { LuthenError } from "./errors";
import type { Scheme } from "./scheme";
import { normalizeShareInput } from "./sharefile";
import type { Sealed } from "./vault";
import { decryptFromVault, encryptToVault, type VaultKey } from "./vaultkey";

// The owner's copy of a share set, so a lost share can be sent again without replacing everyone's.
// It is encrypted to the vault key, and whoever has that key can already read the files.

export interface ShareSet {
  identifier: number;
  scheme: Scheme;
  shares: { label: string; mnemonic: string }[];
}

export async function encryptShareSet(recipient: string, sealed: Sealed, labels: string[]): Promise<Uint8Array> {
  if (labels.length !== sealed.shares.length) throw new Error("one label is needed per share");
  const set: ShareSet = {
    identifier: sealed.identifier,
    scheme: sealed.scheme,
    shares: sealed.shares.map((s, i) => ({ label: labels[i]!, mnemonic: s.mnemonic })),
  };
  return encryptToVault(recipient, new TextEncoder().encode(JSON.stringify(set)));
}

export async function decryptShareSet(key: VaultKey, ciphertext: Uint8Array): Promise<ShareSet> {
  const text = new TextDecoder().decode(await decryptFromVault(key, ciphertext));
  try {
    const set = JSON.parse(text) as ShareSet;
    for (const s of set.shares) normalizeShareInput(s.mnemonic);
    return set;
  } catch {
    throw new LuthenError("INVALID_SHARE", "The saved share set is damaged");
  }
}
