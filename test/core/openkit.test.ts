import { beforeAll, expect, test } from "bun:test";
import { kitContents, kitSummary, openKit, savedNames, type Kit } from "../../src/core/openkit";
import { open } from "../../src/core/vault";
import { isVaultKey } from "../../src/core/vaultkey";
import { unzipFiles, zipFiles } from "../../src/core/zip";
import { makeKit, type TestKit } from "../kit";

let one: TestKit, two: TestKit;

beforeAll(async () => {
  one = await makeKit({ "a.txt": "first", "b:c.txt": "second" }, "hello");
  two = await makeKit({ "a.txt": "other" });
});

const asKit = (files: TestKit["files"]): Kit => ({
  keyFile: files["key.age"] as Uint8Array,
  manifest: files["manifest.json"] as string,
  index: files["index.age"] as Uint8Array | undefined,
  readFile: async (id) => files[`files/${id}.age`] as Uint8Array | undefined,
});
const quorum = (k: TestKit) => k.shares.slice(0, 2);

async function contents(kit: Kit, t = one) {
  const out: Record<string, string> = {};
  for await (const f of kitContents(kit, await openKit(kit, quorum(t)))) {
    out[f.name] = "problem" in f ? `problem: ${f.problem}` : new TextDecoder().decode(f.bytes);
  }
  return out;
}

test("a kit opens with its files, names and note", async () => {
  const opened = await openKit(asKit(one.files), quorum(one));
  expect(opened.note).toBe("hello");
  expect(kitSummary(opened)).toBe("Signed list: version 3, 2026-12-21, 2 files");
  expect(await contents(asKit(one.files))).toEqual({ "a.txt": "first", "b_c.txt": "second" });
});

test("a missing, damaged or unreadable file does not stop the others", async () => {
  const path = one.pathOf("a.txt");
  const { [path]: _, ...missing } = one.files;
  const damaged = (one.files[path] as Uint8Array).slice();
  damaged[damaged.length - 1]! ^= 1;
  const kit = asKit(one.files);
  const unreadable: Kit = {
    ...kit,
    readFile: async (id) => {
      if (path.includes(id)) throw new Error("disk error");
      return kit.readFile(id);
    },
  };
  for (const [k, why] of [
    [asKit(missing), "is missing"],
    [asKit({ ...one.files, [path]: damaged }), "not the one the owner signed for"],
    [unreadable, "disk error"],
  ] as const) {
    const got = await contents(k);
    expect(got["a.txt"]).toStartWith("problem: ");
    expect(got["a.txt"]).toContain(why);
    expect(got["b_c.txt"]).toBe("second");
  }
});

test("a changed or foreign file list is refused before any file", async () => {
  const refused = (files: TestKit["files"]) =>
    expect(openKit(asKit(files), quorum(one))).rejects.toMatchObject({ code: "BAD_MANIFEST" });
  await refused({ ...one.files, "manifest.json": two.files["manifest.json"]! });
  const outer = JSON.parse(one.files["manifest.json"] as string);
  const payload = JSON.stringify({ ...JSON.parse(outer.payload), files: [] });
  await refused({ ...one.files, "manifest.json": JSON.stringify({ ...outer, payload }) });
});

test("without a good index, files are recovered under their IDs", async () => {
  const { "index.age": _, ...missing } = one.files;
  const id = (name: string) => one.pathOf(name).slice("files/".length, -".age".length);
  for (const [files, why] of [[missing, "missing"], [{ ...one.files, "index.age": two.files["index.age"]! }, "damaged"]] as const) {
    expect((await openKit(asKit(files), quorum(one))).indexProblem).toContain(`is ${why}`);
    expect(await contents(asKit(files))).toEqual({ [id("a.txt")]: "first", [id("b:c.txt")]: "second" });
  }
});

test("opening one of a kit's files as if shares opened it says to open the kit", async () => {
  await expect(open(one.files[one.pathOf("a.txt")] as Uint8Array, quorum(one))).rejects.toThrow("open the whole kit");
  expect(isVaultKey(await open(one.files["key.age"] as Uint8Array, quorum(one)))).toBe(true);
});

test("another vault's shares do not open a kit", async () => {
  await expect(openKit(asKit(one.files), quorum(two))).rejects.toMatchObject({ code: "DECRYPT_FAILED" });
});

test("savedNames keeps ordinary names", () => {
  const names = ["Résumé (final).pdf", ".bashrc", "no extension", "a.tar.gz", "console.txt"];
  expect(savedNames(names)).toEqual(names);
});

test("savedNames replaces what some systems cannot store or show honestly", () => {
  expect(savedNames(["a<b>?.txt", "con", "NUL.txt", "ends. ", "x\u202efdp.exe"])).toEqual([
    "a_b__.txt", "_con", "_NUL.txt", "ends_", "x_fdp.exe",
  ]);
});

test("savedNames keeps names distinct after replacing characters", () => {
  expect(savedNames(["a?.txt", "a_.txt", "A*.txt", "a_ (2).txt"])).toEqual(["a_.txt", "a_ (2).txt", "A_ (3).txt", "a_ (2) (2).txt"]);
});

test("savedNames keeps names with broken characters distinct", () => {
  expect(savedNames(["\ud800.txt", "\ud801.txt", "😀.txt"])).toEqual(["_.txt", "_ (2).txt", "😀.txt"]);
});

test("savedNames shortens long names, keeping the extension and whole characters", () => {
  const [a, b, c] = savedNames([`${"😀".repeat(200)}.pdf`, `${"😀".repeat(201)}.pdf`, `x.${"y".repeat(400)}`]);
  for (const n of [a!, b!, c!]) expect(new TextEncoder().encode(n).length).toBeLessThanOrEqual(255);
  expect(a).toMatch(/^(😀)+\.pdf$/u);
  expect(b).toMatch(/^(😀)+ \(2\)\.pdf$/u);
});

test("a file named __proto__ survives being zipped", () => {
  const name = savedNames(["__proto__"])[0]!;
  const files: Record<string, Uint8Array> = {};
  files[name] = new Uint8Array([7]);
  expect(unzipFiles(zipFiles(files, new Date("2026-01-01T00:00:00Z")))).toEqual([{ path: name, bytes: new Uint8Array([7]) }]);
});
