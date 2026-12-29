"""Check the policy and require proof failures for unsafe, well-typed edits."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

CRATE = Path(__file__).resolve().parent
CLI = CRATE.parents[1] / "bin" / "sidefang"


def check(crate, broken=None):
    run = subprocess.run(
        [CLI, "verify", "--crate", crate],
        env={**os.environ, "SIDEFANG_WORKSPACE": str(crate)},
        text=True, stdout=subprocess.PIPE,
    )
    result = json.loads(run.stdout)
    if broken is None:
        if run.returncode != 0 or result["verified"] is not True or result["proofState"] != "crate":
            raise RuntimeError(result)
        print("Checked crate theorem under dependency contracts")
    else:
        diagnostic = f"`{broken}` has goals that its tactic doesn't prove"
        if run.returncode != 1 or result["status"] != "failed" or diagnostic not in result["message"]:
            raise RuntimeError(result)
        print(f"Rejected unsafe change to {broken}")


def main():
    check(CRATE)
    with tempfile.TemporaryDirectory() as tmp:
        copy = Path(tmp) / "candidate_policy"
        shutil.copytree(CRATE, copy)
        path = copy / "src" / "lib.rt"
        source = path.read_text()
        for function, before, after in [
            ("current", "live.revision == issued.revision", "true"),
            ("advance", " || live.owner == 0", ""),
            ("advance", "Phase::Previewed, Event::ExplicitApply", "Phase::Pending, Event::ExplicitApply"),
            ("verified", "Report::CratePassed =>", "Report::Overlay =>"),
        ]:
            if source.count(before) != 1:
                raise ValueError(f"Expected one occurrence of {before}")
            path.write_text(source.replace(before, after))
            check(copy, function)


if __name__ == "__main__":
    main()
