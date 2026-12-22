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

Set ID: ${o.identifier}. Only shares showing this same Set ID work together. If a share shows no Set ID, compare its first two words: they are the same on every share of a set.

## What is here

- \`${KEY_FILE}\`: the vault's key, locked by the shares.
- \`${INDEX_FILE}\`: the real names of the files, encrypted.
- \`${FILES_DIR}/\`: the encrypted files, under random names.
- \`${MANIFEST_FILE}\`: the owner's signed list of the files.
- \`slip39-wordlist.txt\`: the word list, for shares written down as numbers. Add 1 to a number to get its line: number 2 is line 3, \`acne\`.

## The easier way: Luthen

Most people should use the offline page. It does every step for you and also checks the owner's signature.

1. On a computer you trust, go to https://github.com/ROODAY/luthen/releases. Under the newest version (0.4.0 or later), open "Assets" and download \`luthen.html\`. Ignore the other files there.
2. Disconnect from the internet.
3. Open the downloaded \`luthen.html\`. It opens in your browser, but it is a file on your computer, not a website.
4. Choose the "Open" tab at the top. Press "Choose folder" and pick this folder.
5. Add the shares: drop in each \`share.txt\` file, or type a share's words in order and press "Add share".
6. Press the "Open" button at the bottom. The files are saved together as \`vault-files.zip\`, usually in your Downloads folder.

If you prefer typed commands: \`luthen open THIS-FOLDER -s FIRST-SHARE.txt -s SECOND-SHARE.txt -o recovered\`. It asks for any missing shares.

## Without Luthen

Only needed if you can't get Luthen. These steps use typed commands. If that is new to you, ask someone you would trust with your own passwords to sit with you. They were tested on Linux.

1. Open a terminal **in this folder**, the one containing \`${KEY_FILE}\`, and stay in it for every step. On Windows, right-click an empty part of the folder and choose "Open in Terminal". On a Mac, open the Terminal app, type \`cd\` and a space, drag this folder onto the window, and press Enter.
2. Install the SLIP-39 tool (tested with shamir-mnemonic 0.3.0). It needs Python 3 from https://www.python.org.
   - Mac or Linux: \`python3 -m venv luthen-recovery\`, then \`luthen-recovery/bin/pip install "shamir-mnemonic[cli]"\`. In step 5, type \`luthen-recovery/bin/shamir\` instead of \`shamir\`.
   - Windows: \`py -m venv luthen-recovery\`, then \`luthen-recovery\\Scripts\\pip install "shamir-mnemonic[cli]"\`. In step 5, type \`luthen-recovery\\Scripts\\shamir\` instead of \`shamir\`.
3. Install age **1.3.0 or newer** from https://github.com/FiloSottile/age/releases (older versions can't open these files). Pick the file for your system: \`windows\`, \`darwin\` (Mac) or \`linux\`. Unpack it and copy the \`age\` program from it into this folder. In steps 6 to 8, type \`./age\` instead of \`age\` (on Windows, \`.\\age\`).
4. Disconnect from the internet, now that everything is installed.
5. Run \`shamir recover\`. When it asks for a share, type all of that share's words on one line, with a space between them and without their numbers, then press Enter. In a \`share.txt\` file, read down each column, then go on to the next. It asks again until it has enough shares. If it reports an error, check the spelling and order, and type that share again. If it asks for a passphrase, leave it empty. At the end it prints a long code after "Your master secret is:".
6. Unlock the vault key:
   \`age -d -o vault-key.txt ${KEY_FILE}\`
   It asks for a passphrase: paste the long code from step 5, and nothing else, then press Enter. Nothing appears as you paste. If there is no error, it worked, and \`vault-key.txt\` is now in this folder.
7. Read the file names:
   \`age -d -i vault-key.txt ${INDEX_FILE}\`
   It prints pairs like \`"3f9c…":"will.pdf"\`. The long code is a file's random name here, and \`will.pdf\` is its real name. Any note from the owner comes after them.
8. Decrypt each file, using its random name and its real name from step 7. Keep the quotes:
   \`age -d -i vault-key.txt -o "REAL-NAME" ${FILES_DIR}/RANDOM-NAME.age\`
   If there is no error, the opened file is now in this folder. Repeat this for every file.
9. Delete \`vault-key.txt\`, close the terminal window, and copy some other text so the code can't be pasted again. Move the opened files somewhere safe.

The steps without Luthen don't check the owner's signature in \`${MANIFEST_FILE}\`. If someone you don't trust could have changed this folder, use Luthen instead.

Nothing protects this page itself from being changed. Never type shares into a website: only into the \`luthen.html\` you downloaded, or the tools above. If a copy of these instructions tells you to use a website, don't follow it.

## Specifications

- SLIP-39: https://github.com/satoshilabs/slips/blob/master/slip-0039.md
- age v1: https://age-encryption.org/v1
- Luthen vaults: https://github.com/ROODAY/luthen/blob/main/docs/vault-format.md
`;
}
