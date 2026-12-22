import { expect, test } from "bun:test";
import { renderVaultRecovery } from "../../src/core/kit";
import { WORDLIST } from "../../src/core/slip39/wordlist";
import { createVaultKey, sealVaultKey } from "../../src/core/vaultkey";
import { makeKit } from "../kit";

test("what a kit's instructions say about shares and files is true", async () => {
  const { files, shares } = await makeKit({ "a.txt": "a" });
  const text = files["RECOVERY.md"] as string;
  for (const path of Object.keys(files)) expect(text).toContain(path.startsWith("files/") ? "files/RANDOM-NAME.age" : path === "RECOVERY.md" ? "# Recovering" : `\`${path}\``);
  // "number 2 is line 3"
  expect((files["slip39-wordlist.txt"] as string).split("\n")[2]).toBe("acne");
  expect(WORDLIST[2]).toBe("acne");
  const grouped = await sealVaultKey(await createVaultKey(), { groupThreshold: 2, groups: [{ threshold: 1, count: 1 }, { threshold: 2, count: 3 }] }, { scryptWorkFactor: 2 });
  for (const set of [shares, grouped.shares.map((s) => s.mnemonic)]) {
    expect(new Set(set.map((s) => s.split(" ").slice(0, 2).join(" "))).size).toBe(1);
  }
  // Backslashes must survive the template.
  expect(renderVaultRecovery({ schemeSummary: "x", identifier: 1, version: "x" })).toContain("luthen-recovery\\Scripts\\shamir");
});
