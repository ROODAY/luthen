import { LuthenError } from "./errors";
import { totalShares, validateScheme, type Scheme } from "./scheme";
import { decodeMnemonic } from "./slip39/mnemonic";
import { verify, type Sealed } from "./vault";
import { decryptFromVault, encryptToVault, openVaultKey, type VaultKey } from "./vaultkey";

// The owner's copy of a share set, so a lost share can be sent again without replacing everyone's.
// It is encrypted to the vault key, and whoever has that key can already read the files.

export interface ShareSet {
  identifier: number;
  scheme: Scheme;
  /** In scheme order: every member of group 1, then group 2, and so on. */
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

/** Checks the shape, and that the shares are exactly the ones the scheme describes, in order. */
function parseShareSet(text: string): ShareSet {
  const { identifier, scheme, shares } = JSON.parse(text) as ShareSet;
  validateScheme(scheme);
  if (shares.length !== totalShares(scheme)) throw new Error("wrong number of shares");
  let i = 0;
  scheme.groups.forEach(({ threshold, count }, group) => {
    for (let member = 0; member < count; member++) {
      const { label, mnemonic } = shares[i++]!;
      const s = decodeMnemonic(mnemonic);
      const matches =
        typeof label === "string" && s.identifier === identifier &&
        s.groupThreshold === scheme.groupThreshold && s.groupCount === scheme.groups.length &&
        s.groupIndex === group && s.memberIndex === member && s.memberThreshold === threshold;
      if (!matches) throw new Error("a share does not match the scheme");
    }
  });
  return { identifier, scheme, shares: shares.map(({ label, mnemonic }) => ({ label, mnemonic })) };
}

/**
 * Anyone who knows the public key could have written this file, so the shares are only returned once every
 * one of them is shown to open `keyFile`, and `keyFile` to hold this very vault key. Pass the key file
 * that is in use now: an old share set is only valid with the old key file.
 */
export async function decryptShareSet(key: VaultKey, ciphertext: Uint8Array, keyFile: Uint8Array): Promise<ShareSet> {
  const text = new TextDecoder().decode(await decryptFromVault(key, ciphertext));
  try {
    const set = parseShareSet(text);
    const mnemonics = set.shares.map((s) => s.mnemonic);
    await verify(keyFile, mnemonics);
    if ((await openVaultKey(keyFile, mnemonics)).identity !== key.identity) throw new Error("another vault key");
    return set;
  } catch {
    throw new LuthenError("INVALID_SHARE", "The saved shares are damaged, or do not match this vault's key file");
  }
}
