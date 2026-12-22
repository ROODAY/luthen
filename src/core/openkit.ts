import { LuthenError } from "./errors";
import { INDEX_FILE } from "./kit";
import { checkFileName, decryptListed, readIndex, verifyManifest, type Manifest } from "./manifest";
import { openVaultKey, type VaultKey } from "./vaultkey";

/** The parts of a vault kit. Files are read one at a time, so a large vault need not fit in memory. */
export interface Kit {
  keyFile: Uint8Array;
  manifest: string;
  index?: Uint8Array;
  readFile: (id: string) => Promise<Uint8Array | undefined>;
}

export interface OpenedKit {
  key: VaultKey;
  manifest: Manifest;
  /** Real names by file ID. */
  names: Record<string, string>;
  note?: string;
  /** Why the real names are unavailable; files are then named by ID. */
  indexProblem?: string;
}

/** One file from a kit: its contents, or why it could not be recovered. */
export type KitFile = { name: string; bytes: Uint8Array } | { name: string; problem: string };

/** Unlock a kit and check the owner's signature on its file list, before touching any file. */
export async function openKit(kit: Kit, mnemonics: string[]): Promise<OpenedKit> {
  const key = await openVaultKey(kit.keyFile, mnemonics);
  const manifest = await verifyManifest(key, kit.manifest);
  // The files are signed for separately, so losing their names is no reason to lose them.
  const nameless = (what: string): OpenedKit => ({
    key,
    manifest,
    names: Object.fromEntries(manifest.files.map((f) => [f.id, f.id])),
    indexProblem: `${INDEX_FILE}, the list of real file names, is ${what}. Files are named by their IDs instead`,
  });
  if (!kit.index) return nameless("missing");
  try {
    return { key, manifest, ...(await readIndex(key, manifest, kit.index)) };
  } catch (e) {
    if (!(e instanceof LuthenError)) throw e;
    return nameless("damaged");
  }
}

/** Decrypt a kit's files in turn. A missing or damaged file is reported and does not stop the others. */
export async function* kitContents(kit: Kit, opened: OpenedKit): AsyncGenerator<KitFile> {
  const saved = savedNames(opened.manifest.files.map((f) => opened.names[f.id]!));
  for (const [i, entry] of opened.manifest.files.entries()) {
    const name = saved[i]!;
    let ciphertext: Uint8Array | undefined;
    try {
      ciphertext = await kit.readFile(entry.id);
    } catch (e) {
      yield { name, problem: `its encrypted file (${entry.id}.age) could not be read: ${e instanceof Error ? e.message : String(e)}` };
      continue;
    }
    if (!ciphertext) {
      yield { name, problem: `its encrypted file (${entry.id}.age) is missing` };
      continue;
    }
    let bytes: Uint8Array;
    try {
      bytes = await decryptListed(opened.key, entry, ciphertext);
    } catch (e) {
      if (!(e instanceof LuthenError)) throw e;
      yield { name, problem: e.message };
      continue;
    }
    yield { name, bytes };
  }
}

export const kitSummary = ({ manifest }: OpenedKit): string => {
  const n = manifest.files.length;
  return `Signed list: version ${manifest.version}, ${manifest.created.slice(0, 10)}, ${n} file${n === 1 ? "" : "s"}`;
};

// "__proto__" is not reserved by any system, but it cannot be an ordinary object key, so a zip would silently miss it.
const RESERVED_NAME = /^((con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)|__proto__$)/i;
/** Most systems allow 255 bytes; this leaves room for "_" and " (2)". */
const MAX_NAME_BYTES = 240;

const byteLength = (s: string): number => new TextEncoder().encode(s).length;

function splitExtension(name: string): [stem: string, ext: string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 && byteLength(name.slice(dot)) <= 20 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

function shorten(name: string): string {
  if (byteLength(name) <= MAX_NAME_BYTES) return name;
  const [stem, ext] = splitExtension(name);
  // By code point, so no character is cut in half.
  const chars = [...stem].slice(0, MAX_NAME_BYTES);
  while (byteLength(chars.join("") + ext) > MAX_NAME_BYTES) chars.pop();
  return chars.join("") + ext;
}

/**
 * Names that every common system can store, still distinct. Characters Windows forbids, and invisible
 * ones that can disguise an extension, become "_". Very long names are shortened.
 */
export function savedNames(names: string[]): string[] {
  const taken = new Set<string>();
  return names.map((original) => {
    let name = shorten(original).replace(/\p{Surrogate}/gu, "_").replace(/[<>:"|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "_").replace(/[. ]+$/, "_");
    if (RESERVED_NAME.test(name)) name = `_${name}`;
    if (checkFileName(name)) name = "file";
    const [stem, ext] = splitExtension(name);
    for (let n = 2; taken.has(name.normalize("NFC").toLowerCase()); n++) name = `${stem} (${n})${ext}`;
    taken.add(name.normalize("NFC").toLowerCase());
    return name;
  });
}
