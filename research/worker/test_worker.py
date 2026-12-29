"""Exercise the worker gate and the comparison harness without a private compiler."""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import check
import manifest


class Trials(unittest.TestCase):
    def test_only_authored_remaining_trials_reach_the_worker(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            proof = root / "app/proofs"
            proof.mkdir(parents=True)
            for name in ("Nodes", "Invariants", "Impls"):
                (proof / (name + ".antt")).write_text("?answer")
            (proof / "Outside.antt").symlink_to(proof / "Nodes.antt")
            def declined(file, mode):
                cmd = [check.TOOLS / "run-trial-worker.sh", root, root, root, file, "app", "sum", mode]
                result = subprocess.run(cmd, capture_output=True)
                self.assertEqual((result.returncode, result.stdout, result.stderr), (2, b"", b""))
            for mode in ["generated", "verify", "trace", "apply"]:
                declined("proofs/Nodes.antt", mode)
            for name in ["Invariants", "Impls", "Unknown", "Outside", "../proofs/Nodes"]:
                declined("proofs/" + name + ".antt", "remaining")
            (root / "artifacts").mkdir()
            declined("proofs/Nodes.antt", "remaining")

    def test_reply_binds_request_source_and_byte_range(self):
        text = "answer = λ x. ?goal".encode()
        source = sha256(len(text).to_bytes(8, "little") + text).hexdigest()
        start = text.index(b"?")
        message = b"this hole needs `T`\nx : T"
        line = f"hole\t3\t{source}\t{start}\t{len(text)}\t{len(message)}\t10\t12\n"
        data = line.encode() + message
        read = lambda wire: check.decode(wire, 3, text, "proofs/Lib.antt")
        log, rest, rss, peak = read(data + b"next")
        self.assertEqual((rest, rss, peak), (b"next", 10, 12))
        self.assertIn(b"/input/app/proofs/Lib.antt:1:15", log)
        for bad in (data[:-1], data.replace(b"hole\t3", b"hole\t4"),
                    data.replace(b"\t10\t12\n", b"\t13\t12\n"),
                    data.replace(b"\t10\t12\n", b"\t+1\t12\n"),
                    data.replace(b"this hole needs", b"some other text"),
                    data.replace(source.encode(), b"a" * 64),
                    data.replace(f"\t{start}\t".encode(), b"\t0\t")):
            with self.assertRaises(ValueError):
                read(bad)

    def make_profile(self, build):
        profile = build / "profile"
        release = build / "release"
        binary = build / manifest.COMPILER
        for path in (binary, release / "bin/rattle", release / "toolchain/steps/theorem.args",
                     release / "toolchain/root/bazel-out/k8-fastbuild/bin/bazel/logic.hashes",
                     profile / "toolchain/root/checked", profile / "bin/rattle"):
            path.parent.mkdir(parents=True, exist_ok=True)
            if path != profile / "bin/rattle":
                path.write_bytes(b"pinned")
        (profile / "bin/rattle").symlink_to("/work/" + str(manifest.COMPILER))
        (release / "UPSTREAM_COMMIT").write_text(manifest.PIN)
        (profile / "compiler.sha256").write_text(
            f"{manifest.digest(binary)}  /work/{manifest.COMPILER}\n")
        cmd = [sys.executable, "-B", manifest.__file__, build, release]
        subprocess.run([*cmd, "--create"], check=True)
        subprocess.run(cmd, check=True)
        return release, cmd

    def test_one_hole_profiles_keep_their_original_observer(self):
        with tempfile.TemporaryDirectory() as folder:
            build = Path(folder)
            _, cmd = self.make_profile(build)
            path = build / "profile/worker.manifest"
            saved = json.loads(path.read_bytes())
            self.assertEqual(saved["protocol"], "sidefang-trial-v2")
            self.assertEqual(saved["server"], manifest.digest(manifest.HERE / "serve.rs"))
            for protocol in ("sidefang-trial-v1", "sidefang-trial-v3"):
                path.write_text(json.dumps(dict(saved, protocol=protocol)))
                self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
            path.write_text(json.dumps(dict(saved, protocol="sidefang-trial-v1", server=manifest.V1_SERVER)))
            subprocess.run(cmd, check=True)

    def test_runner_starts_with_and_without_debug(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            release, _ = self.make_profile(root)
            proof = root / "app/proofs/Nodes.antt"
            proof.parent.mkdir(parents=True)
            proof.write_text("?goal")
            docker = root / "docker"
            docker.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\n')
            docker.chmod(0o700)
            cmd = [check.TOOLS / "run-trial-worker.sh", root, release, root,
                   "proofs/Nodes.antt", "app", "sum", "remaining"]
            for debug in [False, True]:
                env = dict(os.environ, PATH=str(root) + os.pathsep + os.environ["PATH"])
                env.pop("SIDEFANG_TRIAL_DEBUG", None)
                if debug:
                    env["SIDEFANG_TRIAL_DEBUG"] = "1"
                result = subprocess.run(cmd, env=env, text=True, capture_output=True, check=True)
                args = result.stdout.splitlines()
                self.assertIn("SIDEFANG_TRIAL_MODULE=Rattle-app-crate-proofs.Nodes", args)
                self.assertEqual("SIDEFANG_TRIAL_DEBUG=1" in args, debug)
                self.assertEqual(result.stderr, "")

    def test_mismatched_profile_and_release_are_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            build = Path(folder)
            release, cmd = self.make_profile(build)
            profile, binary = build / "profile", build / manifest.COMPILER
            for path in [release / "toolchain/steps/theorem.args", profile / "toolchain/root/checked",
                         release / "bin/rattle", binary]:
                path.write_bytes(b"changed")
                result = subprocess.run(cmd, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(b"ValueError", result.stderr)
                path.write_bytes(b"pinned")


if __name__ == "__main__":
    unittest.main()
