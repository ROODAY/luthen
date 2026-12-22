<p align="center">
  <img src="assets/logo.png" alt="Luthen logo" width="128">
</p>

# Luthen

Luthen is a command-line tool that encrypts a file with age and splits the encryption key into SLIP-39 mnemonic shares, so that a chosen number of shares is needed to recover the file. It runs entirely offline. A [web app](#web-app) does the same in the browser; its `seal` zips have the same contents as the CLI's `seal` folders.

## Install

Download the binary for your platform, plus `SHA256SUMS`, from the [Releases](https://github.com/ROODAY/luthen/releases) page. On Linux and macOS, make it executable with `chmod +x`.

### Run from source

Install the Bun version in `.bun-version`, then:

```
bun install
bun src/cli/main.ts --help
```

### Run with Node or Bun

If you already have Node 22 or newer, or Bun, download `luthen.mjs` (about 150 KB instead of the ~100 MB binaries, which embed a JavaScript runtime) plus `SHA256SUMS` from [Releases](https://github.com/ROODAY/luthen/releases), verify it like a binary (`gh attestation verify luthen.mjs --repo ROODAY/luthen`), and run:

```
node luthen.mjs --help
bun luthen.mjs --help
```

## Verify a release

Check the checksum, then the build provenance attestation:

```
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify luthen-linux-x64 --repo ROODAY/luthen
```

`luthen.mjs` and `luthen.html` (the [web app](#web-app)) are listed in `SHA256SUMS` and attested too.

On macOS, check the checksum with `shasum -a 256 -c SHA256SUMS --ignore-missing`. On Windows (PowerShell), run `Get-FileHash <file> -Algorithm SHA256` and compare the hash with the matching line in `SHA256SUMS`.

To rebuild it yourself, check out the release tag, install the Bun version in `.bun-version`, and run `bash scripts/build.sh dist`. The resulting `dist/SHA256SUMS` should match the published one.

## Web app

https://rooday.com/luthen does the same as the CLI in your browser, with everything computed locally. For offline use, download `luthen.html` from [Releases](https://github.com/ROODAY/luthen/releases) and open it. Its `seal` zips have the same contents as the CLI's bundle folders.

Verify the downloaded file like a binary:

```
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify luthen.html --repo ROODAY/luthen
```

To check the hosted page, compare the output of this with the `luthen.html` line in `SHA256SUMS`:

```
curl -s https://rooday.com/luthen/ | sha256sum
```

Develop with `bun run dev:web`; build `luthen.html` with `bun run build:web`.

## Usage

Split a file into 3 shares (one bundle directory each), any 2 of which recover it:

```
luthen seal secrets.txt --name secrets.txt --shares 3 --threshold 2 --out bundle
```

Recover it (omit share files to be prompted for the words):

```
luthen open bundle/share-1/secrets.txt.age -s bundle/share-1/share.txt -s bundle/share-2/share.txt -o secrets.txt
```

Options for sensitive files (`luthen.html` has the same ones):

- `--name <s>`: the encrypted file is called `vault.age` by default, because every holder sees its name. The original name is not recorded, so the recovered file is called `vault` unless you choose a name.
- `--pad`: hide the file's size. Luthen encrypts an ordinary zip of the file plus filler, so recovery gives `vault.zip`, with the original file and its name inside. Files under about 64 KB all look the same size; larger ones grow by about 12% at most.
- `--separate-ciphertext`: put the encrypted file in its own `encrypted-file` folder instead of with every share, so holders also need that file. Back it up: if every copy is lost, the shares recover nothing.
- `--allow-single-share`: needed for schemes that any one share can open, such as `--threshold 1`. Without it Luthen refuses them, since each holder's folder could then be opened by anyone who gets it.

Check that shares can decrypt a bundle without writing the plaintext:

```
luthen verify bundle/share-1/secrets.txt.age -s bundle/share-1/share.txt -s bundle/share-2/share.txt
```

Recovery never requires Luthen: see `RECOVERY.md` in any bundle.

### Vault kits

A vault holds several files that can change without new shares; the [format](docs/vault-format.md) is a draft. A vault kit is a folder with everything except the shares. Luthen can open kits, but no command creates them yet.

```
luthen verify kit -s alice/share.txt -s bob/share.txt
luthen open kit -s alice/share.txt -s bob/share.txt -o recovered
```

Both check the owner's signature. `open` writes the files to a new folder; if some are missing or damaged it recovers the rest, names the ones it could not, and exits with status 1. Without a good `index.age`, files are named by their IDs. Compare the version and date it prints with what you expect: a kit can be genuine but out of date. In the web app, add the kit's folder, or a zip of it, under Open or Verify.

## Security notes

- `luthen seal` encrypts files with symmetric cryptography only: a random 256-bit secret, split with SLIP-39, is the passphrase for age's scrypt mode, which encrypts with ChaCha20-Poly1305. No public-key cryptography (RSA, elliptic curves) protects the file, so Shor's algorithm does not apply. The age format uses a 128-bit key per file, which is the limit on the overall strength; no practical attack on it is known, classical or quantum.
- [Vault kits](#vault-kits) do use public-key cryptography. Their files are encrypted to an age hybrid key (ML-KEM-768 with X25519), designed to resist quantum computers as long as ML-KEM holds. The owner's signatures are Ed25519, which a quantum computer could forge; that would not reveal any files.
- For sensitive files, use a [verified](#verify-a-release) release on an offline machine, not the hosted page. The hosted page blocks its own network access, but that block is part of the page: it does not help if the server sends a tampered page.
- Require at least 2 shares, and store the holders' folders in different places. By default every folder contains the encrypted file, so enough holders together can open it without you; `--separate-ciphertext` changes that.
- Holders can see the encrypted file's name, its size (unless `--pad` is used), the sealing date, the scheme and their own label.
- Files Luthen writes (bundle files and `open` output) are created readable only by you (mode 0600, directories 0700). This has no effect on Windows.
- Memory hygiene is best effort. JavaScript cannot guarantee that secrets are wiped from memory: the age passphrase is an immutable string that stays until garbage collected, and the runtime may keep copies. Byte buffers holding the secret and the plaintext are zeroed where practical.
- The web app's page CSP forbids all network requests. Browser memory hygiene is best effort. Browser extensions can read page contents, so use a clean profile or open the downloaded `luthen.html` offline.

## Status

Pre-release. The interface and file formats may change without notice.

## Licensing

Luthen is source-available under the PolyForm Noncommercial License 1.0.0. It is not OSI open source. It is free for personal and noncommercial use. Commercial rights are reserved to the owner. See `LICENSE`. Release binaries also bundle third-party code under its own licenses (MIT, BSD-3-Clause); see `THIRD_PARTY_NOTICES.txt` attached to each release.

## Contributions

Pull requests are not accepted. Bug reports are welcome.
