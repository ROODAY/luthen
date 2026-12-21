import { expect, test } from "bun:test";
import { padToZip, paddedSize } from "../../src/core/pad";
import { unzipFiles } from "../../src/core/zip";

const mtime = new Date("2026-01-02T03:04:06Z");

test("paddedSize never shrinks, is monotonic and stable, and adds at most 12% above the floor", () => {
  let last = 0;
  for (let n = 1; n < 2 ** 32; n = Math.ceil(n * 1.07)) {
    const p = paddedSize(n);
    expect(p).toBeGreaterThanOrEqual(n);
    expect(p).toBeGreaterThanOrEqual(last);
    expect(paddedSize(p)).toBe(p);
    if (n > 65536) expect(p / n).toBeLessThan(1.12);
    last = p;
  }
  expect(paddedSize(1)).toBe(65536);
  expect(paddedSize(65536)).toBe(65536);
});

test("padToZip has exactly a padded size and holds the original", () => {
  for (const n of [0, 1, 65_000, 65_536, 100_000, 1_000_003]) {
    const data = new Uint8Array(n).fill(7);
    const zip = padToZip(data, "Pässe 1.txt", mtime);
    expect(paddedSize(zip.length)).toBe(zip.length);
    const [file, filler] = unzipFiles(zip);
    expect(file!.path).toBe("Pässe 1.txt");
    expect(Buffer.compare(file!.bytes, data)).toBe(0);
    expect(filler!.path).toBe("luthen-padding");
  }
});

test("padToZip keeps files with awkward names", () => {
  const data = new TextEncoder().encode("hi");
  for (const [name, stored] of [["luthen-padding", "luthen-padding"], ["__proto__", "file"], ["7", "7"]] as const) {
    const files = unzipFiles(padToZip(data, name, mtime));
    expect(files).toHaveLength(2);
    expect(files.find((f) => f.path === stored)!.bytes).toEqual(data);
  }
});
