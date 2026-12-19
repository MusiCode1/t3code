"""Dependency-free bootstrap for fork-sync. Run from a trusted copy with python3 -I."""

import json
import re
import subprocess
import sys

CATALOG = re.compile(r"apps/(desktop|mobile|web)/src/i18n/translations/[a-z]{2}(-[A-Z]{2})?\.json")


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def decode(raw):
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    if not isinstance(data, dict) or not all(isinstance(v, (str, list, dict)) for v in data.values()):
        raise ValueError("expected a message catalog")
    return data


def merge(base, ours, theirs):
    result = {}
    for key in dict.fromkeys([*ours, *theirs]):
        old, left, right = base.get(key), ours.get(key), theirs.get(key)
        if left == right or right == old:
            value = left
        elif left == old:
            value = right
        else:
            raise ValueError(f"ambiguous edits or deletion against an edit at {key}")
        if value is not None:
            result[key] = value
    return result


def message_text(raw):
    # Keep the formatter's line breaks inside each GT message, including nested placeholders.
    text = raw.decode("utf-8")
    decoder = json.JSONDecoder()
    entries = {}
    pos = text.index("{") + 1
    while True:
        pos = re.compile(r"[\s,]*").match(text, pos).end()
        if text[pos] == "}":
            return entries
        key, pos = decoder.raw_decode(text, pos)
        pos = re.compile(r"\s*:\s*").match(text, pos).end()
        _, end = decoder.raw_decode(text, pos)
        entries[key] = text[pos:end]
        pos = end


def render(entries, ours, left, right):
    left_text, right_text = message_text(left), message_text(right)
    lines = []
    for key, value in entries.items():
        source = left_text if ours.get(key) == value else right_text
        lines.append(f"  {json.dumps(key, ensure_ascii=False)}: {source[key]}")
    return ("{\n" + ",\n".join(lines) + "\n}\n" if lines else "{}\n").encode()


def git(*args, data=None):
    return subprocess.run(["git", *args], input=data, stdout=subprocess.PIPE, check=True).stdout


def resolve():
    stages = {}
    for entry in git("ls-files", "-u", "-z").split(b"\0"):
        if not entry:
            continue
        meta, path = entry.decode("utf-8").split("\t", 1)
        mode, oid, stage = meta.split()
        if mode != "100644" or not CATALOG.fullmatch(path):
            raise ValueError("non-catalog conflict or unexpected file mode")
        stages.setdefault(path, {})[stage] = oid

    bases = git("merge-base", "--all", "HEAD", "MERGE_HEAD").decode().splitlines()
    if not stages or len(bases) != 1:
        raise ValueError("expected conflicts and a unique merge base")

    updates = []
    for path, blobs in stages.items():
        if set(blobs) != {"1", "2", "3"}:
            raise ValueError("missing catalog stage")
        raw = []
        for stage, ref in zip("123", [bases[0], "HEAD", "MERGE_HEAD"]):
            if git("rev-parse", f"{ref}:{path}").decode().strip() != blobs[stage]:
                raise ValueError("renamed or synthetic catalog stage")
            raw.append(git("cat-file", "blob", blobs[stage]))
        base, ours, theirs = map(decode, raw)
        output = render(merge(base, ours, theirs), ours, raw[1], raw[2])
        oid = git("hash-object", "-w", "--stdin", data=output).decode().strip()
        updates.append(f"100644 {oid}\t{path}\n")

    # Stage in one transaction without opening worktree paths or invoking clean filters.
    git("update-index", "--index-info", data="".join(updates).encode())


if __name__ == "__main__":
    try:
        resolve()
    except (ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Manual merge required: {error}")
