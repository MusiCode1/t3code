"""Offline regression tests for composing the release, RTL patch and fork sources."""

import base64
import hashlib
from pathlib import Path
import runpy
import shutil
import sys
import tarfile
import unittest

SCRIPTS = Path(__file__).resolve().parent
GitFixture = runpy.run_path(SCRIPTS / "test-fork-python.py")["GitFixture"]
SPEC = "expo-audio@58.0.12"
OUTPUT = f"patches/{SPEC}.patch"
SOURCES = "fork/patches/expo-audio"


class ExpoAudioTest(GitFixture):
    def setUp(self):
        super().setUp()
        for script in ("scripts/fork-footprint.py", "scripts/build-expo-audio-patch.py",
                       ".github/scripts/check-fork-patches.py"):
            (self.root / script).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(SCRIPTS.parent / script, self.root / script)

        main = "android/src/main/java/expo/modules/audio"
        self.write("package/package.json", '{"name":"expo-audio","version":"58.0.12"}')
        for name in ("AudioModule.kt", "AudioPlaylist.kt", "AudioRecorder.kt"):
            self.write(f"package/{main}/{name}", "package expo.modules.audio\n")
        archive = self.root / "release.tgz"
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(self.root / "package", arcname="package")
        self.integrity = base64.b64encode(hashlib.sha512(archive.read_bytes()).digest()).decode()
        self.write(OUTPUT, f"""--- a/{main}/AudioModule.kt
+++ b/{main}/AudioModule.kt
@@ -1 +1,2 @@
 package expo.modules.audio
+// from RTL
""")
        base = self.commit("RTL", OUTPUT)
        self.git("update-ref", "refs/remotes/origin/upstream/rtl", base)
        self.output = self.root / OUTPUT
        self.output.unlink()
        self.write("pnpm-workspace.yaml", f"patchedDependencies:\n  {SPEC}: {OUTPUT}\n")
        self.lock("missing")
        hooks = ""
        for name in ("AudioModule.kt", "AudioPlaylist.kt", "AudioRecorder.kt"):
            context = " // from RTL\n" if name == "AudioModule.kt" else ""
            count = 2 if context else 1
            hooks += f"""--- a/{main}/{name}
+++ b/{main}/{name}
@@ -1,{count} +1,{count + 1} @@
 package expo.modules.audio
{context}+// fork(expo-audio): include fragments/{name}
"""
            self.write(f"{SOURCES}/fragments/{name}", f"// inserted into {name}\n")
        self.write(f"{SOURCES}/hooks.patch", hooks)
        self.write(f"{SOURCES}/main/ReadAloudFocus.kt", "internal class ReadAloudFocus\n")

    def lock(self, digest):
        version = f"58.0.12(patch_hash={digest})(peers)"
        self.write("pnpm-lock.yaml", f"""patchedDependencies:
  {SPEC}: {digest}
packages:
  {SPEC}:
    resolution: {{integrity: sha512-{self.integrity}}}
importers:
  apps/mobile:
    dependencies:
      expo-audio:
        version: {version}
snapshots:
  expo-audio@{version}: {{}}
""")

    def build(self, *args):
        return self.command(sys.executable, "-I", "scripts/build-expo-audio-patch.py",
                            "--tarball", "release.tgz", *args)

    def assert_rejected(self, reason, *args):
        result = self.build(*args)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(reason, result.stderr)

    def test_regeneration_and_read_only_drift_check(self):
        result = self.build()
        self.assertEqual(result.returncode, 0, result.stderr)
        patch = self.output.read_bytes()
        self.assertIn(b"+// from RTL\n+// inserted into AudioModule.kt", patch)
        self.assertIn(b"+internal class ReadAloudFocus", patch)
        self.assert_rejected("does not pin", "--check")
        self.lock(hashlib.sha256(patch).hexdigest())
        result = self.build("--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.output.write_bytes(b"edited")
        self.assert_rejected("is stale", "--check")
        self.assertEqual(self.output.read_bytes(), b"edited")
        self.assertEqual(self.build().returncode, 0)
        self.assertEqual(self.output.read_bytes(), patch)
        self.write(f"{SOURCES}/main/ReadAloudFocus.kt", "class Changed\n")
        self.assert_rejected("is stale", "--check")
        self.assertEqual(self.output.read_bytes(), patch)

    def test_refuses_untrusted_inputs_before_writing(self):
        self.assert_rejected("must resolve to an ancestor", "--upstream", "missing")
        self.write("release.tgz", "wrong archive")
        self.assert_rejected("does not match pnpm-lock.yaml")
        self.assertFalse(self.output.exists())

    def test_refuses_to_overwrite_an_existing_class_or_drop_a_fragment(self):
        collision = f"{SOURCES}/main/AudioModule.kt"
        self.write(collision, "class Replacement\n")
        self.assert_rejected("AudioModule.kt")
        (self.root / collision).unlink()
        hooks = self.root / SOURCES / "hooks.patch"
        hooks.write_text(hooks.read_text().replace("include fragments/AudioModule.kt", "removed"))
        self.assert_rejected("expected exactly one hook")
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
