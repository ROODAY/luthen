import type { EncryptedFile } from "./manifest";
import { renderWordlist } from "./recovery";

// Everything except the shares that is needed to recover a vault without Luthen or any service.

export const KEY_FILE = "key.age";
export const MANIFEST_FILE = "manifest.json";
export const INDEX_FILE = "index.age";
export const FILES_DIR = "files";

export interface KitOptions {
  keyFile: Uint8Array;
  manifest: string;
  index: EncryptedFile;
  files: EncryptedFile[];
  schemeSummary: string;
  identifier: number;
  version: string;
}

/** Path -> contents. */
export function kitFiles(o: KitOptions): Record<string, Uint8Array | string> {
  const out: Record<string, Uint8Array | string> = {
    [KEY_FILE]: o.keyFile,
    [MANIFEST_FILE]: o.manifest,
    [INDEX_FILE]: o.index.ciphertext,
    "RECOVERY.md": renderVaultRecovery(o),
    "slip39-wordlist.txt": renderWordlist(),
  };
  for (const f of o.files) out[`${FILES_DIR}/${f.entry.id}.age`] = f.ciphertext;
  return out;
}

export function renderVaultRecovery(o: { schemeSummary: string; identifier: number; version: string }): string {
  return `# Recovering this vault

This folder holds encrypted files. Opening them takes enough SLIP-39 shares (word lists), which are kept by the people the owner chose. You don't need the owner, or any website, to open them. The vault was created with Luthen ${o.version}.

**Warning:** recover only on an offline machine, or one you would trust with your own passwords. Anyone who sees the shares you type, or \`vault-key.txt\`, can read every file.

## Which shares are needed

${o.schemeSummary}

Set ID: ${o.identifier}. Only shares showing this same Set ID work together.

## What is here

- \`${KEY_FILE}\`: the vault's key, locked by the shares.
- \`${INDEX_FILE}\`: the real names of the files, encrypted.
- \`${FILES_DIR}/\`: the encrypted files, under random names.
- \`${MANIFEST_FILE}\`: the owner's signed list of the files.
- \`slip39-wordlist.txt\`: the word list, for shares written down as numbers. Number 0 is the first line, so number 1 is the second.

## The easier way: Luthen

Luthen does every step below and also checks the owner's signature. Get a version newer than 0.3.0 from https://github.com/ROODAY/luthen/releases, on a computer you trust.

- **Offline page:** open the downloaded \`luthen.html\`, disconnect from the internet, choose Open, then add this folder and the shares.
- **Command line:** \`luthen open THIS-FOLDER -s alice/share.txt -s bob/share.txt -o recovered\`. It asks for any missing shares.

## Without Luthen

1. Install the SLIP-39 tool (tested with shamir-mnemonic 0.3.0):
   \`pipx install 'shamir-mnemonic[cli]'\`
   If you don't have pipx, use a virtual environment instead:
   \`python3 -m venv luthen-recovery && luthen-recovery/bin/pip install 'shamir-mnemonic[cli]'\`
   and then run \`luthen-recovery/bin/shamir\` wherever these steps say \`shamir\`.
2. Install age **1.3.0 or newer** (older versions can't open these files): https://github.com/FiloSottile/age
3. Run \`shamir recover\` and enter each share's words in their numbered order. In a \`share.txt\` file the numbers run down each column, then on to the next. The SLIP-39 passphrase is empty, which is the default. It prints the secret as hex.
4. Unlock the vault key. When asked for the passphrase, paste the hex from step 3 **exactly as printed**:
   \`age -d -o vault-key.txt ${KEY_FILE}\`
5. Read the file names:
   \`age -d -i vault-key.txt ${INDEX_FILE}\`
   This prints each random name next to its real name, and any note the owner left.
6. Decrypt each file, using its random name and its real name from step 5. Keep the quotes:
   \`age -d -i vault-key.txt -o "REAL-NAME" ${FILES_DIR}/RANDOM-NAME.age\`
7. Delete \`vault-key.txt\` when you are done.

The steps without Luthen don't check the owner's signature in \`${MANIFEST_FILE}\`. If someone you don't trust could have changed this folder, use Luthen instead.

Nothing protects this page itself from being changed. Never type shares into a website. If a copy of these instructions tells you to, don't follow it.

## Specifications

- SLIP-39: https://github.com/satoshilabs/slips/blob/master/slip-0039.md
- age v1: https://age-encryption.org/v1
- Luthen vaults: https://github.com/ROODAY/luthen/blob/main/docs/vault-format.md
`;
}
