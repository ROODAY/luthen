import { expect, test } from "bun:test";
import { readerGone } from "../../src/cli/io";

test("only a reader that stopped early is ignored", () => {
  const error = (code: string) => Object.assign(new Error(`write ${code}`), { code });
  // Seen on macOS, but too rarely for the `| head` test to rely on.
  expect(readerGone(error("ENOTCONN"))).toBe(true);
  expect(readerGone(error("EPIPE"))).toBe(true);
  expect(readerGone(error("ENOSPC"))).toBe(false);
});
