#!/usr/bin/env python3
"""Resolve the mechanical conflicts of a merge in progress: message catalogs and imports.

Run during a conflicted merge, from a trusted copy with python3 -I. A file whose conflicts are all
mechanical is staged. In other files the imports are resolved and the real conflicts stay marked.
Prints the paths that still need a person. `--modules` also rewrites imports of names their package
entry point does not export, in every file that differs from the incoming side. Exit 2 reports
ambiguous imports, including files Git merged without conflicts. Export analysis uses Node
and downloads the pinned TypeScript release with curl if a verified local copy is unavailable.
"""

import base64
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
from collections import defaultdict
from fnmatch import fnmatchcase
from functools import cache
from pathlib import Path

CATALOG = re.compile(r"(apps|packages)/[^/]+/src/(i18n/)?translations/[a-z]{2}(-[A-Z]{2})?\.json")
CODE = re.compile(r"\.[cm]?[jt]sx?$")


class Manual(Exception):
    pass


class AmbiguousImport(Manual):
    pass


def git(*args, data=None, ok=(0,), quiet=False):
    run = subprocess.run(
        ["git", *args], input=data, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL if quiet else None,
    )
    if run.returncode not in ok:
        raise subprocess.CalledProcessError(run.returncode, args)
    return run.stdout


# Catalogs: one entry per message, merged by key.


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Manual("duplicate key")
        result[key] = value
    return result


def message_text(text):
    """Each message's own source text, so a merge keeps the formatter's line breaks."""
    decoder = json.JSONDecoder()
    entries, pos = {}, text.index("{") + 1
    while True:
        pos = re.compile(r"[\s,]*").match(text, pos).end()
        if text[pos] == "}":
            return entries
        key, pos = decoder.raw_decode(text, pos)
        pos = re.compile(r"\s*:\s*").match(text, pos).end()
        _, end = decoder.raw_decode(text, pos)
        entries[key] = text[pos:end]
        pos = end


def merge_catalog(base, ours, theirs):
    b, o, t = (json.loads(text, object_pairs_hook=unique) for text in (base, ours, theirs))
    ours_text, theirs_text = message_text(ours), message_text(theirs)
    order = list(t)
    previous = None
    for key in o:
        if key not in t:
            order.insert(order.index(previous) + 1 if previous in t else len(order), key)
        previous = key
    lines, clashes = [], []
    for key in order:
        old, left, right = b.get(key), o.get(key), t.get(key)
        if left == right or left == old:
            value, text = right, theirs_text.get(key)
        elif right == old:
            value, text = left, ours_text.get(key)
        else:
            clashes.append(key)
            continue
        if value is not None:
            lines.append(f"  {json.dumps(key, ensure_ascii=False)}: {text}")
    if clashes:
        raise Manual(f"both sides changed {', '.join(clashes)}")
    return "{\n" + ",\n".join(lines) + "\n}\n"


def merge_budget(base, ours, theirs):
    """Measured sizes: both sides' changes add up. The budget test catches the rare exception."""
    b, o, t = (json.loads(text, object_pairs_hook=unique) for text in (base, ours, theirs))
    if not b.keys() == o.keys() == t.keys():
        raise Manual("budgets measure different things")
    return json.dumps({key: o[key] + t[key] - b[key] for key in b}, indent=2) + "\n"


# Imports: merged by local name, in the incoming side's layout.

STATEMENT = re.compile(r"^import\b(?!\s*[(.])[^;]*?;[^\S\n]*\n", re.M)
GAP = re.compile(r"(?:[^\S\n]*(?://[^\n]*)?\n|/\*(?:(?!\*/).)*\*/[^\S\n]*\n)*", re.S)
SHAPE = re.compile(
    r"import\s+(?:(type)\s+)?(?:(.*?)\s*\bfrom\s*)?([\"'])([^\"']+)\3\s*(with\s*\{[^}]*\})?\s*;\s*$",
    re.S,
)

# The sync job runs a single trusted script before installing dependencies. Only
# run the pinned parser, never a package resolved from the merge in progress.
TS_VERSION = "6.0.3"
TS_SHA256 = "569177652966bd528c319171c7dd22860dbf72bde116cbc4f644f1d02bb12e39"
TS_INTEGRITY = "y2TvuxSZPDyQakkFRPZHKFm+KKVqIisdg9/CZwm9ftvKXLP8NRWj38/ODjNbr43SsoXqNuAisEf1GdCxqWcdBw=="


