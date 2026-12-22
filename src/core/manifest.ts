import { fromBase64, sha256Hex, toBase64 } from "./bytes";
import { sign, verifySignature, type SigningKey } from "./ed25519";
import { LuthenError } from "./errors";
import { decryptFromVault, encryptToVault, rootSigningKey, type VaultKey } from "./vaultkey";

// Anyone who knows a vault's public key can encrypt to it, so encryption alone does not show who added a
// file. The manifest does: it lists every encrypted file by hash and is signed by one of the owner's
// devices, whose certificate is signed by a key derived from the vault key. After recovery, holders can
// check the whole chain without trusting whoever stored the files.
//
// Signed payloads are kept as the exact strings that were signed, so nothing depends on JSON formatting.

const MANIFEST_CONTEXT = "luthen/vault-manifest/v1";
const DEVICE_CONTEXT = "luthen/vault-device/v1";
const ID_RE = /^[0-9a-f]{32}$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const utf8 = new TextEncoder();

export interface FileEntry {
  id: string;
  size: number;
  sha256: string;
}

export interface Manifest {
  version: number;
  /** As written by Date.toISOString() */
  created: string;
  /** The encrypted list of real file names. */
  index: FileEntry;
  files: FileEntry[];
}

/** What only someone with the vault key can read. */
export interface VaultIndex {
  names: Record<string, string>;
  note?: string;
}

interface Signed {
  payload: string;
  signature: string;
}

export interface DeviceCertificate extends Signed {}

export interface EncryptedFile {
  entry: FileEntry;
  ciphertext: Uint8Array;
}

function bad(message: string): never {
  throw new LuthenError("BAD_MANIFEST", message);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseJson(text: string, what: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    bad(`${what} is not valid JSON`);
  }
  return isRecord(v) ? v : bad(`${what} is malformed`);
}

/** Names the vault in signed payloads without needing the 2 KB public key in each. */
export const vaultId = (recipient: string): string => sha256Hex(recipient);

export async function encryptFile(recipient: string, plaintext: Uint8Array): Promise<EncryptedFile> {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const ciphertext = await encryptToVault(recipient, plaintext);
  return { entry: { id, size: ciphertext.length, sha256: sha256Hex(ciphertext) }, ciphertext };
}

/**
 * Returns what is wrong with a file name, or undefined if it stays inside the folder it is saved in.
 * Names some systems cannot store (such as "con" or "a:b" on Windows) are left to whoever writes the file.
 */
export function checkFileName(name: string): string | undefined {
  if (name === "" || name === "." || name === "..") return "is not a usable name";
  if (/[/\\\u0000-\u001f\u007f]/.test(name)) return "contains a slash or control character";
  return undefined;
}

/** Exactly one usable, distinct name for each file. Writers and readers share this, so they cannot disagree. */
function checkNames(files: FileEntry[], names: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const { id } of files) {
    const name = Object.hasOwn(names, id) ? names[id] : undefined;
    if (typeof name !== "string") bad(`The file index has no name for file ${id}`);
    const problem = checkFileName(name);
    if (problem) bad(`File name ${JSON.stringify(name)} ${problem}`);
    // Case and Unicode form are ignored: on Windows and macOS one file would overwrite the other.
    const folded = name.normalize("NFC").toLowerCase();
    if (seen.has(folded)) bad(`Two files are both named ${JSON.stringify(name)}`);
    seen.add(folded);
    out[id] = name;
  }
  return out;
}

export async function encryptIndex(recipient: string, files: FileEntry[], index: VaultIndex): Promise<EncryptedFile> {
  const checked: VaultIndex = { names: checkNames(files, index.names), note: index.note };
  return encryptFile(recipient, utf8.encode(JSON.stringify(checked)));
}

/** Let a device sign manifests for this vault. Needs the vault key; signing afterwards does not. */
export async function certifyDevice(
  key: VaultKey,
  devicePublicKey: Uint8Array,
  created: Date,
): Promise<DeviceCertificate> {
  const payload = JSON.stringify({
    vault: vaultId(key.recipient),
    device: toBase64(devicePublicKey),
    created: created.toISOString(),
  });
  return { payload, signature: toBase64(await sign(await rootSigningKey(key), DEVICE_CONTEXT, payload)) };
}

