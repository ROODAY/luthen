import { LuthenError } from "./errors";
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
}

/** One file from a kit: its contents, or why it could not be recovered. */
export type KitFile = { name: string; bytes: Uint8Array } | { name: string; problem: string };

/** Unlock a kit and check the owner's signature on its file list, before touching any file. */
export async function openKit(kit: Kit, mnemonics: string[]): Promise<OpenedKit> {
  const key = await openVaultKey(kit.keyFile, mnemonics);
  const manifest = await verifyManifest(key, kit.manifest);
  if (!kit.index) throw new LuthenError("BAD_MANIFEST", "The kit is missing index.age, the list of file names");
  return { key, manifest, ...(await readIndex(key, manifest, kit.index)) };
}

/** Decrypt a kit's files in turn. A missing or damaged file is reported and does not stop the others. */
export async function* kitContents(kit: Kit, opened: OpenedKit): AsyncGenerator<KitFile> {
  const saved = savedNames(opened.manifest.files.map((f) => opened.names[f.id]!));
  for (const [i, entry] of opened.manifest.files.entries()) {
    const name = saved[i]!;
    const ciphertext = await kit.readFile(entry.id);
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

const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/**
 * Names that every common system can store, still distinct. Characters Windows forbids, and invisible
 * ones that can disguise an extension, become "_".
 */
export function savedNames(names: string[]): string[] {
  const taken = new Set<string>();
  return names.map((original) => {
    let name = original.replace(/[<>:"|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "_").replace(/[. ]+$/, "_");
    if (DEVICE_NAME.test(name)) name = `_${name}`;
    if (checkFileName(name)) name = "file";
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 2; taken.has(name.normalize("NFC").toLowerCase()); n++) name = `${stem} (${n})${ext}`;
    taken.add(name.normalize("NFC").toLowerCase());
    return name;
  });
}