@cache
def typescript():
    local = Path(__file__).resolve().parent / "node_modules/typescript-legacy/lib/typescript.js"
    if local.is_file():
        parser = local.read_bytes()
        if hashlib.sha256(parser).hexdigest() == TS_SHA256:
            return parser
    archive = subprocess.check_output([
        "curl", "-fsSL", "--retry", "2", "--max-time", "60",
        f"https://registry.npmjs.org/typescript/-/typescript-{TS_VERSION}.tgz",
    ])
    if hashlib.sha512(archive).digest() != base64.b64decode(TS_INTEGRITY):
        raise RuntimeError("unverified TypeScript archive")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        parser = tar.extractfile("package/lib/typescript.js").read()
    if hashlib.sha256(parser).hexdigest() != TS_SHA256:
        raise RuntimeError("unverified TypeScript parser")
    return parser


# Parse only top-level statements. No resolution, plugins, emit or evaluation.
INSPECT_EXPORTS = r"""
const ts = require("./typescript.cjs");
const files = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
function inspect([file, source]) {
  const values = [], types = [], maybeValues = [], maybeTypes = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  if (!source || tree.parseDiagnostics.length) return [[], [], [null], [null]];
  function binding(name) {
    if (ts.isIdentifier(name)) values.push(name.text);
    else for (const item of name.elements) if (ts.isBindingElement(item)) binding(item.name);
  }
  for (const item of tree.statements) {
    if (ts.isExportDeclaration(item)) {
      const clause = item.exportClause;
      if (!clause) {
        maybeTypes.push(null);
        if (!item.isTypeOnly) maybeValues.push(null);
      } else if (ts.isNamespaceExport(clause)) {
        types.push(clause.name.text);
        if (!item.isTypeOnly) values.push(clause.name.text);
      } else {
        for (const entry of clause.elements) {
          if (item.isTypeOnly || entry.isTypeOnly) types.push(entry.name.text);
          else {
            // A plain re-export may carry either kind. Don't infer a destination.
            maybeValues.push(entry.name.text);
            maybeTypes.push(entry.name.text);
          }
        }
      }
      continue;
    }
    if (ts.isExportAssignment(item) && item.isExportEquals) {
      maybeValues.push(null);
      maybeTypes.push(null);
      continue;
    }
    const flags = ts.getCombinedModifierFlags(item);
    if (!(flags & ts.ModifierFlags.Export) || flags & ts.ModifierFlags.Default) continue;
    if (ts.isVariableStatement(item)) {
      for (const decl of item.declarationList.declarations) binding(decl.name);
    } else if (ts.isFunctionDeclaration(item)) values.push(item.name.text);
    else if (ts.isInterfaceDeclaration(item) || ts.isTypeAliasDeclaration(item)) types.push(item.name.text);
    else if (ts.isClassDeclaration(item) || ts.isEnumDeclaration(item) || ts.isModuleDeclaration(item)) {
      types.push(item.name.text);
      values.push(item.name.text);
    } else {
      maybeValues.push(null);
      maybeTypes.push(null);
    }
  }
  return [values, types, maybeValues, maybeTypes];
}
process.stdout.write(JSON.stringify(files.map(inspect)));
"""


def inspect_exports(sources):
    if not sources:
        return {}
    with tempfile.TemporaryDirectory() as directory:
        Path(directory, "typescript.cjs").write_bytes(typescript())
        result = subprocess.check_output(
            ["node", "--no-addons", "--input-type=commonjs", "-e", INSPECT_EXPORTS],
            input=json.dumps(list(sources.items())).encode(), cwd=directory,
            env={key: value for key, value in os.environ.items() if not key.startswith("NODE_")},
        )
    return dict(zip(sources, json.loads(result), strict=True))


