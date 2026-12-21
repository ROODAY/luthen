import { parseArgs } from "node:util";
import { basename } from "node:path";
import { CIPHERTEXT_DIR, DEFAULT_NAME, NAME_RE, bundleFiles, checkLabels, defaultLabels, summarizeScheme } from "../core/bundle";
import { padToZip } from "../core/pad";
import { flat, singleShareOpens, totalShares, validateScheme, type Scheme } from "../core/scheme";
import { seal } from "../core/vault";
import pkg from "../../package.json";
import { pathExists, prompt, readInput, shred, writeBundleDir } from "./io";

/** A bad command line: reported with usage, exit code 2. */
export class UsageError extends Error {}

export const SEAL_USAGE = `Usage:
  luthen seal <file|-> --shares N --threshold M [options]
  luthen seal <file|-> --group-threshold G --group m/n [--group m/n ...] [options]

Options:
  --name <s>             base name of the encrypted file, visible to every holder (default: "vault")
  --names a,b,...        one label per share, in order (default: share-1..N, or group-G-share-M)
  --out <dir>            output directory (default: ./luthen-<name>)
  --separate-ciphertext  put the encrypted file in its own folder instead of with every share, so
                         holders also need that file; if every copy of it is lost, so is the data
  --pad                  hide the file's size: encrypt a zip of the file plus filler
  --allow-single-share   allow a scheme that any one share can open on its own
  --shred                overwrite and delete the input file after sealing
  --yes                  skip the --shred confirmation

Examples:
  luthen seal secrets.txt --shares 5 --threshold 3
  luthen seal wallet.dat --shares 3 --threshold 2 --names alice,bob,carol --out ./wallet-shares
  luthen seal secrets.txt --group-threshold 2 --group 1/1 --group 3/5
  cat key.pem | luthen seal - --name key --shares 3 --threshold 2
`;

function int(value: string, flag: string): number {
  if (!/^\d+$/.test(value)) throw new UsageError(`${flag} must be a whole number, got "${value}"`);
  return Number(value);
}

export async function sealCommand(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        shares: { type: "string" },
        threshold: { type: "string" },
        "group-threshold": { type: "string" },
        group: { type: "string", multiple: true },
        name: { type: "string" },
        names: { type: "string" },
        out: { type: "string" },
        "separate-ciphertext": { type: "boolean" },
        pad: { type: "boolean" },
        "allow-single-share": { type: "boolean" },
        shred: { type: "boolean" },
        yes: { type: "boolean" },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1) throw new UsageError("seal needs exactly one input: a file path, or - for stdin");
  const input = positionals[0]!;
  const fromStdin = input === "-";
  if (values.shred && fromStdin) throw new UsageError("--shred cannot be used with stdin input");

  const flatMode = values.shares !== undefined || values.threshold !== undefined;
  const groupMode = values["group-threshold"] !== undefined || values.group !== undefined;
  if (flatMode === groupMode) {
    throw new UsageError("choose one scheme: --shares N --threshold M, or --group-threshold G with --group m/n");
  }

  let scheme: Scheme;
  let flatThreshold: number | undefined;
  if (flatMode) {
    if (values.shares === undefined || values.threshold === undefined) {
      throw new UsageError("--shares and --threshold must be given together");
    }
    flatThreshold = int(values.threshold, "--threshold");
    const shares = int(values.shares, "--shares");
    if (flatThreshold > shares) throw new UsageError(`--threshold ${flatThreshold} is more than --shares ${shares}`);
    scheme = flat(flatThreshold, shares);
  } else {
    if (values["group-threshold"] === undefined || !values.group?.length) {
      throw new UsageError("--group-threshold and at least one --group m/n must be given together");
    }
    scheme = {
      groupThreshold: int(values["group-threshold"], "--group-threshold"),
      groups: values.group.map((g) => {
        const m = /^(\d+)\/(\d+)$/.exec(g);
        if (!m) throw new UsageError(`--group must look like m/n (for example 3/5), got "${g}"`);
        return { threshold: Number(m[1]), count: Number(m[2]) };
      }),
    };
  }
  try {
    validateScheme(scheme);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  if (singleShareOpens(scheme) && !values["allow-single-share"]) {
    throw new UsageError(
      "with this scheme a single share opens the file, so anyone who gets one holder's folder can read it; " +
        "require at least 2 shares, or pass --allow-single-share if you mean it",
    );
  }

  const separate = values["separate-ciphertext"] === true;
  const total = totalShares(scheme);
  let labels: string[];
  if (values.names !== undefined) {
    labels = values.names.split(",");
    const problem = checkLabels(labels, total, separate);
    if (problem) throw new UsageError(`--names ${problem}`);
  } else {
    labels = defaultLabels(scheme, flatMode);
  }

  const baseName = values.name ?? DEFAULT_NAME;
  if (!NAME_RE.test(baseName)) throw new UsageError("--name may only use letters, digits, '.', '_' and '-'");
  const padded = values.pad === true;
  const name = padded ? `${baseName}.zip` : baseName;
  const fileName = `${name}.age`;
  const outDir = values.out ?? `./luthen-${baseName}`;

  // Refuse before touching the input.
  if (pathExists(outDir)) throw new Error(`${outDir} already exists; choose another --out or remove it`);

  const created = new Date();
  const original = await readInput(input);
  const plaintext = padded ? padToZip(original, fromStdin ? baseName : basename(input), created) : original;
  const sealed = await seal(plaintext, scheme);

  const schemeSummary = summarizeScheme(scheme, flatThreshold);
  const files = bundleFiles({ sealed, labels, name, schemeSummary, created, version: pkg.version, padded, separate });
  await writeBundleDir(outDir, files);

  console.log(`Sealed ${fileName} into ${outDir}`);
  console.log(`Set ID: ${sealed.identifier}`);
  console.log(`Scheme: ${schemeSummary}`);
  console.log("Hand one share folder to each holder.");
  if (separate) {
    console.log(
      `The encrypted file is only in ${CIPHERTEXT_DIR}. Keep that folder apart from the shares and back it up: ` +
        "without it the shares recover nothing.",
    );
  }
  if (values.name === undefined && !fromStdin && !padded) {
    console.log(`The original file name is not recorded; the file will be recovered as "${name}". Use --name to choose another.`);
  }

  if (values.shred) {
    process.stderr.write(
      "warning: shredding overwrites the file once and then deletes it, but SSDs and flash storage do not\n" +
        "guarantee that old data is erased (wear leveling, snapshots, backups). For real protection, keep\n" +
        "sensitive files on an encrypted volume (for example BitLocker) from the start.\n",
    );
    const confirmed = values.yes === true || (await prompt('Type "shred" to confirm: '))?.trim() === "shred";
    if (!confirmed) {
      process.stderr.write("not shredded.\n");
      console.log(`The input file ${input} was left untouched.`);
      return 0;
    }
    try {
      await shred(input);
    } catch (e) {
      throw new Error(
        `bundles written to ${outDir}, but shredding ${input} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    console.log(`The input file ${input} was shredded.`);
  } else if (!fromStdin) {
    console.log(`The input file ${input} was left untouched.`);
  }
  return 0;
}
