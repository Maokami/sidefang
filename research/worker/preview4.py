"""Isolated ordinary trial controls on the official Linux x86-64 preview.4 kit."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

import check
from manifest import digest, require, tree

COMMIT = "9e57822798fe1ee3dd8db771fc9cd88ac631c053"
KIT = "a908244b58acceca1c1e312c0c7c93977f1dba1d703f4dd2cccdb5d504247ce3"
COMPILER = "92172bca5632c6940f13a93da7af946df35c637191c1d41e501b0d5a80ff3570"
FIXTURES = "72dd82391f7451391eb7585c91eb342926162235d78019ced4c98e4566006cfa"
LIBRARIES = ["core", "os", "access", "global", "alloc", "heap", "std"]
BIN = "bazel-out/k8-fastbuild/bin"


def arguments(recipe):
    # Never execute a recipe or forward arbitrary flags. Read only the logic roots.
    step, = [s["args"] for s in recipe
             if s["mnemonic"] == "RattleLogic" and s["label"] == "//bazel:checked_logic"]
    require(len(step) == 91 and step[:9] == [
        "logic", "--crate-name", "checked_logic", "--output", BIN + "/bazel/checked_logic",
        "--threads", "12", "--logic-hashes", BIN + "/bazel/logic.hashes"], "unexpected logic recipe")
    args = ["--threads", "2", "--logic-hashes", "/package/prove/logic.hashes"]
    for flag, word in zip(step[9::2], step[10::2]):
        require(flag == "--logic" and re.fullmatch(r"\w+=[\w+-]+(?:/[\w+-]+)*", word), "unsafe logic root")
        args += ["--logic", word.replace("=", "=/package/prove/source/")]
    args += ["--checked-logic", "/package/prove/prebuilt/checked_logic"]
    for name in ("core", "access", "alloc", "os", "std"):
        args += ["--interface", f"{BIN}/library/{name}/{name}.rti"]
    for name in LIBRARIES:
        args += ["--contracts", f"{BIN}/library/{name}/{name}.contracts"]
    return args + ["--untracked"]


def validate(package):
    kit = package / "prove"
    version = (f"version 0.1.0-preview.4\ncommit {COMMIT}\n"
               "repository https://github.com/rattle-foundation/rattle\n")
    for path in (kit, kit / "KIT.json", package / "VERSION", package / "rattle"):
        require(not path.is_symlink(), f"linked input {path.name}")
    require((package / "VERSION").read_bytes() == version.encode() and
            digest(package / "rattle") == COMPILER and digest(kit / "KIT.json") == KIT, "unexpected kit")
    data = json.loads((kit / "KIT.json").read_bytes())
    require(data["format"] == 1 and data["commit"] == COMMIT and data["compiler_sha256"] == COMPILER
            and data["library"] == LIBRARIES, "incompatible manifest")
    files = data["files"]
    for path in kit.rglob("*"):
        require(not path.is_symlink(), "linked kit file")
        if path.is_dir() or path == kit / "KIT.json":
            continue
        key = path.relative_to(kit).as_posix()
        require(path.is_file() and key in files and files.pop(key) == [path.stat().st_size, digest(path)],
                f"changed kit file {key}")
    require(not files, "incomplete kit")
    return arguments(json.loads((kit / "recipe.json").read_bytes()))


def layout(root, args):
    (root / "bin").mkdir(parents=True)
    (root / "bin/rattle").symlink_to("/package/rattle")
    (root / "toolchain/steps").mkdir(parents=True)
    (root / "toolchain/steps/theorem.args").write_text("\n".join(args) + "\n")
    folder = root / "toolchain/root" / BIN
    folder.mkdir(parents=True)
    (folder / "library").symlink_to("/package/prove/prebuilt/library")


def replay(package, cases, root, example):
    snapshot = root / example
    snapshot.mkdir()
    selection = check.fixture(cases, snapshot, example)
    file = "proofs/" + check.EXAMPLES[example][2]
    proof = snapshot / "app" / file
    cmd = ["docker", "run", "--rm", "--init", "--platform", "linux/amd64", "--pull=never", "--network", "none",
           "--memory=3g", "--cpus=2", "--read-only", "--tmpfs", "/tmp:rw,size=512m", "--cap-drop", "ALL",
           "--security-opt", "no-new-privileges", "--user", f"{os.getuid()}:{os.getgid()}"]
    for src, target in [(package / "rattle", "/package/rattle"), (package / "prove", "/package/prove"),
                        (root / "layout", "/preview"), (snapshot, "/input"), (check.TOOLS / "proof-trial.sh", "/trial.sh")]:
        require("," not in str(src), "invalid mount")
        cmd += ["--mount", f"type=bind,source={src},target={target},readonly"]
    cmd += ["debian:bookworm-slim", "timeout", "120", "bash", "/trial.sh", "/preview", "/input", *selection]
    for text in list(check.edits(proof.read_text()))[::2]:
        proof.write_text(text)
        result = subprocess.run(cmd, capture_output=True)
        require(result.returncode == 1 and result.stdout == b"" and result.stderr == expected(example, file, text),
                f"unexpected {example} trial: {result.stderr[-500:]!r}")
        print(example, result.stderr.splitlines()[0].decode(), flush=True)


def expected(example, file, text):
    binder, hole = ("π", "?wide") if "?wide" in text else ("known", "?target")
    left, right, context = {
        "vec": ("loop-index.total", "sum.result", "impl-Node-sum-known-5"),
        "separate": ("score.result", "baseline.result", "needs.main-known-1"),
    }[example]
    message = (f"this hole needs `{binder}.{left} + {binder}.{right} < 256`\n"
               f"this_target : ThisTarget\n{binder} : {context} {{𝓁}}")
    start = text.encode().index(hole.encode())
    return check.excerpt(file, text.encode(), start, start + len(hole), message.encode())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--replay", type=Path, help="folder containing the pinned upstream/ fixture archive")
    options = parser.parse_args()
    package = options.package.resolve()
    args = validate(package)
    print("Validated preview.4 ordinary trial inputs", flush=True)
    if options.replay:
        require(tree(options.replay / "upstream") == FIXTURES, "unexpected fixture tree")
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            layout(root / "layout", args)
            for name in ("vec", "separate"):
                replay(package, options.replay, root, name)
