import { sha256Hex } from "./bytes";
import { LuthenError } from "./errors";
import { INDEX_FILE, KEY_FILE, MANIFEST_FILE } from "./kit";
import { normalizeShareInput } from "./sharefile";
import { progress } from "./vault";
import { isZip, unzipFiles } from "./zip";

export interface InputFile {
  name: string;
  bytes: Uint8Array;
}

export interface Problem {
  name: string;
  message: string;
}

export interface LoadedShare {
  mnemonic: string;
  source: string;
}

/** A vault kit gathered from a folder or zip. */
export interface LoadedKit {
  name: string;
  keyFile: Uint8Array;
  manifest: string;
  index?: Uint8Array;
  /** Encrypted files by ID. */
  files: Map<string, Uint8Array>;
}

export interface InputState {
  /** Only one of `ciphertext` and `kit` is ever set. */
  ciphertext?: InputFile;
  kit?: LoadedKit;
  shares: LoadedShare[];
  problems: Problem[];
}

export const EMPTY_INPUTS: InputState = { shares: [], problems: [] };

const AGE_MAGIC = new TextEncoder().encode("age-encryption.org/v1\n");
// Bundle files that are never shares; skipped silently whether loose or zipped (RECOVERY.md tells holders to drop in the whole folder).
const BUNDLE_FURNITURE = new Set(["RECOVERY.md", "slip39-wordlist.txt"]);

// Text that carries these is meant to be a share, so a parse failure is reported with its real reason.
const SHARE_MARKERS = ["-----BEGIN SLIP-39 WORDS-----", "LUTHEN SHARE"];

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

// Files the OS leaves in folders (Finder and Explorer metadata, dotfiles); in a dropped folder they are never worth a Problem.
const OS_FILES = new Set(["Thumbs.db", "desktop.ini"]);
const isOsFile = (path: string): boolean =>
  path.split("/").includes("__MACOSX") || basename(path).startsWith(".") || OS_FILES.has(basename(path));

