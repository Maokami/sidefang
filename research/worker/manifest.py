"""Bind an opt-in trial worker to its private profile and read-only release."""
import argparse
import json
import os
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "report"))
from origins import PIN, require
from sample import COMPILER, digest, tree


# Keep the original one-hole profile valid with its exact source digest.
V1_SERVER = "4c96f19df97d2077f15a74feb73bd09da337aec869151fac447dcc72fa9cf97c"


def inventory(build, release, protocol="sidefang-trial-v2"):
    require(protocol in ("sidefang-trial-v1", "sidefang-trial-v2"), "unknown trial protocol")
    profile = build / "profile"
    require((release / "UPSTREAM_COMMIT").read_text().strip() == PIN, "unexpected release")
    require(os.readlink(profile / "bin/rattle") == "/work/" + str(COMPILER), "unexpected worker path")
    binary = digest(build / COMPILER)
    expected = f"{binary}  /work/{COMPILER}\n"
    require((profile / "compiler.sha256").read_text() == expected, "worker and profile disagree")
    root = release / "toolchain/root"
    standard = {name: tree(root / name) for name in ("antt", "logic", "external")}
    bazel = root / "bazel-out/k8-fastbuild/bin"
    for file in (bazel / "library").glob("*/*.rti"):
        standard[file.relative_to(root).as_posix()] = digest(file)
    standard["logic.hashes"] = digest(bazel / "bazel/logic.hashes")
    return {
        "protocol": protocol, "upstream": PIN, "worker": binary,
        "release": digest(release / "bin/rattle"), "standard": standard,
        "args": digest(release / "toolchain/steps/theorem.args"),
        "profile": tree(profile / "toolchain"),
        "patch": digest(HERE / "trial.patch"),
        "server": V1_SERVER if protocol == "sidefang-trial-v1" else digest(HERE / "serve.rs"),
        "adapter": digest(HERE.parents[1] / "tools/proof-trial.sh"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path)
    parser.add_argument("release", type=Path)
    parser.add_argument("--create", action="store_true")
    args = parser.parse_args()
    path = args.build / "profile/worker.manifest"
    if args.create:
        data = inventory(args.build, args.release)
        with path.open("x") as out:
            json.dump(data, out, sort_keys=True, indent=2)
            out.write("\n")
    else:
        saved = json.loads(path.read_bytes())
        require(saved == inventory(args.build, args.release, saved.get("protocol")),
                "the trial worker inputs changed, rebuild the profile")


if __name__ == "__main__":
    main()
