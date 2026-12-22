import { beforeAll, expect, test } from "bun:test";
import { addFiles, EMPTY_INPUTS, type InputFile } from "../../src/core/inputs";
import { zipFiles } from "../../src/core/zip";
import { makeKit, type TestKit } from "../kit";

const enc = new TextEncoder();
const created = new Date("2026-01-02T00:00:00Z");
let one: TestKit, two: TestKit;

beforeAll(async () => {
  one = await makeKit({ "a.txt": "first", "b.txt": "second" });
  two = await makeKit({ "c.txt": "third" });
});

const inFolder = (k: TestKit, dir: string): InputFile[] =>
  Object.entries(k.files).map(([p, c]) => ({ name: dir + p, bytes: typeof c === "string" ? enc.encode(c) : c }));
/** Loose picks carry no folder, so files/<id>.age arrives as <id>.age. */
const loose = (k: TestKit) => inFolder(k, "").map((f) => ({ ...f, name: f.name.split("/").pop()! }));
const zipOf = (files: InputFile[]) => zipFiles(Object.fromEntries(files.map((f) => [f.name, f.bytes])), created);
const single = (k: TestKit): InputFile => ({ name: "vault.age", bytes: k.files["key.age"] as Uint8Array });

test("a kit is recognised as a folder, a zip, a zipped folder, a nested zip and loose files", () => {
  const zip = zipOf(inFolder(one, ""));
  for (const [files, name] of [
    [inFolder(one, "kit/"), "kit"],
    [inFolder(one, "docs/kit/"), "docs/kit"],
    [[{ name: "k.zip", bytes: zip }], "k.zip"],
    [[{ name: "k.zip", bytes: zipOf(inFolder(one, "kit/")) }], "k.zip/kit"],
    [[{ name: "o.zip", bytes: zipOf([{ name: "k.zip", bytes: zip }]) }], "o.zip/k.zip"],
    [loose(one), "vault kit"],
  ] as const) {
    const s = addFiles(EMPTY_INPUTS, [...files]);
    expect(s.problems).toEqual([]);
    expect(s.ciphertext).toBeUndefined();
    expect(s.kit).toMatchObject({ name, manifest: one.files["manifest.json"], keyFile: one.files["key.age"], index: one.files["index.age"] });
    expect(s.kit!.files.size).toBe(2);
  }
});

test("shares dropped with a kit, or inside it, are loaded", () => {
  const share = (i: number, name: string) => ({ name, bytes: enc.encode(one.shares[i]!) });
  const s = addFiles(EMPTY_INPUTS, [...inFolder(one, "kit/"), share(0, "kit/share.txt"), share(1, "bob/share.txt")]);
  expect(s.kit).toBeDefined();
  expect(s.shares).toHaveLength(2);
  expect(s.problems).toEqual([]);
});

test("a second, different kit is a Problem; the same one again is not", () => {
  const s = addFiles(EMPTY_INPUTS, inFolder(one, "one/"));
  expect(addFiles(s, inFolder(one, "copy/")).problems).toEqual([]);
  const both = addFiles(s, inFolder(two, "two/"));
  expect(both.kit!.name).toBe("one");
  expect(both.problems).toEqual([{ name: "two", message: "a different vault kit (one) is already loaded; clear it first" }]);
});

test("a kit and a single encrypted file cannot be loaded together, in either order", () => {
  const kitFirst = addFiles(addFiles(EMPTY_INPUTS, inFolder(one, "kit/")), [single(two)]);
  expect(kitFirst.ciphertext).toBeUndefined();
  expect(kitFirst.problems.map((p) => p.name)).toEqual(["vault.age"]);
  const fileFirst = addFiles(addFiles(EMPTY_INPUTS, [single(two)]), inFolder(one, "kit/"));
  expect(fileFirst.kit).toBeUndefined();
  expect(fileFirst.problems.map((p) => p.name)).toEqual(["kit"]);
});

test("a kit without key.age is one Problem, and a damaged file still belongs to the kit", () => {
  const files = inFolder(one, "kit/");
  const s = addFiles(EMPTY_INPUTS, files.filter((f) => f.name !== "kit/key.age"));
  expect(s.kit).toBeUndefined();
  expect(s.ciphertext).toBeUndefined();
  expect(s.problems).toHaveLength(1);
  expect(s.problems[0]!.message).toContain("missing key.age");

  const path = `kit/${one.pathOf("a.txt")}`;
  const damaged = addFiles(EMPTY_INPUTS, files.map((f) => (f.name === path ? { ...f, bytes: new Uint8Array(9) } : f)));
  expect(damaged.kit!.files.size).toBe(2);
  expect(damaged.problems).toEqual([]);
});

test("someone else's manifest.json is not a kit", () => {
  const s = addFiles(EMPTY_INPUTS, [{ name: "app/manifest.json", bytes: enc.encode('{"name":"app"}') }, { ...single(one), name: "app/vault.age" }]);
  expect(s.kit).toBeUndefined();
  expect(s.ciphertext?.name).toBe("vault.age");
});
