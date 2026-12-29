"""Exercise fork-sync with local Git repositories and recorded GitHub API responses."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("fork-sync.sh").resolve()
FORK = "https://github.com/example/fork.git"
RUN_ID = 1234567
JOBS = ["check:changed", "bun_aot", *(f"Tests {shard}/8" for shard in range(1, 9))]

GH = """#!/usr/bin/env python3
import json
import os
from pathlib import Path
import subprocess
import sys

root = Path(os.environ["FIXTURES"])
args = sys.argv[1:]
with (root / "requests").open("a") as log:
    print(json.dumps(args), file=log)
api = "repos/example/fork/actions/"
if api + "workflows/fork-check.yml/dispatches" in args:
    print((root / "dispatch-id").read_text())
elif args == ["api", api + "runs/1234567"]:
    print((root / "run.json").read_text())
elif args == ["api", "--paginate", api + "runs/1234567/attempts/2/jobs?per_page=100"]:
    race = root / "advance-auto"
    if race.exists():
        subprocess.run(["git", "-C", root / "fork.git", "update-ref", "refs/heads/sync/auto",
                        race.read_text().strip()], check=True)
    print((root / "jobs.json").read_text())
else:
    sys.exit(f"Unexpected gh invocation: {args}")
"""

RESOLVER = """from pathlib import Path
import subprocess

if Path("fail-resolver").exists():
    Path("partial-resolution").write_text("discard this")
    subprocess.run(["git", "add", "--", "partial-resolution"], check=True)
    Path("resolver-scratch").touch()
    raise SystemExit("ambiguous export Foo")
