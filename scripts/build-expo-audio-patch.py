#!/usr/bin/env python3
"""Build Expo Audio before installing pnpm dependencies (Python 3.12+, PyYAML, Git and curl).

Edit fork/patches/expo-audio, run this script, then refresh pnpm-lock.yaml with
pnpm install --lockfile-only. The Kotlin fragments run inside existing Expo classes.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PATCHES = runpy.run_path(ROOT / ".github/scripts/check-fork-patches.py")
SPEC = "expo-audio@58.0.12"
OUTPUT = f"patches/{SPEC}.patch"
SOURCES = Path("fork/patches/expo-audio")
AUDIO = Path("java/expo/modules/audio")


def rtl_patch(root, upstream):
    command = [sys.executable, "-I", "scripts/fork-footprint.py", "--print-upstream"]
    if upstream:
        command.extend(["--upstream", upstream])
    base = subprocess.check_output(command, cwd=root, text=True).strip()
    print(f"Building {SPEC} against RTL {base}", flush=True)
    return subprocess.check_output(["git", "show", f"{base}:{OUTPUT}"], cwd=root)


def overlay(package, sources):
    android = package / "android/src"
    for folder in ("main", "test"):
        for source in sorted((sources / folder).glob("*.kt")):
            target = android / folder / AUDIO / source.name
            # A file adopted by Expo or RTL must be reconciled explicitly.
            with target.open("xb") as file:
                file.write(source.read_bytes())

    for name in ("AudioModule.kt", "AudioPlaylist.kt", "AudioRecorder.kt"):
        target = android / "main" / AUDIO / name
        marker = f"// fork(expo-audio): include fragments/{name}\n".encode()
        data = target.read_bytes()
        if data.count(marker) != 1:
            raise ValueError(f"{name}: expected exactly one hook for fragments/{name}")
        target.write_bytes(data.replace(marker, (sources / "fragments" / name).read_bytes()))


def generate(package, rtl, sources):
    metadata = json.loads((package / "package.json").read_bytes())
    if f"{metadata['name']}@{metadata['version']}" != SPEC:
        raise ValueError(f"Expected a pristine {SPEC} release")

    # Isolate the temporary index, diff settings and attributes from the caller.
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", LC_ALL="C")

    def git(*args, data=None):
        return subprocess.check_output(["git", *args], cwd=package, input=data, env=env)

    def stage():
        git("-c", f"core.excludesFile={os.devnull}", "add", "--", *(p.name for p in package.iterdir() if p.name != ".git"))

    git("init", "--quiet", "--object-format=sha1")
    stage()
    pristine = git("write-tree").decode().strip()
    git("apply", "-", data=rtl)
    git("apply", sources / "hooks.patch")
    overlay(package, sources)
    stage()
    patch = git("-c", "diff.suppressBlankEmpty=true", "diff", "--cached", "--full-index",
                "--no-renames", pristine)
    git("read-tree", pristine)
    git("apply", "--cached", "--check", "-", data=patch)
    return patch


def build(root, *, check, upstream=None, archive=None):
    workspace, lock = PATCHES["lockfiles"](root)
    if workspace["patchedDependencies"].get(SPEC) != OUTPUT:
        raise ValueError(f"Expected {SPEC} at {OUTPUT} in pnpm-workspace.yaml")
    integrity = lock["packages"][SPEC]["resolution"]["integrity"]
    rtl = rtl_patch(root, upstream)
    scratch = root / ".t3"
    scratch.mkdir(exist_ok=True)
    with PATCHES["locked_release"](SPEC, integrity, archive=archive, scratch=scratch) as package:
        patch = generate(package, rtl, root / SOURCES)

    output = root / OUTPUT
    digest = hashlib.sha256(patch).hexdigest()
    if check:
        if not output.is_file() or output.read_bytes() != patch:
            raise ValueError(f"{OUTPUT} is stale. Run python3 -I scripts/build-expo-audio-patch.py")
        version = lock["importers"]["apps/mobile"]["dependencies"]["expo-audio"]["version"]
        snapshot = f"expo-audio@{version}"
        if (
            lock["patchedDependencies"].get(SPEC) != digest
            or not snapshot.startswith(f"{SPEC}(patch_hash={digest})")
            or snapshot not in lock["snapshots"]
        ):
            raise ValueError(f"pnpm-lock.yaml does not pin the generated {SPEC} patch")
    else:
        output.write_bytes(patch)
    print(f"{'Verified' if check else 'Wrote'} {OUTPUT} (sha256 {digest})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify the committed patch and pin")
    parser.add_argument("--upstream", help="RTL ancestor to verify with fork-footprint.py")
    parser.add_argument("--tarball", type=Path, help="use a local npm archive with the locked integrity")
    args = parser.parse_args()
    try:
        build(ROOT, check=args.check, upstream=args.upstream, archive=args.tarball)
    except (OSError, KeyError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"expo-audio: {error}")
