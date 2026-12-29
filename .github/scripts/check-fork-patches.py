"""Verify pnpm's patch inventory and apply each patch to the locked npm release."""

import base64
from contextlib import contextmanager
import hashlib
from pathlib import Path
import subprocess
import tarfile
import tempfile

import yaml


def lockfiles(root):
    workspace = yaml.safe_load((root / "pnpm-workspace.yaml").read_text())
    # pnpm also writes its own toolchain as a separate YAML document.
    loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
    docs = yaml.load_all((root / "pnpm-lock.yaml").read_text(), Loader=loader)
    (lock,) = (doc for doc in docs if "patchedDependencies" in doc)
    return workspace, lock


def inventory(root):
    workspace, lock = lockfiles(root)
    patches = workspace["patchedDependencies"]
    hashes = lock["patchedDependencies"]
    if patches.keys() != hashes.keys():
        raise ValueError(f"Unmatched patch versions: {patches.keys() ^ hashes.keys()}")
    files = {str(p.relative_to(root)) for p in (root / "patches").glob("*.patch")}
    if set(patches.values()) != files or len(files) != len(patches):
        raise ValueError(f"Missing, duplicate or unregistered patches: {files ^ set(patches.values())}")

    patched = {key.split(")", 1)[0] + ")" for key in lock["snapshots"] if "(patch_hash=" in key}
    releases = []
    for spec, path in patches.items():
        patch = root / path
        digest = hashlib.sha256(patch.read_bytes()).hexdigest()
        if hashes[spec] != digest or f"{spec}(patch_hash={digest})" not in patched:
            raise ValueError(f"{path}: no matching locked patch for {spec}")
        integrity = lock["packages"][spec]["resolution"]["integrity"]
        releases.append((spec, patch, integrity))
    return releases


def check_patch(cwd, patch):
    # A temporary directory under a checkout must not inherit its Git prefix.
    subprocess.run(["git", "init", "-q"], cwd=cwd, check=True)
    data = patch.read_bytes()
    if patch.name == "dbus-next@0.10.2.patch":
        # pnpm represents this deletion with just the mode and full blob ID.
        # Restore the missing hunk only when Git produces the identical header.
        deletion = subprocess.run(
            ["git", "diff", "--no-index", "--full-index", "--", "CHANGELOG.md", "/dev/null"],
            cwd=cwd, stdout=subprocess.PIPE,
        )
        header = deletion.stdout.partition(b"--- a/")[0]
        if deletion.returncode != 1 or not header or not data.startswith(header + b"diff --git "):
            raise ValueError(f"{patch}: unexpected CHANGELOG.md deletion")
        data = deletion.stdout + data[len(header):]
    # micromark's import replacement has no context lines.
    flags = ["--unidiff-zero"] if patch.name == "micromark-extension-llm-math@3.1.0.patch" else []
    subprocess.run(["git", "apply", "--check", *flags, "-"], input=data, cwd=cwd, check=True)


@contextmanager
def locked_release(spec, integrity, *, archive=None, scratch=None):
    package, version = spec.rsplit("@", 1)
    name = package.split("/")[-1]
    url = f"https://registry.npmjs.org/{package}/-/{name}-{version}.tgz"
    with tempfile.TemporaryDirectory(dir=scratch) as tmp:
        if archive is None:
            archive = Path(tmp) / "release.tgz"
            subprocess.run(
                ["curl", "-fsSL", "--retry", "3", "--max-time", "90", "-o", archive, url],
                check=True,
            )
        with archive.open("rb") as source:
            digest = hashlib.file_digest(source, "sha512").digest()
        if integrity != "sha512-" + base64.b64encode(digest).decode():
            raise ValueError(f"{spec}: tarball does not match pnpm-lock.yaml")
        with tarfile.open(archive) as tar:
            tar.extractall(tmp, filter="data")
        yield Path(tmp) / "package"


def check_release(spec, patch, integrity):
    with locked_release(spec, integrity) as package:
        check_patch(package, patch)


if __name__ == "__main__":
    releases = inventory(Path(__file__).resolve().parents[2])
    for release in releases:
        print(f"Checking {release[0]} against {release[1].name}", flush=True)
        check_release(*release)
    print(f"Verified {len(releases)} locked patches.")