export async function signManifest(
  recipient: string,
  device: SigningKey,
  certificate: DeviceCertificate,
  manifest: Manifest,
): Promise<string> {
  const vault = vaultId(recipient);
  const certified = parseJson(certificate.payload, "The device certificate");
  if (certified.vault !== vault || certified.device !== toBase64(device.publicKey)) {
    bad("The certificate is for another device or vault");
  }
  // Only the parsed fields are signed, so nothing extra on the caller's objects ends up in plain text.
  const payload = JSON.stringify({ vault, ...parseManifest(JSON.stringify({ ...manifest, vault }), vault) });
  const signature = toBase64(await sign(device, MANIFEST_CONTEXT, payload));
  return `${JSON.stringify({ format: "luthen-vault-manifest-v1", payload, signature, certificate: { payload: certificate.payload, signature: certificate.signature } }, null, 2)}\n`;
}

function parseEntry(v: unknown): FileEntry {
  if (!isRecord(v)) bad("The manifest has a malformed file entry");
  const { id, size, sha256 } = v;
  if (typeof id !== "string" || !ID_RE.test(id)) bad("The manifest has an invalid file ID");
  if (typeof sha256 !== "string" || !HASH_RE.test(sha256)) bad("The manifest has an invalid file hash");
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) bad("The manifest has an invalid file size");
  return { id, size, sha256 };
}

const isIsoDate = (s: string): boolean => {
  const d = new Date(s);
  return !Number.isNaN(d.getTime()) && d.toISOString() === s;
};

function parseManifest(payload: string, vault: string): Manifest {
  const p = parseJson(payload, "The manifest");
  if (p.vault !== vault) bad("The manifest belongs to another vault");
  if (typeof p.version !== "number" || !Number.isSafeInteger(p.version) || p.version < 1) {
    bad("The manifest has an invalid version");
  }
  if (typeof p.created !== "string" || !isIsoDate(p.created)) bad("The manifest has an invalid date");
  if (!Array.isArray(p.files)) bad("The manifest has no file list");
  const index = parseEntry(p.index);
  const files = p.files.map(parseEntry);
  if (new Set([index, ...files].map((f) => f.id)).size !== files.length + 1) bad("The manifest lists a file twice");
  return { version: p.version, created: p.created, index, files };
}

function parseSigned(v: unknown, what: string): { payload: string; signature: Uint8Array<ArrayBuffer> } {
  if (!isRecord(v) || typeof v.payload !== "string" || typeof v.signature !== "string") bad(`${what} is malformed`);
  const signature = fromBase64(v.signature);
  return signature ? { payload: v.payload, signature } : bad(`${what} is malformed`);
}

/**
 * Check a manifest against the vault key: root key -> device certificate -> manifest.
 * This cannot tell that a newer manifest exists, so callers should show `version` and `created`.
 */
export async function verifyManifest(key: VaultKey, text: string): Promise<Manifest> {
  const outer = parseJson(text, "The manifest");
  if (outer.format !== "luthen-vault-manifest-v1") bad("This manifest was made by an unknown version of Luthen");
  const vault = vaultId(key.recipient);

  const cert = parseSigned(outer.certificate, "The device certificate");
  const root = await rootSigningKey(key);
  if (!(await verifySignature(root.publicKey, DEVICE_CONTEXT, cert.payload, cert.signature))) {
    bad("The manifest was signed by a device this vault does not know");
  }
  const certified = parseJson(cert.payload, "The device certificate");
  if (certified.vault !== vault || typeof certified.device !== "string") bad("The device certificate is malformed");
  const device = fromBase64(certified.device);
  if (!device) bad("The device certificate is malformed");

  const signed = parseSigned(outer, "The manifest");
  if (!(await verifySignature(device, MANIFEST_CONTEXT, signed.payload, signed.signature))) {
    bad("The manifest was changed after it was signed");
  }
  return parseManifest(signed.payload, vault);
}

/** Decrypt a listed file, refusing it unless it is byte for byte the one the owner signed for. */
export async function decryptListed(key: VaultKey, entry: FileEntry, ciphertext: Uint8Array): Promise<Uint8Array> {
  if (ciphertext.length !== entry.size || sha256Hex(ciphertext) !== entry.sha256) {
    bad(`Encrypted file ${entry.id} is not the one the owner signed for`);
  }
  return decryptFromVault(key, ciphertext);
}

export async function readIndex(key: VaultKey, manifest: Manifest, ciphertext: Uint8Array): Promise<VaultIndex> {
  const text = new TextDecoder().decode(await decryptListed(key, manifest.index, ciphertext));
  const v = parseJson(text, "The file index");
  if (!isRecord(v.names) || (v.note !== undefined && typeof v.note !== "string")) bad("The file index is malformed");
  return { names: checkNames(manifest.files, v.names), ...(v.note === undefined ? {} : { note: v.note }) };
}
