import { LuthenError } from "./errors";
import { zipFiles } from "./zip";

// Optional size hiding: the file is put in an ordinary stored zip together with a filler entry, and the
// zip is what gets encrypted. Recovery stays plain `age -d` followed by any unzip tool.

export const PADDING_ENTRY = "luthen-padding";

/** Everything smaller than this looks the same size. */
const MIN_PADDED = 64 * 1024;
/** Zip sizes are 32-bit here (fflate writes no ZIP64). */
const MAX_PADDED = 0xffffffff;

/**
 * Padmé (Nikitin et al., "Reducing Metadata Leakage from Encrypted Files and Communication with PURBs"):
 * rounds up so that only O(log log n) bits of the size leak, adding at most about 12%.
 */
export function paddedSize(size: number): number {
  if (size <= MIN_PADDED) return MIN_PADDED;
  const e = Math.floor(Math.log2(size));
  const s = Math.floor(Math.log2(e)) + 1;
  const step = 2 ** (e - s);
  return Math.ceil(size / step) * step;
}

/** A zip of `name` -> `plaintext` plus zero filler, whose total length is exactly a `paddedSize`. */
export function padToZip(plaintext: Uint8Array, name: string, mtime: Date): Uint8Array {
  // "__proto__" cannot be an ordinary object key, so the zip would silently miss the file.
  const entry = name === "__proto__" ? "file" : name;
  const filler = entry === PADDING_ENTRY ? `${PADDING_ENTRY}-1` : PADDING_ENTRY;
  const build = (content: Uint8Array, fill: number) =>
    zipFiles({ [entry]: content, [filler]: new Uint8Array(fill) }, mtime);
  const size = build(new Uint8Array(0), 0).length + plaintext.length;
  const target = paddedSize(size);
  if (target > MAX_PADDED) throw new LuthenError("TOO_LARGE", "The file is too large to pad (the limit is about 4 GB)");
  const zip = build(plaintext, target - size);
  if (zip.length !== target) throw new Error("padding produced an unexpected size");
  return zip;
}
