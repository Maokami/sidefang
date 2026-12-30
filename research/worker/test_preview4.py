"""No container, network or real kit needed for the preview.4 controls."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import preview4 as trial


def recipe():
    args = ["logic", "--crate-name", "checked_logic", "--output", trial.BIN + "/bazel/checked_logic",
            "--threads", "12", "--logic-hashes", trial.BIN + "/bazel/logic.hashes"]
    for n in range(41):
        args.extend(["--logic", f"lib{n}=example/src"])
    return [{"mnemonic": "RattleLogic", "label": "//bazel:checked_logic", "args": args}]


class Preview4(unittest.TestCase):
    def test_unknown_recipe_arguments_are_never_forwarded(self):
        for index, bad in [(4, "/other"), (9, "--output"), (10, "lib=../outside"), (10, "lib=/tmp"),
                           (10, "lib=foo\n--only")]:
            steps = recipe()
            steps[0]["args"][index] = bad
            with self.assertRaises(ValueError):
                trial.arguments(steps)
        with self.assertRaises(ValueError):
            trial.arguments(recipe() * 2)

    def test_release_and_all_inputs_are_pinned(self):
        with tempfile.TemporaryDirectory() as temp:
            package = Path(temp)
            kit = package / "prove"
            kit.mkdir()
            version = package / "VERSION"
            version.write_text(f"version 0.1.0-preview.4\ncommit {trial.COMMIT}\n"
                               "repository https://github.com/rattle-foundation/rattle\n")
            compiler = package / "rattle"
            compiler.write_bytes(b"compiler")
            source = kit / "recipe.json"
            source.write_text(json.dumps(recipe()))
            manifest = kit / "KIT.json"
            manifest.write_text(json.dumps({
                "format": 1, "commit": trial.COMMIT, "compiler_sha256": trial.digest(compiler),
                "library": trial.LIBRARIES, "files": {"recipe.json": [source.stat().st_size, trial.digest(source)]},
            }))
            with patch.multiple(trial, COMPILER=trial.digest(compiler), KIT=trial.digest(manifest)):
                args = trial.validate(package)
                self.assertIn("lib0=/package/prove/source/example/src", args)
                self.assertEqual(args.count("--contracts"), len(trial.LIBRARIES))
                for path in (version, compiler, source, manifest):
                    before = path.read_bytes()
                    path.write_bytes(before + b" ")
                    with self.assertRaises(ValueError):
                        trial.validate(package)
                    path.write_bytes(before)
                (kit / "link").symlink_to(source)
                with self.assertRaises(ValueError):
                    trial.validate(package)
                (kit / "link").unlink()
                source.unlink()
                with self.assertRaises(ValueError):
                    trial.validate(package)


if __name__ == "__main__":
    unittest.main()
