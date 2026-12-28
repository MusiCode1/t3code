#!/usr/bin/env python3
"""Fails when the fork's edits inside an upstream file grow past what fork-footprint.json records.

Every line the fork changes in an upstream file can conflict with the next sync. Fork code belongs
in its own module, and the upstream file keeps a short call to it.

    scripts/fork-footprint.py            check
    scripts/fork-footprint.py --update   record edits that shrank; never raises a limit

Raising a limit is a decision: edit fork-footprint.json by hand and say why in the commit.
"""

import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RECORD = ROOT / "scripts/fork-footprint.json"
# A hook of an import and a few lines needs no entry.
UNLISTED = 12
# Upstream edits around ours shift the count a little on every sync.
SLACK = 10
# Resolved by fork-merge.py, regenerated, or never the cause of a hard conflict.
IGNORED = re.compile(
    r"i18n/translations/|(^|/)pnpm-lock\.yaml$|\.(md|snap)$|(^|/)docs/"
    r"|\.(test|testkit|spec|fixture)\.[cm]?[jt]sx?$|agentContextBudget\.json$"
)


def git(*args):
    return subprocess.run(
        ["git", *args], cwd=ROOT, check=True, capture_output=True, text=True
    ).stdout


def main():
    merge = git(
        "log", "-1", "--merges", "--grep=^chore: merge ttv20", "--format=%P", "HEAD"
    ).split()
    if len(merge) < 2:
        print("fork-footprint: no upstream merge in this history; nothing to compare.")
        return 0
    upstream = merge[1]
    sizes = {}
    changes = git(
        "diff", "-w", "--no-renames", "--diff-filter=M", "--numstat", "-z", upstream
    )
    for entry in filter(None, changes.split("\0")):
        added, removed, path = entry.split("\t")
        if added != "-" and not IGNORED.search(path):
            sizes[path] = int(added) + int(removed)
    recorded = json.loads(RECORD.read_text()) if RECORD.exists() else {}

    if "--update" in sys.argv[1:]:
        first = not recorded
        kept = {
            path: size if first else min(size, recorded[path])
            for path, size in sorted(sizes.items())
            if size > UNLISTED and (first or path in recorded)
        }
        RECORD.write_text(json.dumps(kept, indent=2) + "\n")
        print(f"fork-footprint: {len(kept)} files, {sum(kept.values())} lines recorded.")
        return 0

    grown = [
        (path, size, recorded.get(path, 0))
        for path, size in sorted(sizes.items())
        if size > max(UNLISTED, recorded.get(path, 0) + SLACK)
    ]
    for path, size, limit in grown:
        print(f"{path}: {size} changed lines, {limit or UNLISTED} allowed")
    if grown:
        print(
            f"\nThese upstream files (compared with {upstream[:10]}) carry more fork code than "
            "recorded.\nMove it to a module of its own and leave a short call, or raise the limit in "
            "scripts/fork-footprint.json on purpose."
        )
        return 1
    print(f"fork-footprint: {len(sizes)} upstream files within their limits.")
    return 0


sys.exit(main())
