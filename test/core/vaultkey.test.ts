import { expect, test } from "bun:test";
import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { flat } from "../../src/core/scheme";
import { decodeMnemonic, encodeMnemonic } from "../../src/core/slip39/mnemonic";
import { decryptShareSet, encryptShareSet } from "../../src/core/shareset";
import {
  createVaultKey, decryptFromVault, encryptToVault, openVaultKey, rootSigningKey, sealVaultKey, vaultKeyFromIdentity,
} from "../../src/core/vaultkey";

const fast = { scryptWorkFactor: 10 };
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const words = (s: { shares: { mnemonic: string }[] }, ...i: number[]) => i.map((n) => s.shares[n]!.mnemonic);

test("any quorum opens the key file, which opens files encrypted with only the public key", async () => {
  const key = await createVaultKey();
  expect(key.recipient).toStartWith("age1pq1");
  const file = await encryptToVault(key.recipient, bytes("hello"));
  const sealed = await sealVaultKey(key, flat(2, 3), fast);
  for (const pair of [[0, 1], [0, 2], [1, 2]]) {
    const opened = await openVaultKey(sealed.ciphertext, words(sealed, ...pair));
    expect(opened).toEqual(key);
    expect(text(await decryptFromVault(opened, file))).toBe("hello");
  }
  await expect(openVaultKey(sealed.ciphertext, words(sealed, 0))).rejects.toMatchObject({ code: "NOT_ENOUGH_SHARES" });
});

test("reissuing replaces the shares without touching files", async () => {
  const key = await createVaultKey();
  const file = await encryptToVault(key.recipient, bytes("hello"));
  const before = await sealVaultKey(key, flat(2, 3), fast);
  const after = await sealVaultKey(key, flat(3, 4), fast);
  const opened = await openVaultKey(after.ciphertext, words(after, 0, 1, 3));
  expect(text(await decryptFromVault(opened, file))).toBe("hello");
  await expect(openVaultKey(after.ciphertext, words(before, 0, 1))).rejects.toMatchObject({ code: "DECRYPT_FAILED" });
  await expect(openVaultKey(after.ciphertext, [...words(before, 0), ...words(after, 0, 1)])).rejects.toThrow();
  // Documented limit: the old shares still open any copy of the old key file.
  expect(await openVaultKey(before.ciphertext, words(before, 0, 1))).toEqual(key);
});

test("a scheme one share can open is refused", async () => {
  const key = await createVaultKey();
  await expect(sealVaultKey(key, flat(1, 3), fast)).rejects.toMatchObject({ code: "BAD_SCHEME" });
});

test("only a hybrid identity is accepted as a vault key", async () => {
  const key = await createVaultKey();
  expect(await vaultKeyFromIdentity(`  ${key.identity}\n`)).toEqual(key);
  for (const bad of ["", "hello", key.recipient, key.identity.slice(0, -1), "AGE-SECRET-KEY-1QQQQ"]) {
    await expect(vaultKeyFromIdentity(bad)).rejects.toMatchObject({ code: "BAD_VAULT_KEY" });
  }
});

test("another vault's key cannot decrypt, and has another signing key", async () => {
  const [a, b] = [await createVaultKey(), await createVaultKey()];
  await expect(decryptFromVault(b, await encryptToVault(a.recipient, bytes("x")))).rejects.toMatchObject({ code: "DECRYPT_FAILED" });
  expect((await rootSigningKey(a)).publicKey).toEqual((await rootSigningKey({ ...a })).publicKey);
  expect((await rootSigningKey(a)).publicKey).not.toEqual((await rootSigningKey(b)).publicKey);
});

test("the owner's share set gives back the same shares", async () => {
  const key = await createVaultKey();
  const sealed = await sealVaultKey(key, flat(2, 3), fast);
  const stored = await encryptShareSet(key.recipient, sealed, ["ann", "bob", "cat"]);
  const set = await decryptShareSet(key, stored, sealed.ciphertext);
  expect(set.identifier).toBe(sealed.identifier);
  expect(set.shares.map((s) => s.label)).toEqual(["ann", "bob", "cat"]);
  expect(await openVaultKey(sealed.ciphertext, [set.shares[2]!.mnemonic, set.shares[0]!.mnemonic])).toEqual(key);
});

test("a share set that would not open this vault is refused", async () => {
  const key = await createVaultKey();
  const labels = ["ann", "bob", "cat"];
  const sealed = await sealVaultKey(key, flat(2, 3), fast);
  const refused = async (set: Uint8Array, keyFile = sealed.ciphertext) =>
    expect(decryptShareSet(key, set, keyFile)).rejects.toMatchObject({ code: "INVALID_SHARE" });
  const change = async (f: (set: any) => void) => {
    const set = {
      identifier: sealed.identifier, scheme: sealed.scheme,
      shares: sealed.shares.map((s, i) => ({ label: labels[i], mnemonic: s.mnemonic })),
    };
    f(set);
    return encryptToVault(key.recipient, bytes(JSON.stringify(set)));
  };
  await decryptShareSet(key, await change(() => {}), sealed.ciphertext); // The unchanged set is fine.

  // Written by someone who only knows the public key, alone or with a matching forged key file.
  const attacker = await sealVaultKey(await createVaultKey(), flat(2, 3), fast);
  await refused(await encryptShareSet(key.recipient, attacker, labels));
  await refused(await encryptShareSet(key.recipient, attacker, labels), attacker.ciphertext);
  // An old set with a reissued key file.
  const reissued = await sealVaultKey(key, flat(2, 3), fast);
  await refused(await encryptShareSet(key.recipient, sealed, labels), reissued.ciphertext);
  // Damaged.
  await refused(await encryptToVault(key.recipient, bytes("{}")));
  await refused(await change((s) => s.shares.pop()));
  await refused(await change((s) => s.shares.reverse()));
  await refused(await change((s) => delete s.shares[1].label));
  await refused(await change((s) => (s.identifier += 1)));
  await refused(await change((s) => (s.shares[2].mnemonic = s.shares[2].mnemonic.replace(/^\w+/, "academic"))));
  // Valid checksum, wrong value, and beyond the first quorum: only checking every share finds it.
  await refused(await change((s) => {
    const share = decodeMnemonic(s.shares[2].mnemonic);
    share.value[5]! ^= 1;
    s.shares[2].mnemonic = encodeMnemonic(share);
  }));
});

test("keys that would make an unrecoverable or weaker vault are refused", async () => {
  await expect(sealVaultKey({ identity: "", recipient: "" }, flat(2, 3), fast)).rejects.toMatchObject({ code: "BAD_VAULT_KEY" });
  const classic = await identityToRecipient(await generateX25519Identity());
  for (const r of [classic, "", "age1pq1junk"]) {
    await expect(encryptToVault(r, bytes("x"))).rejects.toMatchObject({ code: "BAD_VAULT_KEY" });
  }
});
