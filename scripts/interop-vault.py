#!/usr/bin/env python3
"""Interop test: a vault kit must be recoverable by following its RECOVERY.md with only the
reference `shamir` and `age` CLIs.

Usage: python scripts/interop-vault.py <dir written by scripts/make-vault-kit.ts>
Needs: pexpect, `shamir`, and `age` 1.3.0 or newer on PATH.
"""
import json
import os
import subprocess
import sys
import tempfile

from interop import age_decrypt, fail, shamir_recover


def main():
    if len(sys.argv) != 2:
        fail("usage: interop-vault.py <dir>")
    root = sys.argv[1]
    kit = os.path.join(root, "kit")
    with open(os.path.join(root, "shares.txt"), encoding="utf-8") as f:
        shares = f.read().splitlines()
    with tempfile.TemporaryDirectory() as tmp:
        identity = os.path.join(tmp, "vault-key.txt")
        age_decrypt(os.path.join(kit, "key.age"), identity, shamir_recover([shares[0], shares[2]]))

        def decrypt(path):
            return subprocess.run(["age", "-d", "-i", identity, path], check=True, capture_output=True).stdout

        names = json.loads(decrypt(os.path.join(kit, "index.age")))["names"]
        plain = os.path.join(root, "plain")
        if sorted(names.values()) != sorted(os.listdir(plain)):
            fail(f"wrong names: {names}")
        for file_id, name in names.items():
            with open(os.path.join(plain, name), "rb") as f:
                if f.read() != decrypt(os.path.join(kit, "files", f"{file_id}.age")):
                    fail(f"{name} differs from the original")
            print(f"ok: {name}")
    print("interop-vault: recovered")


if __name__ == "__main__":
    main()
