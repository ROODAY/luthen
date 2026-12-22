import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { FILES_DIR, INDEX_FILE, KEY_FILE, MANIFEST_FILE } from "../core/kit";
import { kitContents, kitSummary, openKit, type Kit } from "../core/openkit";
import { stageDir, writeExclusive } from "./io";

function readIfPresent(path: string): Uint8Array | undefined {
  try {
    return new Uint8Array(readFileSync(path));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

/** An unreadable index only costs the file names, so it counts as missing. */
function readIndexFile(path: string): Uint8Array | undefined {
  try {
    return readIfPresent(path);
  } catch (e) {
    process.stderr.write(`warning: could not read ${path}: ${(e as Error).message}\n`);
    return undefined;
  }
}

/** The kit in folder `path`, or undefined if `path` is not a folder. */
export function readKitDir(path: string): Kit | undefined {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return undefined;
  const [keyFile, manifest] = [KEY_FILE, MANIFEST_FILE].map((name) => readIfPresent(join(path, name)));
  if (!keyFile || !manifest) {
    throw new Error(`${path} is not a vault kit: it needs ${KEY_FILE} and ${MANIFEST_FILE}. To open a single file, pass the .age file itself`);
  }
  return {
    keyFile,
    manifest: new TextDecoder().decode(manifest),
    index: readIndexFile(join(path, INDEX_FILE)),
    readFile: async (id) => readIfPresent(join(path, FILES_DIR, `${id}.age`)),
  };
}

/** Write a kit's files to the new folder `outDir`. Returns the exit code: 1 if any file could not be recovered. */
export async function writeKit(kit: Kit, mnemonics: string[], outDir: string): Promise<number> {
  const opened = await openKit(kit, mnemonics);
  process.stderr.write(`${kitSummary(opened)}\n`);
  const problems: string[] = opened.indexProblem ? [`error: ${opened.indexProblem}\n`] : [];
  let written = 0;
  await stageDir(outDir, async (staging) => {
    for await (const f of kitContents(kit, opened)) {
      if ("problem" in f) {
        problems.push(`error: could not recover ${f.name}: ${f.problem}\n`);
        continue;
      }
      try {
        await writeExclusive(join(staging, f.name), f.bytes);
      } finally {
        f.bytes.fill(0);
      }
      written++;
    }
    if (!written && opened.manifest.files.length) throw new Error(`no files could be recovered\n${problems.join("").trimEnd()}`);
  });
  process.stderr.write(`Wrote ${written} file${written === 1 ? "" : "s"} to ${outDir}\n`);
  if (opened.note !== undefined) process.stderr.write(`Note from the owner: ${opened.note}\n`);
  process.stderr.write(problems.join(""));
  return problems.length ? 1 : 0;
}

/** Check a kit's signature and every file, writing nothing. */
export async function checkKit(kit: Kit, mnemonics: string[]): Promise<number> {
  const opened = await openKit(kit, mnemonics);
  console.log(kitSummary(opened));
  let failed = 0;
  if (opened.indexProblem) {
    failed++;
    process.stderr.write(`error: ${opened.indexProblem}\n`);
  }
  for await (const f of kitContents(kit, opened)) {
    if ("problem" in f) {
      failed++;
      process.stderr.write(`error: could not recover ${f.name}: ${f.problem}\n`);
    } else f.bytes.fill(0);
  }
  if (!failed) console.log("every file can be recovered");
  return failed ? 1 : 0;
}
