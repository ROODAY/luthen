import { expect, test } from "bun:test";
import { signingKeyFromSeed, sign, verifySignature } from "../../src/core/ed25519";
import {
  checkPossession, generateCheckCode, hashCheckCode, looksLikeShareWords, matchesCheckCode, possessionKey, provePossession,
} from "../../src/core/checkin";
import { flat } from "../../src/core/scheme";
import { normalizeShareInput, renderShareFile } from "../../src/core/sharefile";
import { mnemonicToIndices } from "../../src/core/slip39/mnemonic";
import { seal } from "../../src/core/vault";

const hex = (s: string) => Uint8Array.from(s.match(/../g)!, (h) => parseInt(h, 16));
const sealed = await seal(new Uint8Array(4), flat(2, 3), { scryptWorkFactor: 10 });
const [first, second] = sealed.shares.map((s) => s.mnemonic) as [string, string];

test("Ed25519 public keys match RFC 8032 test 1", async () => {
  const key = await signingKeyFromSeed(hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
  expect(key.publicKey).toEqual(hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"));
  const s = await sign(key, "a", "payload");
  expect(await verifySignature(key.publicKey, "a", "payload", s)).toBe(true);
  expect(await verifySignature(key.publicKey, "b", "payload", s)).toBe(false);
});

test("check codes match however they are typed, and nothing else does", () => {
  const code = generateCheckCode();
  expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  const record = hashCheckCode("0A1B-C2D3");
  expect(JSON.stringify(record)).not.toContain("0A1B");
  for (const ok of ["0A1B-C2D3", "oaib c2d3", " 0a1bc2d3 "]) expect(matchesCheckCode(ok, record)).toBe(true);
  for (const no of ["", "0A1B-C2D4", "0A1B", first]) expect(matchesCheckCode(no, record)).toBe(false);
  expect(matchesCheckCode("0A1B-C2D3", { salt: record.salt, hash: "" })).toBe(false);
});

test("share words are recognised so a check-in can refuse them; codes and chat are not", () => {
  expect(looksLikeShareWords(first)).toBe(true);
  expect(looksLikeShareWords(first.split(" ").slice(0, 4).join(", "))).toBe(true);
  expect(looksLikeShareWords(mnemonicToIndices(first).join(" "))).toBe(true);
  for (const no of [generateCheckCode(), "yes", "I still have it"]) expect(looksLikeShareWords(no)).toBe(false);
});

test("an app proves possession of its own share for one challenge", async () => {
  const { publicKey } = await possessionKey(first);
  const proof = await provePossession(first, "challenge-1");
  expect(await checkPossession(publicKey, "challenge-1", proof)).toBe(true);
  expect(await checkPossession(publicKey, "challenge-2", proof)).toBe(false);
  expect(await checkPossession(publicKey, "challenge-1", await provePossession(second, "challenge-1"))).toBe(false);
  expect(await checkPossession(publicKey, "challenge-1", "junk")).toBe(false);
});

test("a share file with a check code still parses to the same share", () => {
  const info = { label: "ann", position: "p", identifier: 1, fileName: "key.age", created: new Date(0), mnemonic: first };
  const file = renderShareFile({ ...info, checkCode: "0A1B-C2D3" });
  expect(file).toContain("Check code: 0A1B-C2D3");
  expect(normalizeShareInput(file)).toBe(first);
  expect(renderShareFile(info)).not.toContain("Check code");
});