class Modules:
    """Finds the module that exports a name once a workspace package drops an entry point."""

    def __init__(self, unmerged, strict=False):
        self.unmerged, self.packages, self.names, self.opaque = unmerged, {}, {}, {}
        # Also corrects names an entry point does not declare: git joins one side's new name
        # to the other side's narrower import without a conflict.
        self.strict = strict

    def text(self, path):
        # Stage zero includes the fork's own entry points as well as incoming ones.
        if path in self.unmerged:
            raise AmbiguousImport(f"unresolved export source: {path}")
        return git("show", f":{path}", ok=(0, 128), quiet=True).decode("utf-8")

    def exports(self, package):
        if package not in self.packages:
            text = self.text(f"packages/{package}/package.json")
            exports = json.loads(text).get("exports", {}) if text else None
            self.packages[package] = exports if isinstance(exports, dict) else None
        return self.packages[package]

    def candidates(self, package, name, is_type):
        if package not in self.names:
            found, opaque = defaultdict(set), defaultdict(set)
            sources, targets = {}, []
            for entry, target in self.exports(package).items():
                conditional = isinstance(target, dict) and (
                    not target.keys() <= {"types", "import", "default"}
                    or ("import" in target and "default" in target and target["import"] != target["default"])
                )
                if "*" in entry or conditional:
                    opaque[None, False].add(entry)
                    opaque[None, True].add(entry)
                    continue
                runtime = target.get("import", target.get("default")) if isinstance(target, dict) else target
                types = target.get("types", runtime) if isinstance(target, dict) else target
                for kind, source_path in ((False, runtime), (True, types)):
                    if not isinstance(source_path, str) or not CODE.search(source_path):
                        opaque[None, kind].add(entry)
                        continue
                    if source_path not in sources:
                        sources[source_path] = self.text(os.path.normpath(f"packages/{package}/{source_path}"))
                    targets.append((entry, kind, source_path))
            parsed = inspect_exports(sources)
            for entry, kind, source_path in targets:
                values, types, maybe_values, maybe_types = parsed[source_path]
                for exported in types if kind else values:
                    found[exported, kind].add(entry)
                for exported in maybe_types if kind else maybe_values:
                    opaque[exported, kind].add(entry)
            self.names[package] = found
            self.opaque[package] = opaque
        opaque = self.opaque[package]
        return (
            self.names[package].get((name, is_type), set()),
            opaque[None, is_type] | opaque.get((name, is_type), set()),
        )

    def resolve(self, module, name, is_type):
        match = re.fullmatch(r"@t3tools/([^/]+)(/.+)?", module)
        exports = match and self.exports(match[1])
        if not exports:
            return module
        package = match[1]
        current = "." + (match[2] or "")
        if current in exports and not self.strict:
            return module
        if current not in exports and any("*" in entry and fnmatchcase(current, entry) for entry in exports):
            return module
        candidates, opaque = self.candidates(package, name, is_type)
        if current in candidates or current in opaque:
            return module
        if any(current in group for group in self.candidates(package, name, not is_type)):
            # Plain imports can carry types, and type-only imports can be used in typeof queries.
            return module
        possible = candidates | opaque
        if len(possible) > 1:
            choices = ", ".join(f"@t3tools/{package}{entry[1:]}" for entry in sorted(possible))
            kind = "type" if is_type else "value"
            raise AmbiguousImport(f"ambiguous {kind} import {name} from {module}; candidates: {choices}")
        return f"@t3tools/{package}{next(iter(candidates))[1:]}" if candidates else module


def parse(statement, modules):
    """The statement's bindings as {local: (module, imported, is_type, attributes)}."""
    match = SHAPE.fullmatch(statement)
    if not match or re.search(r"/[/*]", (match[2] or "")):
        raise Manual("unreadable import")
    type_only, clause, _, module, attributes = match.groups()
    attributes = attributes or ""
    if clause is None:
        return {f"side effect {module}": (module, "", False, attributes)}
    result = {}
    braces = re.search(r"\{(.*)\}", clause, re.S)
    if braces:
        for part in filter(None, (item.strip() for item in braces[1].split(","))):
            words = part.split()
            is_type = bool(type_only) or (words[0] == "type" and len(words) in (2, 4))
            if words[0] == "type" and len(words) in (2, 4):
                words = words[1:]
            source = modules.resolve(module, words[0], is_type)
            result[words[-1]] = (source, words[0], is_type, attributes)
        clause = clause[: braces.start()] + clause[braces.end() :]
    for part in filter(None, (item.strip() for item in clause.split(","))):
        words = part.split()
        name = "*" if words[0] == "*" else "default"
        result[words[-1]] = (module, name, bool(type_only), attributes)
    return result


def same(left, right):
    def identity(binding):
        module, name = binding[0], binding[1]
        # `import * as X from "pkg/X"` and `import { X } from "pkg"` name one Effect module.
        if name == "*" and module.startswith("effect/"):
            module, name = module.rsplit("/", 1)
        return module, name

    return left is right or (bool(left) and bool(right) and identity(left) == identity(right))


def render(bindings):
    """One statement for bindings that share a module and attributes."""
    module, _, _, attributes = next(iter(bindings.values()))
    all_types = all(binding[2] for binding in bindings.values())
    head, named = [], []
    for local, (_, name, is_type, _) in bindings.items():
        if name == "":
            return f'import "{module}";\n'
        if name == "*":
            head.append(f"* as {local}")
        elif name == "default":
            head.append(local)
        else:
            prefix = "type " if is_type and not all_types else ""
            named.append(prefix + (name if name == local else f"{name} as {local}"))
    start = "import type " if all_types else "import "
    end = f' from "{module}"{" " + attributes if attributes else ""};\n'
    if not named:
        return start + ", ".join(head) + end
    lead = "".join(f"{item}, " for item in head)
    line = f"{start}{lead}{{ {', '.join(named)} }}{end}"
    if len(line) <= 101:
        return line
    return f"{start}{lead}{{\n" + "".join(f"  {item},\n" for item in named) + "}" + end


