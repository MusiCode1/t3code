#!/usr/bin/env python3
"""Focused Git fixtures for fork-footprint.py and fork-merge.py."""

import json
import os
import runpy
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parent


class GitFixture(unittest.TestCase):
    def setUp(self):
        scratch = SCRIPTS.parent / ".t3"
        scratch.mkdir(exist_ok=True)
        directory = tempfile.TemporaryDirectory(prefix="fork-python-", dir=scratch)
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.env = {
            **os.environ,
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "TMPDIR": str(self.root),
        }
        self.env.pop("FORK_MERGE_INCOMING", None)
        self.git("init", "--quiet", "--initial-branch=fork")
        self.git("config", "user.name", "Fork Test")
        self.git("config", "user.email", "fork-test@example.invalid")

    def command(self, *args):
        return subprocess.run(args, cwd=self.root, env=self.env, capture_output=True, text=True)

    def git(self, *args):
        result = self.command("git", *args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def write(self, file, contents):
        path = self.root / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(contents, encoding="utf-8")

    def commit(self, message, *paths):
        self.git("add", "--", *paths)
        self.git("commit", "--quiet", "-m", message)
        return self.git("rev-parse", "HEAD")


class FootprintTests(GitFixture):
    def setUp(self):
        super().setUp()
        self.record = self.root / "scripts/fork-footprint.json"
        self.write("scripts/fork-footprint.json", "{}\n")
        shutil.copyfile(SCRIPTS / "fork-footprint.py", self.record.with_suffix(".py"))
        self.lines = [f"line {index}\n" for index in range(80)]
        self.write("tracked\tfile.txt", "".join(self.lines))
        self.base = self.commit("Base", "tracked\tfile.txt")

    def footprint(self, *args):
        return self.command(sys.executable, "-I", "scripts/fork-footprint.py", *args)

    def test_requires_verified_upstream(self):
        result = self.footprint("--update")
        self.assertEqual(result.returncode, 1)
        self.assertIn("no unique verified upstream base", result.stderr)
        self.assertEqual(self.record.read_text(), "{}\n")
        result = self.footprint("--upstream", "missing")
        self.assertEqual(result.returncode, 1)
        self.assertIn("must resolve to an ancestor", result.stderr)

    def test_tracking_branch_uses_merge_base(self):
        self.git("switch", "--quiet", "-c", "upstream")
        self.write("upstream.txt", "incoming\n")
        incoming = self.commit("Upstream moved", "upstream.txt")
        self.git("update-ref", "refs/remotes/origin/upstream/rtl", incoming)
        self.git("switch", "--quiet", "fork")
        self.write("fork.txt", "fork only\n")
        self.commit("Fork moved", "fork.txt")
        automatic = self.footprint()
        explicit = self.footprint("--upstream", self.base)
        self.assertEqual(automatic.returncode, 0, automatic.stderr)
        self.assertIn(self.base[:12], automatic.stdout)
        self.assertEqual(automatic.stdout, explicit.stdout)
        self.assertEqual(self.footprint("--print-upstream").stdout, self.base + "\n")
        self.assertEqual(self.footprint("--print-upstream", "--upstream", self.base).stdout,
                         self.base + "\n")
        self.assertEqual(self.footprint("--print-upstream", "--upstream", incoming).returncode, 1)
        self.assertEqual(self.footprint("--upstream", incoming).returncode, 1)

    def test_trailer_identifies_second_parent_and_rejects_mismatch(self):
        self.git("switch", "--quiet", "-c", "a-new-upstream")
        self.write("incoming.txt", "incoming\n")
        incoming = self.commit("New upstream", "incoming.txt")
        self.git("switch", "--quiet", "fork")
        self.git(
            "merge", "--no-ff", "-m", f"Sync from a new source\n\nFork-Upstream: {incoming}",
            incoming,
        )
        self.git("switch", "--quiet", "-c", "feature")
        self.write("feature.txt", "feature\n")
        self.commit("Fork feature", "feature.txt")
        self.git("switch", "--quiet", "fork")
        self.git("merge", "--no-ff", "--no-edit", "feature")
        result = self.footprint()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(incoming[:12], result.stdout)
        self.git("switch", "--quiet", "feature")
        self.write("feature.txt", "edited feature\n")
        self.commit("Feature continued", "feature.txt")
        self.git("switch", "--quiet", "fork")
        self.git(
            "merge", "--no-ff", "-m", f"Bad upstream marker\n\nFork-Upstream: {self.base}",
            "feature",
        )
        result = self.footprint()
        self.assertEqual(result.returncode, 1)
        self.assertIn("second parent", result.stderr)

    def test_updates_tighten_limits_and_only_report_removed_lines(self):
        file = "tracked\tfile.txt"
        self.record.write_text(json.dumps({file: {"added": 4, "removed": 0, "hunks": 2}}))
        self.write(file, "".join(self.lines[:4] + ["hook\n"] + self.lines[35:]))
        result = self.footprint("--upstream", self.base, "--update")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.record.read_text())[file], {
            "added": 1, "removed": 31, "hunks": 1,
        })

        self.write(file, "".join(self.lines[:4] + ["hook\n"] + self.lines[35:70] + self.lines[71:]))
        result = self.footprint("--upstream", self.base)
        self.assertEqual(result.returncode, 1)
        self.assertIn("2 hunks (1 allowed)", result.stdout)
        self.assertNotIn(" added (", result.stdout)

        self.write(file, "".join(self.lines[:4] + ["hook\n", "another hook\n"] + self.lines[35:]))
        result = self.footprint("--upstream", self.base, "--update")
        self.assertEqual(result.returncode, 1)
        self.assertIn("2 added (1 allowed)", result.stdout)
        self.assertEqual(json.loads(self.record.read_text())[file], {
            "added": 1, "removed": 31, "hunks": 1,
        })

    def test_update_cannot_accept_a_new_over_budget_file(self):
        self.write("tracked\tfile.txt", "".join(self.lines) + "many new lines\n" * 13)
        result = self.footprint("--upstream", self.base, "--update")
        self.assertEqual(result.returncode, 1)
        self.assertIn("13 added (12 allowed)", result.stdout)
        self.assertEqual(json.loads(self.record.read_text())["tracked\tfile.txt"]["added"], 12)


