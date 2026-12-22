import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeKit, type TestKit } from "../kit";
import { CLI } from "./cli";

const T = 60_000;
let kit: TestKit;
let dir: string;

async function run(args: string[], stdin?: string) {
  const p = Bun.spawn([...CLI, ...args], {
    cwd: dir, stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin), stdout: "pipe", stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

beforeAll(async () => {
  kit = await makeKit({ "a.txt": "first", "b:c.txt": "second" }, "look in the safe");
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "luthen-kit-"));
  for (const [path, data] of Object.entries(kit.files)) {
    mkdirSync(dirname(join(dir, "kit", path)), { recursive: true });
    writeFileSync(join(dir, "kit", path), data);
  }
  kit.shares.forEach((s, i) => writeFileSync(join(dir, `${i + 1}.txt`), s));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const shares = ["-s", "1.txt", "-s", "2.txt"];
const read = (name: string) => readFileSync(join(dir, "out", name), "utf8");
const before = () => readdirSync(dir).sort();

test("open writes a kit's files to a new folder", async () => {
  const r = await run(["open", "kit", ...shares, "-o", "out"]);
  expect(r.code).toBe(0);
  expect(readdirSync(join(dir, "out")).sort()).toEqual(["a.txt", "b_c.txt"]);
  expect(read("a.txt")).toBe("first");
  expect(read("b_c.txt")).toBe("second");
  expect(r.err).toContain("version 3, 2026-12-21, 2 files");
  expect(r.err).toContain("look in the safe");
}, T);

test("open asks for shares it was not given", async () => {
  const r = await run(["open", "kit", "-s", "1.txt", "-o", "out"], `${kit.shares[2]}\n`);
  expect(r.code).toBe(0);
  expect(read("a.txt")).toBe("first");
}, T);

test("open recovers what it can and exits 1", async () => {
  rmSync(join(dir, "kit", kit.pathOf("a.txt")));
  const r = await run(["open", "kit", ...shares, "-o", "out"]);
  expect(r.code).toBe(1);
  expect(readdirSync(join(dir, "out"))).toEqual(["b_c.txt"]);
  expect(r.err).toContain("could not recover a.txt");
}, T);

test("open leaves nothing behind when no file can be recovered or the list is forged", async () => {
  const manifest = join(dir, "kit", "manifest.json");
  const real = readFileSync(manifest, "utf8");
  writeFileSync(manifest, real.replace('\\"version\\":3', '\\"version\\":4'));
  expect(readFileSync(manifest, "utf8")).not.toBe(real);
  const listing = before();
  const forged = await run(["open", "kit", ...shares, "-o", "out"]);
  expect(forged.code).toBe(1);
  expect(forged.err).toContain("changed after it was signed");
  expect(before()).toEqual(listing);

  writeFileSync(manifest, real);
  rmSync(join(dir, "kit", "files"), { recursive: true });
  const empty = await run(["open", "kit", ...shares, "-o", "out"]);
  expect(empty.code).toBe(1);
  expect(empty.err).toContain("no files could be recovered");
  expect(before()).toEqual(listing);
}, T);

test("open refuses stdout, an existing folder, and a folder that is not a kit", async () => {
  const stdout = await run(["open", "kit", ...shares, "-o", "-"]);
  expect(stdout.code).toBe(2);
  expect(stdout.out).toBe("");
  mkdirSync(join(dir, "out"));
  expect((await run(["open", "kit", ...shares, "-o", "out"])).code).toBe(1);
  expect(readdirSync(join(dir, "out"))).toEqual([]);
  const notKit = await run(["open", "out", ...shares, "-o", "new"]);
  expect(notKit.code).toBe(1);
  expect(notKit.err).toContain("not a vault kit");
}, T);

test("verify checks every file and writes nothing", async () => {
  const listing = before();
  const good = await run(["verify", "kit", ...shares]);
  expect(good.code).toBe(0);
  expect(good.out).toContain("every file can be recovered");
  const one = await run(["verify", "kit", "-s", "1.txt"]);
  expect(one.code).toBe(0);
  expect(one.out).toContain("have 1, need 2");
  expect(one.out).not.toContain("every file");

  writeFileSync(join(dir, "kit", kit.pathOf("a.txt")), "junk");
  const damaged = await run(["verify", "kit", ...shares]);
  expect(damaged.code).toBe(1);
  expect(damaged.err).toContain("could not recover a.txt");
  expect(damaged.out).not.toContain("every file");
  expect(before()).toEqual(listing);
  expect(existsSync(join(dir, "out"))).toBe(false);
}, T);

test("without index.age, open names files by ID and exits 1, and verify fails", async () => {
  rmSync(join(dir, "kit", "index.age"));
  const r = await run(["open", "kit", ...shares, "-o", "out"]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("index.age");
  expect(read(kit.pathOf("a.txt").slice(6, -4))).toBe("first");
  const v = await run(["verify", "kit", ...shares]);
  expect(v.code).toBe(1);
  expect(v.out).not.toContain("every file");
}, T);

test("a zip, or key.age alone, is explained instead of blaming the shares", async () => {
  writeFileSync(join(dir, "kit.zip"), new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]));
  for (const args of [["verify", "kit.zip", ...shares], ["open", "kit.zip", ...shares, "-o", "out"]]) {
    const r = await run(args);
    expect(r.code).toBe(1);
    expect(r.err).toContain("unzip it");
  }
  const key = await run(["open", join("kit", "key.age"), ...shares, "-o", "key"]);
  expect(key.code).toBe(0);
  expect(key.err).toContain("pass the whole kit folder");
}, T);
