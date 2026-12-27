"""Bind the application observer to its private profile and the read-only release."""
import argparse
import json
import os
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "report"))
from origins import PIN, require
from sample import COMPILER, digest, tree

SOURCES = ("application.patch", "observer.rs", "facade.rs")


def inventory(build, release):
    profile = build / "profile"
    require((release / "UPSTREAM_COMMIT").read_text().strip() == PIN, "unexpected release")
    require(os.readlink(profile / "bin/rattle") == "/work/" + str(COMPILER), "unexpected compiler path")
    binary = digest(build / COMPILER)
    require((profile / "compiler.sha256").read_text() == f"{binary}  /work/{COMPILER}\n",
            "the compiler and its profile disagree")
    root = release / "toolchain/root"
    bazel = root / "bazel-out/k8-fastbuild/bin"
    standard = {name: tree(root / name) for name in ("antt", "logic", "external")}
    standard |= {str(p.relative_to(root)): digest(p) for p in (bazel / "library").glob("*/*.rti")}
    standard["logic.hashes"] = digest(bazel / "bazel/logic.hashes")
    return {
        "protocol": "sidefang.application.v1", "upstream": PIN, "compiler": binary,
        "release": digest(release / "bin/rattle"), "standard": standard,
        "args": digest(release / "toolchain/steps/theorem.args"),
        "profile": tree(profile / "toolchain"),
        "sources": {name: digest(HERE / name) for name in SOURCES},
        "adapter": digest(HERE.parents[1] / "tools/proof-trial.sh"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path)
    parser.add_argument("release", type=Path)
    parser.add_argument("--create", action="store_true")
    args = parser.parse_args()
    path = args.build / "profile/application.manifest"
    data = inventory(args.build, args.release)
    if args.create:
        with path.open("x") as out:
            json.dump(data, out, sort_keys=True, indent=2)
            out.write("\n")
    else:
        require(path.is_file() and json.loads(path.read_bytes()) == data,
                "the application observer's inputs changed, rebuild its profile")


if __name__ == "__main__":
    main()