class MergeTests(GitFixture):
    REGEX_EXPORT = (
        "export const special = /[/*]/;\nexport const Foo = 2;\n"
        "/** Other exports */\nexport const Other = 3;\n"
    )

    def test_untrusted_compiler_and_archive_are_not_executed(self):
        tool = self.root / "fork-merge.py"
        shutil.copyfile(SCRIPTS / tool.name, tool)
        self.write("node_modules/typescript-legacy/lib/typescript.js", "throw Error('untrusted')")
        inspect = runpy.run_path(str(tool))["inspect_exports"]
        with patch("subprocess.check_output", return_value=b"untrusted") as command:
            with self.assertRaisesRegex(RuntimeError, "unverified TypeScript archive"):
                inspect({"file.ts": "export const Foo = 1;"})
        command.assert_called_once()
        self.assertEqual(command.call_args.args[0][0], "curl")

    def package(self, name, entries):
        prefix = f"packages/{name}"
        manifest = f"{prefix}/package.json"
        self.write(manifest, json.dumps({"exports": {f"./{entry}": f"./{entry}.ts" for entry in entries}}))
        files = [manifest]
        for entry, source in entries.items():
            path = f"{prefix}/{entry}.ts"
            files.append(path)
            self.write(path, source)
        return files

    def prepare_merge(self, source, alpha_exports, *, conflict=False):
        consumer = "consumer.ts"
        if conflict:
            self.write(consumer, source + 'console.log("base");\n')
            self.commit("Base", consumer)
        else:
            self.write("base.txt", "base\n")
            self.commit("Base", "base.txt")
        self.git("branch", "upstream")
        self.write(consumer, source + 'console.log("fork");\n')
        self.commit("Fork consumer", consumer)
        self.git("switch", "--quiet", "upstream")
        files = self.package("alpha", alpha_exports) + self.package("beta", {
            "public": "export const Foo = 3;\n",
        })
        if conflict:
            self.write(consumer, source + 'console.log("upstream");\n')
            files.append(consumer)
        incoming = self.commit("Upstream exports", *files)
        self.git("switch", "--quiet", "fork")
        merge = self.command("git", "merge", "--no-ff", "--no-commit", incoming)
        self.assertEqual(merge.returncode, int(conflict), merge.stdout + merge.stderr)
        return consumer

    def test_unique_value_and_type_candidates_are_scoped_to_the_package(self):
        consumer = self.prepare_merge(
            'import { Foo as Value, type Foo as Shape } from "@t3tools/alpha/old";\n'
            'import type { Foo as Extra } from "@t3tools/alpha/old";\n'
            'import { Foo as Other } from "@t3tools/beta/old";\n'
            'import * as Effect from "effect/Effect";\n',
            {
                "type": "export type { Internal as Foo };\n",
                "value": "export const Foo = 1;\n",
                "comment": "/*\nexport const Foo = 42;\n*/\n",
                "string": 'export const Note = "https://example.invalid/; export const Foo = 3;";\n',
            },
        )
        result = self.command(sys.executable, "-I", str(SCRIPTS / "fork-merge.py"), "--modules")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        staged = self.git("show", f":{consumer}")
        self.assertIn('import { Foo as Value } from "@t3tools/alpha/value";', staged)
        self.assertIn('import type { Foo as Shape } from "@t3tools/alpha/type";', staged)
        self.assertIn('import type { Foo as Extra } from "@t3tools/alpha/type";', staged)
        self.assertIn('import { Foo as Other } from "@t3tools/beta/public";', staged)

    def prepare_fork_export(self, *, conflict=None):
        source = 'import { Bar } from "./base";\n\nexport const result = Bar;\n'
        common = {"common": "export const Foo = 1;\n"}
        self.write("consumer.ts", source)
        self.commit("Base", "consumer.ts", *self.package("alpha", common))
        self.git("branch", "upstream")
        self.write(
            "consumer.ts",
            'import { Foo } from "@t3tools/alpha/fork";\n' + source.replace("= Bar;", "= Bar + Foo;"),
        )
        ours = {**common, "fork": "export const Foo = 2;\n"}
        self.commit("Fork entry point", "consumer.ts", *self.package("alpha", ours))
        self.git("switch", "--quiet", "upstream")
        self.write("consumer.ts", source.replace("./base", "./other"))
        files = []
        if conflict == "manifest":
            files = self.package("alpha", {**common, "other": "export const Bar = 3;\n"})
        if conflict == "source":
            files = ["packages/alpha/fork.ts"]
            self.write(files[0], "export const Foo = 3;\n")
        incoming = self.commit("Upstream import", "consumer.ts", *files)
        self.git("switch", "--quiet", "fork")
        result = self.command("git", "merge", "--no-ff", "--no-commit", incoming)
        self.assertEqual(result.returncode, 1)
        self.assertIn("consumer.ts", self.git("ls-files", "-u"))

    def test_conflicted_consumer_uses_the_merged_package_map(self):
        self.prepare_fork_export()
        result = self.command(sys.executable, "-I", str(SCRIPTS / "fork-merge.py"), "--modules")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        staged = self.git("show", ":consumer.ts")
        self.assertIn('import { Foo } from "@t3tools/alpha/fork";', staged)
        self.assertIn('import { Bar } from "./other";', staged)

    def assert_unmerged_export_is_manual(self, conflict, path):
        self.prepare_fork_export(conflict=conflict)
        index = self.git("ls-files", "-u")
        self.assertIn(path, index)
        before = (self.root / "consumer.ts").read_bytes()
        result = self.command(sys.executable, "-I", str(SCRIPTS / "fork-merge.py"), "--modules")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(f"consumer.ts\tunresolved export source: {path}", result.stdout)
        self.assertEqual((self.root / "consumer.ts").read_bytes(), before)
        self.assertEqual(self.git("ls-files", "-u"), index)

    def test_unmerged_manifest_blocks_consumer_resolution(self):
        self.assert_unmerged_export_is_manual("manifest", "packages/alpha/package.json")

    def test_unmerged_source_blocks_consumer_resolution(self):
        self.assert_unmerged_export_is_manual("source", "packages/alpha/fork.ts")

    def test_existing_complex_exports_are_not_redirected(self):
        consumer = self.prepare_merge(
            'import { Foo } from "@t3tools/alpha/destructured";\n'
            'import { Foo as Second } from "@t3tools/alpha/multiple";\n'
            'import { Foo as Third } from "@t3tools/alpha/commented";\n'
            'import { Foo as Fourth } from "@t3tools/alpha/documented";\n'
            'import { Foo as Fifth } from "@t3tools/alpha/star";\n'
            'import { Foo as Sixth } from "@t3tools/alpha/template";\n'
            'import { Foo as Seventh } from "@t3tools/alpha/regex";\n',
            {
                "simple": "export const Foo = 1;\n",
                "destructured": "export const { Foo } = { Foo: 2 };\n",
                "multiple": "export const Other = 0, Foo = 3;\n",
                "commented": "const Foo = 4; export { Foo /* public */ };\n",
                "documented": "/** public */ export const Foo = 5;\n",
                "star": 'export * /* public */ from "./impl";\n',
                "regex": self.REGEX_EXPORT,
                "template": (
                    "`${condition ? `${organization}'s` : label}`;\n"
                    "export function Foo() { return 1; }\n"
                    "// don't consume the declaration between apostrophes\n"
                ),
            },
        )
        before = (self.root / consumer).read_bytes()
        index = self.git("ls-files", "--stage", "--", consumer)
        result = self.command(sys.executable, "-I", str(SCRIPTS / "fork-merge.py"), "--modules")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual((self.root / consumer).read_bytes(), before)
        self.assertEqual(self.git("ls-files", "--stage", "--", consumer), index)

    def assert_ambiguity_is_manual(self, *, conflict, alternative="export const Foo = 2;\n",
                                   primary="export const Foo = 1;\n"):
        consumer = self.prepare_merge(
            'import { Foo as Other } from "@t3tools/beta/old";\n'
            'import { Foo } from "@t3tools/alpha/old";\n'
            'import * as Effect from "effect/Effect";\n',
            {
                "z": alternative,
                "a": primary,
            },
            conflict=conflict,
        )
        before = (self.root / consumer).read_bytes()
        index = self.git("ls-files", "--stage", "--", consumer)
        result = self.command(sys.executable, "-I", str(SCRIPTS / "fork-merge.py"), "--modules")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(f"{consumer}\tambiguous value import Foo from @t3tools/alpha/old", result.stdout)
        self.assertIn("candidates: @t3tools/alpha/a, @t3tools/alpha/z", result.stdout)
        self.assertEqual((self.root / consumer).read_bytes(), before)
        self.assertEqual(self.git("ls-files", "--stage", "--", consumer), index)

    def test_ambiguity_in_a_clean_git_merge_stops_the_rewrite(self):
        self.assert_ambiguity_is_manual(conflict=False)

    def test_destructured_alternative_blocks_a_move(self):
        self.assert_ambiguity_is_manual(conflict=False, alternative="export const { Foo } = obj;\n")

    def test_two_uncertain_bindings_also_require_manual_resolution(self):
        self.assert_ambiguity_is_manual(
            conflict=False, primary="export const { x: Foo } = obj;\n",
            alternative="export const [Foo] = values;\n",
        )

    def test_second_binding_blocks_a_move(self):
        self.assert_ambiguity_is_manual(conflict=False, alternative="export let Bar = 0, Foo = 2;\n")

    def test_commented_export_blocks_a_move(self):
        self.assert_ambiguity_is_manual(
            conflict=False, alternative="const Foo = 2;\nexport { Foo /* public */ };\n",
        )

    def test_documented_declaration_blocks_a_move(self):
        self.assert_ambiguity_is_manual(conflict=False, alternative="/** public */ export const Foo = 2;\n")

    def test_nested_or_quoted_exports_are_not_destinations(self):
        consumer = self.prepare_merge(
            'import { Foo } from "@t3tools/alpha/old";\n'
            'import { Bar } from "@t3tools/alpha/old";\n',
            {
                "nested": "export namespace N { export const Foo = 1; }\n",
                "quoted": "const example = `\nexport const Bar = 2;\n`;\n",
            },
        )
        index = self.git("ls-files", "--stage", "--", consumer)
        result = self.command(sys.executable, "-I", str(SCRIPTS / "fork-merge.py"), "--modules")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.git("ls-files", "--stage", "--", consumer), index)

    def test_commented_star_blocks_a_move(self):
        self.assert_ambiguity_is_manual(conflict=False, alternative='export * /* public */ from "./impl";\n')

    def test_regex_before_an_export_does_not_hide_an_alternative(self):
        self.assert_ambiguity_is_manual(conflict=False, alternative=self.REGEX_EXPORT)

    def test_ambiguity_in_a_conflicted_git_merge_leaves_the_conflict(self):
        self.assert_ambiguity_is_manual(conflict=True)


if __name__ == "__main__":
    unittest.main()