function isAge(bytes: Uint8Array): boolean {
  return bytes.length >= AGE_MAGIC.length && AGE_MAGIC.every((b, i) => bytes[i] === b);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function decodeText(bytes: Uint8Array): string {
  const text = new TextDecoder().decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Working copy that classification mutates; `addFiles` and `addShareText` hand out a fresh one each call. */
function copy(state: InputState): InputState {
  return { ciphertext: state.ciphertext, kit: state.kit, shares: [...state.shares], problems: [...state.problems] };
}

/**
 * `onNotShare`: "skip" for zip entries, "generic" for loose files, "detail" to report the parse error (typed text).
 * Text that looks like a share file always gets "detail", wherever it came from.
 */
function addShare(s: InputState, text: string, source: string, onNotShare: "skip" | "generic" | "detail"): void {
  let mnemonic: string;
  try {
    mnemonic = normalizeShareInput(text);
  } catch (e) {
    if (!(e instanceof LuthenError)) throw e;
    if (SHARE_MARKERS.some((m) => text.includes(m))) onNotShare = "detail";
    // Otherwise, inside a zip, files that are not shares are just bundle furniture.
    if (onNotShare === "generic") s.problems.push({ name: source, message: "not a Luthen share or encrypted file" });
    else if (onNotShare === "detail") s.problems.push({ name: source, message: e.message });
    return;
  }
  if (s.shares.some((x) => x.mnemonic === mnemonic)) return;
  try {
    progress([...s.shares.map((x) => x.mnemonic), mnemonic]);
  } catch (e) {
    if (!(e instanceof LuthenError)) throw e;
    s.problems.push({ name: source, message: e.message });
    return;
  }
  s.shares.push({ mnemonic, source });
}

function isManifest(f: InputFile): boolean {
  if (basename(f.name) !== MANIFEST_FILE) return false;
  try {
    const format = (JSON.parse(decodeText(f.bytes)) as { format?: unknown } | null)?.format;
    return typeof format === "string" && format.startsWith("luthen-vault-manifest-");
  } catch {
    return false;
  }
}

const fileId = (name: string): string | undefined => /^([0-9a-f]{32})\.age$/.exec(basename(name))?.[1];

/**
 * The hashes a manifest lists, by file ID, before its signature is checked. Good enough to choose between
 * copies: opening the kit checks the signature and every hash again.
 */
function listedHashes(manifest: string): { index?: string; files: Map<string, string> } {
  try {
    const p = JSON.parse((JSON.parse(manifest) as { payload: string }).payload) as {
      index: { sha256: string };
      files: { id: string; sha256: string }[];
    };
    return { index: p.index.sha256, files: new Map(p.files.map((f) => [f.id, f.sha256])) };
  } catch {
    return { files: new Map() };
  }
}

/** Of two copies of a file, the one the manifest lists, so a damaged copy never replaces a good one. */
function better(old: Uint8Array | undefined, next: Uint8Array, sha256: string | undefined): Uint8Array {
  return !old || (!sameBytes(old, next) && sha256Hex(next) === sha256) ? next : old;
}

/** `kit` with the files among `files` that belong to it, and the files that do not. */
function addToKit(kit: LoadedKit, files: InputFile[]): { kit: LoadedKit; rest: InputFile[] } {
  const listed = listedHashes(kit.manifest);
  const next = { ...kit, files: new Map(kit.files) };
  const rest = files.filter(({ name, bytes }) => {
    const id = fileId(name);
    if (id && listed.files.has(id)) next.files.set(id, better(next.files.get(id), bytes, listed.files.get(id)));
    else if (basename(name) === INDEX_FILE) next.index = better(next.index, bytes, listed.index);
    else return basename(name) !== KEY_FILE || !sameBytes(bytes, kit.keyFile);
    return false;
  });
  return { kit: next, rest };
}

/** Take vault kits out of files that arrived together; returns the files that belong to none. */
function takeKits(s: InputState, files: InputFile[]): InputFile[] {
  let rest = files;
  for (const m of files.filter(isManifest)) {
    const dir = m.name.slice(0, -MANIFEST_FILE.length);
    const name = dir.replace(/\/$/, "") || "vault kit";
    const manifest = decodeText(m.bytes);
    const keyFile = rest.find((f) => f.name === dir + KEY_FILE)?.bytes;
    const inside = rest.filter((f) => f !== m && f.name.startsWith(dir));
    const found = addToKit({ name, keyFile: keyFile ?? new Uint8Array(0), manifest, files: new Map() }, inside);
    const left = new Set(found.rest);
    rest = rest.filter((f) => f !== m && (!f.name.startsWith(dir) || left.has(f)));

    if (!keyFile) s.problems.push({ name, message: `this vault kit is missing ${KEY_FILE}; add the whole folder or its zip` });
    else if (s.ciphertext) {
      s.problems.push({ name, message: `an encrypted file (${s.ciphertext.name}) is already loaded; clear it first` });
    } else if (s.kit && (s.kit.manifest !== manifest || !sameBytes(s.kit.keyFile, keyFile))) {
      s.problems.push({ name, message: `a different vault kit (${s.kit.name}) is already loaded; clear it first` });
    } else s.kit = s.kit ? addToKit(s.kit, inside).kit : found.kit;
  }
  if (s.kit) {
    const added = addToKit(s.kit, rest);
    s.kit = added.kit;
    return added.rest;
  }
  return dropBrokenKits(s, rest);
}

/** Without a usable manifest a kit cannot be opened; say so once instead of treating its files as separate ones. */
function dropBrokenKits(s: InputState, files: InputFile[]): InputFile[] {
  const groups = new Map<string, InputFile[]>();
  for (const f of files) {
    const base = basename(f.name);
    if (base !== KEY_FILE && base !== INDEX_FILE && !fileId(f.name)) continue;
    const dir = f.name.slice(0, -base.length).replace(/(^|\/)files\/$/, "$1");
    groups.set(dir, [...(groups.get(dir) ?? []), f]);
  }
  const dropped = new Set<InputFile>();
  for (const [dir, group] of groups) {
    const has = (name: string) => group.some((f) => basename(f.name) === name);
    // An ordinary encrypted file may have any one of these names, but not several together.
    if ([has(KEY_FILE), has(INDEX_FILE), group.some((f) => fileId(f.name))].filter(Boolean).length < 2) continue;
    for (const f of files) if (group.includes(f) || f.name === dir + MANIFEST_FILE) dropped.add(f);
    s.problems.push({
      name: dir.replace(/\/$/, "") || "vault kit",
      message: `this looks like a vault kit, but its ${MANIFEST_FILE} is missing or damaged; add a complete copy of the kit`,
    });
  }
  return files.filter((f) => !dropped.has(f));
}

function classify(s: InputState, name: string, bytes: Uint8Array, depth: number, inZip: boolean): void {
  if (isZip(bytes)) {
    if (depth >= 2) return;
    let entries: ReturnType<typeof unzipFiles>;
    try {
      entries = unzipFiles(bytes);
    } catch {
      s.problems.push({ name, message: "could not read zip" });
      return;
    }
    const contents = takeKits(s, entries.map((e) => ({ name: `${name}/${e.path}`, bytes: e.bytes })));
    for (const entry of contents) {
      const segments = entry.name.slice(name.length + 1).split("/");
      const base = segments[segments.length - 1]!;
      if (segments.includes("__MACOSX") || base.startsWith("._")) continue;
      classify(s, entry.name, entry.bytes, depth + 1, true);
    }
    return;
  }
  if (isAge(bytes)) {
    if (s.kit) s.problems.push({ name, message: `a vault kit (${s.kit.name}) is already loaded; clear it first` });
    else if (!s.ciphertext) s.ciphertext = { name: basename(name), bytes };
    else if (!sameBytes(s.ciphertext.bytes, bytes)) {
      s.problems.push({
        name,
        message: `a different encrypted file (${s.ciphertext.name}) is already loaded; clear it first`,
      });
    }
    return;
  }
  if (BUNDLE_FURNITURE.has(basename(name))) return;
  addShare(s, decodeText(bytes), name, inZip || isOsFile(name) ? "skip" : "generic");
}

export function addFiles(state: InputState, files: InputFile[]): InputState {
  const next = copy(state);
  for (const f of takeKits(next, files)) classify(next, f.name, f.bytes, 0, false);
  return next;
}

export function addShareText(state: InputState, text: string, source: string): InputState {
  const next = copy(state);
  addShare(next, text, source, "detail");
  return next;
}

/** The name to save recovered contents under: the ciphertext's name without `.age`. */
export function outputName(ciphertextName: string): string {
  const base = basename(ciphertextName);
  if (!base.endsWith(".age")) return "luthen-output";
  return base.slice(0, -4) || "luthen-output";
}

/** Records problems found outside classification (e.g. a dropped file that could not be read). */
export function addProblems(state: InputState, problems: Problem[]): InputState {
  const next = copy(state);
  next.problems.push(...problems);
  return next;
}
