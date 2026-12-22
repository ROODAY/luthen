# Luthen vault format

Status: draft. Not independently reviewed. `luthen open`, `luthen verify` and the web app can open a vault; only the library (`luthen/core`) can create one. The library is TypeScript source, so it needs Bun or a bundler.

`luthen seal` encrypts one file once, so changing the file means new shares. A vault holds many files that can change while the shares stay the same.

## Parts

| File | Contents |
|---|---|
| `key.age` | The vault key, sealed with the ordinary `luthen seal` format. The shares open this. |
| `index.age` | JSON: `names` (file ID to real name) and an optional `note`. Encrypted to the vault. |
| `files/<id>.age` | The files, each encrypted to the vault. IDs are 16 random bytes in hex. |
| `manifest.json` | The owner's signed list of the encrypted files. |
| `RECOVERY.md`, `slip39-wordlist.txt` | How to recover without Luthen. |

## Keys

- **Vault key:** an age post-quantum hybrid identity (`AGE-SECRET-KEY-PQ-1…`). Files are encrypted to its recipient (`age1pq1…`). Decrypting them with the `age` tool needs version 1.3.0 or newer.
- **Key file:** the identity and a newline, passed to `seal()`: a random 256-bit secret, split with SLIP-39, whose lowercase hex is the age passphrase. Schemes that one share can open are refused.
- **Root signing key:** Ed25519, seed = HKDF-SHA256(identity string, no salt, info `luthen/vault-root-signing/v1`).
- **Device key:** a random Ed25519 key for each of the owner's devices.

The recipient must come from the owner's device or vault key, never from whoever stores the files. A swapped recipient would encrypt new files to someone else, and the library can't detect that.

## Share set

The owner can keep the shares, with their scheme and labels, as JSON encrypted to the vault. Encryption doesn't show who wrote it, so readers must check that every share opens the current `key.age`, and that it holds this vault's key.

## Manifest

`manifest.json` has `format` (`luthen-vault-manifest-v1`), `payload`, `signature` and `certificate`. Payloads are JSON kept as the exact string that was signed.

- **Certificate payload:** `vault`, `device` (base64 public key), `created`. Signed by the root key, context `luthen/vault-device/v1`.
- **Manifest payload:** `vault`, `version`, `created`, `index` and `files`. Entries have `id`, `size` and `sha256` of the encrypted file. Signed by the device key, context `luthen/vault-manifest/v1`.
- **`vault`** is the SHA-256 of the recipient string.
- **Signatures** are Ed25519 over `context`, a zero byte, then the payload, in UTF-8.

A reader derives the root key from the recovered vault key, checks the certificate, then the manifest, then each file's size and hash. File names must be unique ignoring case, with no slashes or control characters. Software that saves files must still handle names its system can't store. Luthen replaces characters Windows forbids and invisible ones that can disguise an extension with `_`, shortens very long names, and numbers any that then clash.

## Changing things

| Change | What is replaced |
|---|---|
| Add, change or remove files | Those files, the index and the manifest |
| Resend a lost share | Nothing: the owner keeps the shares encrypted to the vault |
| Add or remove a holder, or change the threshold | `key.age` and every share |
| A leak is suspected | The vault key and everything encrypted to it |

## Check-ins

- **Check code:** 40 random bits stored with a share but unrelated to it. Checkers keep only a salted scrypt hash. It shows the holder can find their copy, not that the words are intact.
- **Possession key:** for apps that store the share. Ed25519, seed = HKDF-SHA256(share value, no salt, info `luthen/share-possession/v1`). It signs a challenge, and the checker keeps only the public key. Each challenge must be random, used once, and name the checker and the share; otherwise a proof could be replayed or relayed.

## Threat model

**Protected**

- Someone with every file here but too few shares learns the number and sizes of the files, when the list was signed, the sharing scheme, the set ID and the signing device's public key. Not the files' contents or names.
- Someone who knows only the public recipient can encrypt files to the vault, but cannot get them past the manifest check.
- Old shares do not open a reissued `key.age`.

**Not protected**

- Enough shares plus a copy of the matching `key.age` give the vault key, for old and new files alike. Reissuing does not disable copies of an old `key.age`. If one may have leaked, change the vault key.
- Whoever stores the files can hold back a newer manifest and show an older one that was validly signed. Software should show its version and date.
- The same applies to an old share set stored together with its matching old `key.age`. Owners' devices should remember the set ID they last issued.
- A stolen device key can sign manifests until the vault key is changed. It cannot decrypt anything.
- Recovery with only `shamir` and `age` does not check signatures.
- `RECOVERY.md` is not signed. Someone who can change a kit could replace it with instructions that steal shares. Holders should get the instructions from a copy they trust.
- Malware, or a changed copy of Luthen, on a device where the vault key or shares are used.
- Losing the owner's key and too many shares. There is no reset.