def split(text, modules):
    """Cuts each run of imports out of a file: the body with markers, and the runs."""
    runs, body, pos = [], [], 0
    match = STATEMENT.search(text)
    while match:
        body.append(text[pos : match.start()])
        run, comment = [], ""
        while True:
            run.append((comment, match[0], parse(match[0], modules)))
            pos = match.end()
            gap = GAP.match(text, pos)
            following = STATEMENT.match(text, gap.end())
            if not following:
                break
            comment, match = gap[0], following
        body.append(None)
        runs.append(run)
        match = STATEMENT.search(text, pos)
    body.append(text[pos:])
    return body, runs


def joined(body, count):
    parts, index = [], 0
    for part in body:
        if part is None:
            if index < count:
                parts.append(f"//@fork-merge imports {index}\n")
            index += 1
        else:
            parts.append(part)
    return "".join(parts)


def merge_text(base, ours, theirs):
    with tempfile.TemporaryDirectory() as directory:
        names = []
        for name, text in (("ours", ours), ("base", base), ("theirs", theirs)):
            names.append(os.path.join(directory, name))
            with open(names[-1], "w", encoding="utf-8", newline="") as file:
                file.write(text)
        run = subprocess.run(
            ["git", "merge-file", "-p", "-L", "ours", "-L", "base", "-L", "theirs", *names],
            stdout=subprocess.PIPE,
        )
    if run.returncode < 0 or run.returncode > 127:
        raise Manual("merge-file failed")
    return run.stdout.decode("utf-8"), run.returncode


def merge_code(base, ours, theirs, modules):
    (b_body, b_runs), (o_body, o_runs), (t_body, t_runs) = (
        split(text, modules) for text in (base, ours, theirs)
    )
    if not t_runs or not o_runs:
        return merge_text(base, ours, theirs)
    count = len(t_runs)
    text, conflicts = merge_text(
        joined(b_body, count), joined(o_body, count), joined(t_body, count)
    )
    if any(text.count(f"//@fork-merge imports {index}\n") != 1 for index in range(count)):
        raise Manual("imports moved")

    b, o, t = (
        {local: value for run in runs for _, _, found in run for local, value in found.items()}
        for runs in (b_runs, o_runs, t_runs)
    )
    code = re.sub(r"//[^\n]*", "", text)
    used = lambda local: local.startswith("side effect") or bool(
        # Not a property such as Function.pipe, but still a spread.
        re.search(rf"(?<![\w$])(?<!(?<!\.)\.){re.escape(local)}(?![\w$])", code)
    )
    final = {}
    for local in dict.fromkeys([*t, *o]):
        old, left, right = b.get(local), o.get(local), t.get(local)
        if same(left, right):
            value = right if left[2] or not right[2] else (*right[:2], False, right[3])
        elif left is None or right is None:
            present = left or right
            # One side dropped it; the merged body decides whether the other still needs it.
            value = present if used(local) and not (old and local.startswith("side")) else None
        elif same(left, old):
            value = right
        elif same(right, old):
            value = left
        else:
            raise Manual(f"both sides import {local} differently")
        if value:
            final[local] = value

    comments = {comment for run in b_runs for comment, _, _ in run}
    notes = {
        next(iter(found)): comment
        for run in o_runs
        for comment, _, found in run
        if comment.strip() and comment not in comments
    }
    placed = set()
    for index, run in enumerate(t_runs):
        output = []
        for comment, raw, found in run:
            kept = {local: final[local] for local in found if local in final}
            moved = {k for k, v in kept.items() if not same(v, found[k])}
            kept = {k: v for k, v in kept.items() if k not in moved}
            module = next(iter(found.values()))[0]
            mergeable = all(v[1] not in ("*", "", "default") for v in found.values())
            types = all(v[2] for v in found.values())
            for local, value in final.items():
                if (
                    mergeable
                    and local not in t
                    and local not in placed
                    and local not in notes
                    and value[0] == module
                    and value[1] not in ("*", "", "default")
                    and (value[2] or not types)
                ):
                    kept[local] = value
            placed.update(kept)
            if not kept:
                continue
            note = "".join(notes[local] for local in kept if local in notes)
            if note and note.strip() not in comment:
                comment += note.lstrip("\n")
            output.append(comment + (raw if kept == found else render(kept)))
        if index == 0:
            groups = {}
            for local, value in final.items():
                if local not in placed and (local not in t or not same(value, t[local])):
                    single = local if value[1] in ("*", "", "default") or local in notes else ""
                    groups.setdefault((value[0], value[3], value[2], single), {})[local] = value
            for group in groups.values():
                placed.update(group)
                note = "".join(notes[local] for local in group if local in notes)
                output.append(note.lstrip("\n") + render(group))
        text = text.replace(f"//@fork-merge imports {index}\n", "".join(output))
    return text, conflicts