"""


class ForkSyncTest(unittest.TestCase):
    def setUp(self):
        test_dir = SCRIPT.parents[1] / ".t3"
        test_dir.mkdir(exist_ok=True)
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(dir=test_dir)))
        self.work = self.root / "work"
        self.fork = self.root / "fork.git"
        self.upstream = self.root / "upstream"
        self.state = self.root / "state"
        self.env = {
            **os.environ,
            "GIT_CONFIG_GLOBAL": str(self.root / "gitconfig"),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_ALLOW_PROTOCOL": "file",
            "GH_TOKEN": "test-token",
            "FORK_REPO": "example/fork",
            "FORK_BRANCH": "fork/main",
            "UPSTREAM_URL": str(self.upstream),
            "UPSTREAM_BRANCH": "incoming",
            "XDG_STATE_HOME": str(self.state),
            "REPORT": "",
            "FIXTURES": str(self.root),
            "PATH": f"{self.root}:{os.environ['PATH']}",
        }
        (self.root / "gh").write_text(GH)
        (self.root / "gh").chmod(0o755)
        (self.root / "dispatch-id").write_text(str(RUN_ID))
        self.git("config", "--global", "user.name", "Fork Sync Test")
        self.git("config", "--global", "user.email", "test@example.invalid")
        self.git("config", "--global", f"url.{self.fork.as_uri()}.insteadOf", FORK)
        self.git("init", "-q", "-b", "incoming", str(self.upstream))
        self.commit_file(self.upstream, "scripts/fork-merge.py", RESOLVER)
        self.commit_file(self.upstream, "shared.txt", "base\n")
        self.git("clone", "-q", "--bare", str(self.upstream), str(self.fork))
        self.git("clone", "-q", str(self.fork), str(self.work))
        self.main = self.commit_file(self.work, "shared.txt", "fork\n")
        self.git("push", "-q", FORK, "HEAD:refs/heads/fork/main", cwd=self.work)

    def git(self, *args, cwd=None):
        result = subprocess.run(["git", *args], cwd=cwd or self.root, env=self.env,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def commit_file(self, repo, path, content):
        file = repo / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content)
        self.git("add", "--", path, cwd=repo)
        self.git("commit", "-qm", f"Edit {path}", cwd=repo)
        return self.git("rev-parse", "HEAD", cwd=repo)

    def remote(self, branch):
        return self.git("for-each-ref", "--format=%(objectname)", f"refs/heads/{branch}",
                        cwd=self.fork)

    def sync(self, exit_status=0):
        result = subprocess.run(["bash", SCRIPT, self.work], capture_output=True, text=True,
                                env=self.env)
        self.assertEqual(result.returncode, exit_status, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def dispatch(self):
        incoming = self.commit_file(self.upstream, "upstream.txt", "upstream\n")
        self.assertIn("Prepared sync/auto", self.sync())
        candidate = self.remote("sync/auto")
        self.assertEqual(self.git("rev-parse", f"{candidate}^2", cwd=self.fork), incoming)
        trailer = self.git("show", "-s", "--format=%(trailers:key=Fork-Upstream,valueonly)",
                           candidate, cwd=self.fork)
        self.assertEqual(trailer, incoming)
        self.assertIn(f"run {RUN_ID}", self.sync())
        self.assertEqual(self.remote("fork/main"), self.main)
        self.assertEqual([path.read_text().strip() for path in self.state.glob("fork-sync/*/runs/*")],
                         [str(RUN_ID)])
        args = json.loads((self.root / "requests").read_text().splitlines()[0])
        self.assertEqual(args, ["api", "-H", "X-GitHub-Api-Version: 2026-03-10",
                               "repos/example/fork/actions/workflows/fork-check.yml/dispatches",
                               "-f", "ref=fork/main", "-f", f"inputs[ref]={candidate}",
                               "-f", f"inputs[base]={incoming}", "-f", "inputs[full_tests]=true",
                               "--jq", ".workflow_run_id"])
        return candidate, incoming

    def set_run(self, candidate, base, **override):
        run = {
            "id": RUN_ID,
            "display_title": f"fork-check ref={candidate} base={base} full_tests=true",
            "event": "workflow_dispatch",
            "path": ".github/workflows/fork-check.yml",
            "head_branch": "fork/main",
            "head_sha": self.main,
            "run_attempt": 2,
            "status": "completed",
            "conclusion": "success",
            **override,
        }
        (self.root / "run.json").write_text(json.dumps(run))

    def set_jobs(self, omit=None, conclusion="success", status="completed"):
        jobs = [{"name": name, "status": "completed", "conclusion": "success"} for name in JOBS]
        if omit:
            jobs = [job for job in jobs if job["name"] != omit]
        if conclusion != "success" or status != "completed":
            jobs[-1].update(conclusion=conclusion, status=status)
        # A paginated gh response contains multiple JSON objects on stdout.
        (self.root / "jobs.json").write_text(json.dumps({"jobs": jobs[:2]}) + "\n" +
                                             json.dumps({"jobs": jobs[2:]}))

    def test_promotes_only_after_the_saved_run_passes(self):
        candidate, base = self.dispatch()
        self.set_run(candidate, base, status="in_progress", conclusion=None)
        self.assertIn("pending", self.sync())
        self.assertEqual(self.remote("fork/main"), self.main)

        self.set_run(candidate, base)
        self.set_jobs()
        self.assertIn(f"Moved fork/main to {candidate}", self.sync())
        self.assertEqual(self.remote("fork/main"), candidate)

    def test_requires_an_id_from_dispatch(self):
        self.commit_file(self.upstream, "upstream.txt", "upstream\n")
        self.assertIn("Prepared sync/auto", self.sync())
        (self.root / "dispatch-id").write_text("")
        self.assertIn("GitHub did not return a workflow run ID", self.sync(exit_status=1))
        self.assertEqual(list(self.state.glob("fork-sync/*/runs/*")), [])
        self.assertEqual(self.remote("fork/main"), self.main)

    def test_rejects_mismatched_metadata(self):
        candidate, base = self.dispatch()
        self.set_jobs()
        for override in (
            {"display_title": f"fork-check ref={candidate} base={base} full_tests=false"},
            {"display_title": f"fork-check ref={candidate} base={self.main} full_tests=true"},
            {"display_title": f"fork-check ref={self.main} base={base} full_tests=true"},
            {"display_title": f"Check {candidate} against {base}"},
            {"id": RUN_ID + 1},
            {"path": ".github/workflows/other.yml"},
            {"head_sha": base},
            {"event": "push"},
        ):
            with self.subTest(override=override):
                self.set_run(candidate, base, **override)
                self.sync()
                self.assertEqual(self.remote("fork/main"), self.main)
        requests = (self.root / "requests").read_text()
        self.assertNotIn("/jobs?", requests)
        self.assertEqual(requests.count("/dispatches"), 1)

    def test_rejects_a_failed_run_and_incomplete_job_sets(self):
        candidate, base = self.dispatch()
        self.set_jobs()
        self.set_run(candidate, base, conclusion="failure")
        self.assertIn("the run ended with failure", self.sync())
        self.assertEqual(self.remote("fork/main"), self.main)

        self.set_run(candidate, base)
        for name in JOBS:
            with self.subTest(missing_job=name):
                self.set_jobs(omit=name)
                self.sync()
                self.assertEqual(self.remote("fork/main"), self.main)
        for status, conclusion in [("completed", "skipped"), ("completed", "failure"),
                                   ("completed", "cancelled"), ("in_progress", None)]:
            with self.subTest(status=status, conclusion=conclusion):
                self.set_jobs(conclusion=conclusion, status=status)
                self.sync()
                self.assertEqual(self.remote("fork/main"), self.main)

    def test_new_upstream_advances_the_candidate_without_losing_its_commits(self):
        candidate, base = self.dispatch()
        self.set_run(candidate, base, conclusion="failure")
        self.sync()
        upstream = self.commit_file(self.upstream, "new.txt", "new upstream\n")
        self.assertIn("Prepared sync/auto", self.sync())
        new_candidate = self.remote("sync/auto")
        self.assertNotEqual(candidate, new_candidate)
        self.git("merge-base", "--is-ancestor", candidate, new_candidate, cwd=self.fork)
        self.git("merge-base", "--is-ancestor", upstream, new_candidate, cwd=self.fork)
        self.assertEqual(self.remote("fork/main"), self.main)

    def test_candidate_changed_during_verification(self):
        candidate, base = self.dispatch()
        self.set_run(candidate, base)
        self.set_jobs()
        self.git("checkout", "-q", "--detach", candidate, cwd=self.work)
        successor = self.commit_file(self.work, "manual.txt", "manual fix\n")
        self.git("push", "-q", FORK, f"{successor}:refs/heads/fixture", cwd=self.work)
        (self.root / "advance-auto").write_text(successor)
        self.assertIn("moved during sync", self.sync())
        self.assertEqual(self.remote("sync/auto"), successor)
        self.assertEqual(self.remote("fork/main"), self.main)

    def test_conflict_with_updated_main_preserves_candidate(self):
        self.git("checkout", "-q", "--detach", self.main, cwd=self.work)
        candidate = self.commit_file(self.work, "shared.txt", "manual candidate\n")
        self.git("push", "-q", FORK, "HEAD:refs/heads/sync/auto", cwd=self.work)
        self.git("checkout", "-q", "--detach", self.main, cwd=self.work)
        new_main = self.commit_file(self.work, "shared.txt", "new main\n")
        self.git("push", "-q", FORK, "HEAD:refs/heads/fork/main", cwd=self.work)
        self.commit_file(self.upstream, "upstream.txt", "upstream\n")
        self.assertIn("Merging fork/main into the existing sync/auto", self.sync())
        self.assertEqual(self.remote("sync/auto"), candidate)
        self.assertEqual(self.remote("fork/main"), new_main)
        self.assertEqual(self.git("status", "--porcelain", cwd=self.work), "")

    def test_resolver_failure_aborts_and_new_upstream_retries(self):
        incoming = self.commit_file(self.upstream, "fail-resolver", "fail\n")
        self.assertIn("ambiguous export Foo", self.sync())
        self.assertEqual(self.remote("fork/main"), self.main)
        self.assertEqual(self.remote("sync/auto"), "")
        self.assertEqual(self.git("status", "--porcelain", cwd=self.work), "")
        self.assertFalse((self.work / ".git/MERGE_HEAD").exists())
        repeated = self.sync()
        self.assertIn(f"Waiting for resolution of the merge between {self.main} and {incoming}", repeated)
        self.assertNotIn("ambiguous export Foo", repeated)

        self.git("rm", "-q", "--", "fail-resolver", cwd=self.upstream)
        self.git("commit", "-qm", "Fix upstream", cwd=self.upstream)
        self.assertIn("Prepared sync/auto", self.sync())
        self.assertTrue(self.remote("sync/auto"))
        self.assertEqual(self.remote("fork/main"), self.main)


if __name__ == "__main__":
    unittest.main()
