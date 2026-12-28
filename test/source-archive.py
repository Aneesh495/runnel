"""Independently compare a Git source archive's member bytes to a checkout."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tarfile


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args])


def verify(archive: Path) -> dict:
    commit = git("rev-parse", "HEAD").decode().strip()
    tree = git("rev-parse", "HEAD^{tree}").decode().strip()
    expected = {}
    for entry in git("ls-tree", "-rz", "HEAD").split(b"\0"):
        if not entry:
            continue
        metadata, name = entry.split(b"\t", 1)
        mode, kind, oid = metadata.decode().split()
        if kind != "blob" or mode not in ("100644", "100755"):
            raise ValueError("source archive only supports tracked regular files")
        expected[name.decode()] = (mode, oid)
    seen = set()
    with tarfile.open(archive, "r:gz") as contents:
        for member in contents:
            if member.isdir():
                continue
            if not member.isfile() or not member.name.startswith("runnel/"):
                raise ValueError("unexpected source archive member type or prefix")
            name = member.name.removeprefix("runnel/")
            if name not in expected or name in seen:
                raise ValueError("unexpected or repeated source archive member")
            mode, oid = expected[name]
            if bool(member.mode & 0o111) != (mode == "100755"):
                raise ValueError("source archive executable mode mismatch")
            stream = contents.extractfile(member)
            if stream is None:
                raise ValueError("missing source archive member bytes")
            data = stream.read()
            blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
            if blob != oid:
                raise ValueError(f"source archive blob mismatch: {name}")
            seen.add(name)
    if seen != expected.keys():
        raise ValueError("source archive missing tracked files")
    return {"version": 1, "commit": commit, "tree": tree, "members": len(seen),
            "archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
            "archive_size": archive.stat().st_size}


def main():
    if len(sys.argv) != 4 or sys.argv[1] not in ("write", "verify"):
        raise SystemExit("usage: source-archive.py write|verify ARCHIVE RECEIPT")
    archive, receipt = map(Path, sys.argv[2:])
    actual = verify(archive)
    if sys.argv[1] == "verify":
        saved = json.loads(receipt.read_text(encoding="utf-8"))
        if (not isinstance(saved, dict) or set(saved) != set(actual) or
                any(type(saved[key]) is not type(value) or saved[key] != value
                    for key, value in actual.items())):
            raise ValueError("source archive receipt differs from independent checkout")
    else:
        with receipt.open("x", encoding="utf-8") as handle:
            handle.write(json.dumps(actual, sort_keys=True, indent=2) + "\n")
    print(json.dumps(actual, sort_keys=True))


if __name__ == "__main__":
    main()
