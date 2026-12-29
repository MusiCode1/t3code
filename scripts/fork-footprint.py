#!/usr/bin/env python3
"""Check the fork's additions and diff hunks in upstream files.

Use --upstream <commit> to select an ancestor explicitly. Otherwise use the latest
first-parent merge carrying a Fork-Upstream trailer naming its second parent, or
find the merge base with the local upstream tracking refs.

--update records deletions and lowers ceilings. Raise a ceiling by editing
fork-footprint.json and explaining the increase in the commit.
"""

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RECORD = ROOT / "scripts/fork-footprint.json"
UPSTREAM_REFS = (
    "refs/fork-sync/upstream",
    "refs/remotes/origin/upstream/rtl",
    "refs/remotes/personal/upstream/rtl",
    "refs/remotes/upstream/HEAD",
    "refs/remotes/upstream/main",
)
CEILINGS = ("added", "hunks")
# A short hook can start with an import and a few lines.
UNLISTED = {"added": 12, "hunks": 3}
ZERO = {"added": 0, "removed": 0, "hunks": 0}
IGNORED = re.compile(
    r"i18n/translations/|(^|/)pnpm-lock\.yaml$|\.(md|snap)$|(^|/)docs/"
    r"|\.(test|testkit|spec|fixture)\.[cm]?[jt]sx?$|agentContextBudget\.json$"
)


def git(*args, missing_ok=False):
    result = subprocess.run(["git", *args], cwd=ROOT, capture_output=True)
    if missing_ok and result.returncode == 1:
        return None
    result.check_returncode()
    return result.stdout


def is_ancestor(ancestor, descendant):
    return git("merge-base", "--is-ancestor", ancestor, descendant, missing_ok=True) is not None


def upstream_base(explicit):
    if explicit is not None:
        commit = git(
            "rev-parse", "--verify", "--quiet", "--end-of-options", f"{explicit}^{{commit}}",
            missing_ok=True,
        )
        if commit:
            sha = commit.strip().decode("ascii")
            if is_ancestor(sha, "HEAD"):
                return sha
        raise ValueError(f"--upstream {explicit!r} must resolve to an ancestor of HEAD")

    merge = git(
        "log", "-1", "--first-parent", "--merges", "--regexp-ignore-case",
        "--grep=^Fork-Upstream:", "--format=%P%x00%(trailers:key=Fork-Upstream,valueonly,unfold)",
        "HEAD", "--",
    )
    if merge:
        parents, trailer = merge.decode("ascii").split("\0")
        parents = parents.split()
        if len(parents) == 2 and trailer.strip() == parents[1]:
            return parents[1]
        raise ValueError("Fork-Upstream trailer must name the upstream merge's second parent")

    bases = set()
    for ref in UPSTREAM_REFS:
        if git("show-ref", "--verify", "--quiet", ref, missing_ok=True) is not None:
            found = git("merge-base", "--all", "HEAD", ref, missing_ok=True)
            if found:
                bases.update(found.decode("ascii").split())
    latest = [
        base for base in bases
        if all(is_ancestor(other, base) for other in bases)
    ]
    if len(latest) == 1:
        return latest[0]
    raise ValueError("no unique verified upstream base; fetch the upstream ref or pass --upstream")


def measure(upstream):
    diff = git(
        "diff", "-w", "--no-renames", "--diff-filter=M", "--no-color", "--no-ext-diff",
        "--no-textconv", "--diff-algorithm=myers", "--inter-hunk-context=0",
        "--numstat", "-z", "--patch", "--unified=3", upstream, "--",
    )
    if not diff:
        return {}
    stats, separator, patch = diff.partition(b"\0\0")
    # Git emits NUL-delimited numstat entries and patch sections in the same file order.
    # Pair them so paths with tabs, newlines or Git quoting need only be decoded once.
    entries = stats.split(b"\0")
    sections = re.split(rb"\ndiff --git ", patch)
    if not separator or not patch.startswith(b"diff --git ") or len(entries) != len(sections):
        raise ValueError("could not match Git's numstat and patch output")
    sizes = {}
    for entry, section in zip(entries, sections):
        added, removed, path = entry.split(b"\t", 2)
        path = os.fsdecode(path)
        if added == b"-" or IGNORED.search(path):
            continue
        metrics = {
            "added": int(added),
            "removed": int(removed),
            "hunks": len(re.findall(rb"^@@ ", section, re.M)),
        }
        if metrics != ZERO:
            sizes[path] = metrics
    return sizes


def read_record():
    record = json.loads(RECORD.read_text(encoding="utf-8"))
    if not isinstance(record, dict) or any(
        not isinstance(metrics, dict) or metrics.keys() != ZERO.keys()
        or any(type(value) is not int or value < 0 for value in metrics.values())
        for metrics in record.values()
    ):
        raise ValueError("fork-footprint.json must record nonnegative added, removed and hunks counts")
    return record


def lower_ceilings(recorded, sizes):
    updated = {}
    for path in sorted(recorded.keys() | sizes.keys()):
        limit = recorded.get(path, UNLISTED)
        measured = sizes.get(path, ZERO)
        updated[path] = {
            "added": min(measured["added"], limit["added"]),
            "removed": measured["removed"],
            "hunks": min(measured["hunks"], limit["hunks"]),
        }
    return updated


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", metavar="COMMIT", help="upstream commit already in HEAD")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--update", action="store_true", help="record metrics without raising ceilings")
    mode.add_argument("--print-upstream", action="store_true", help="print the verified registry and footprint base")
    args = parser.parse_args()
    try:
        upstream = upstream_base(args.upstream)
        if args.print_upstream:
            print(upstream)
            return 0
        sizes = measure(upstream)
        recorded = read_record()
        if args.update:
            recorded = lower_ceilings(recorded, sizes)
            RECORD.write_text(json.dumps(recorded, indent=2) + "\n", encoding="utf-8")
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        detail = (
            error.stderr.decode(errors="replace").strip()
            if isinstance(error, subprocess.CalledProcessError) else str(error)
        )
        print(f"fork-footprint: {detail or error}", file=sys.stderr)
        return 1

    grown = False
    for path, metrics in sorted(sizes.items()):
        limit = recorded.get(path, UNLISTED)
        exceeded = [
            f"{metrics[key]} {key} ({limit[key]} allowed)"
            for key in CEILINGS if metrics[key] > limit[key]
        ]
        if exceeded:
            grown = True
            print(f"{path}: {', '.join(exceeded)}; {metrics['removed']} removed")
    if grown:
        print(
            f"fork-footprint: ceilings exceeded against {upstream[:12]}. "
            "Move fork code into its own module or explicitly raise the ceilings in "
            "scripts/fork-footprint.json."
        )
        return 1
    action = "recorded within" if args.update else "within"
    print(f"fork-footprint: {len(sizes)} upstream files {action} ceilings against {upstream[:12]}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