def move_modules():
    """Rewrites imports of names their entry point does not export, outside the conflicted files.

    `import { X } from "effect/pkg"` becomes `import * as X from "effect/pkg/X"`, the form the
    linter asks for, where another file already imports that module.
    """
    effect_imports = git("grep", "--cached", "-hoE", 'from "effect/[A-Za-z0-9_/]+"', ok=(0, 1))
    effect = set(re.findall(r"effect/[\w/]+", effect_imports.decode()))
    unmerged = {
        os.fsdecode(line.split(b"\t", 1)[1])
        for line in git("ls-files", "-u", "-z").split(b"\0") if line
    }
    modules = Modules(unmerged, strict=True)
    changed, ambiguous = [], {}
    incoming = os.environ.get("FORK_MERGE_INCOMING", "MERGE_HEAD")
    paths = git("diff", "--cached", "--name-only", "-z", "--diff-filter=d", incoming)
    for path in map(os.fsdecode, filter(None, paths.split(b"\0"))):
        if path in unmerged or not CODE.search(path):
            continue
        with open(path, encoding="utf-8", newline="") as file:
            text = file.read()

        def replace(match):
            if "@t3tools/" not in match[0] and '"effect' not in match[0]:
                return match[0]
            try:
                found = parse(match[0], modules)
                module = SHAPE.fullmatch(match[0])[4]
            except AmbiguousImport:
                raise
            except Manual:
                return match[0]
            for local, value in found.items():
                target = f"{value[0]}/{local}"
                if re.match(r"effect(/|$)", value[0]) and value[1] == local and target in effect:
                    found[local] = (target, "*", *value[2:])
            if all(value[0] == module for value in found.values()):
                return match[0]
            groups = {}
            for local, value in found.items():
                groups.setdefault((value[0], value[2]), {})[local] = value
            return "".join(render(group) for group in groups.values())

        try:
            result = STATEMENT.sub(replace, text)
        except AmbiguousImport as error:
            ambiguous[path] = str(error)
            continue
        if result != text:
            with open(path, "w", encoding="utf-8", newline="") as file:
                file.write(result)
            git("add", "--", path)
            changed.append(path)
    return changed, ambiguous


def main():
    stages = {}
    for entry in git("ls-files", "-u", "-z").split(b"\0"):
        if entry:
            meta, path = entry.decode("utf-8").split("\t", 1)
            stages.setdefault(path, {})[meta.split()[2]] = meta.split()[1]
    modules = Modules(stages, strict="--modules" in sys.argv)
    manual = {}
    ambiguous = False
    for path, blobs in stages.items():
        try:
            if set(blobs) != {"1", "2", "3"}:
                raise Manual("deleted or added on one side")
            texts = [git("cat-file", "blob", blobs[stage]).decode("utf-8") for stage in "123"]
            if CATALOG.fullmatch(path):
                result, conflicts = merge_catalog(*texts), 0
            elif path.endswith("/agentContextBudget.json"):
                result, conflicts = merge_budget(*texts), 0
            elif CODE.search(path):
                result, conflicts = merge_code(*texts, modules)
            else:
                raise Manual("needs a person")
        except (Manual, UnicodeDecodeError) as error:
            manual[path] = str(error)
            ambiguous |= isinstance(error, AmbiguousImport)
            continue
        with open(path, "w", encoding="utf-8", newline="") as file:
            file.write(result)
        if conflicts:
            manual[path] = f"{conflicts} conflicts"
        else:
            git("add", "--", path)
    moved, blocked = move_modules() if "--modules" in sys.argv else ([], {})
    [print(f"moved\t{path}") for path in moved]
    print(f"Resolved {len(stages) - len(manual)} of {len(stages)}, moved imports in {len(moved)}")
    for path, reason in sorted((manual | blocked).items()):
        print(f"{path}\t{reason}")
    return 2 if ambiguous or blocked else 0


if __name__ == "__main__":
    sys.exit(main())
