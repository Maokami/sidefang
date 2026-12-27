#!/usr/bin/env bash
# Check the patch in an isolated export, then compare the standalone corpus.
set -euo pipefail
cd "$(dirname "$0")/../.."
pin=3237c1496bb7566637d2bacf51c67d8c984d4e56
export_dir=$(mktemp -d "${TMPDIR:-/tmp}/sidefang-application.XXXXXXXX")
trap 'rm -rf "$export_dir"' EXIT
if [[ ${1:-} == --rattle && $# == 1 ]]; then
  # The Rattle build contains the same pristine vec/app used by the worker checks.
  python3 -B - "${CHECKER_BUILD:?}" "$export_dir" <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, "research/checker")
from probe import fixture
fixture(Path(sys.argv[1]), Path(sys.argv[2]), "vec")
PY
  node dist/test/applications.js --rattle "$CHECKER_BUILD" "$export_dir" app impl-Node-sum vec
  exit
fi
[[ $# == 0 ]] || exit 2
git -C "${RATTLE_ROOT:?}" archive "$pin" antt rattle/compiler/antt-facade |
  tar -x -C "$export_dir"
bash research/application/prepare.sh "$export_dir"
for unit in research/application/*.rs "$export_dir/rattle/compiler/antt-facade/src/check.rs"; do
  rustfmt --edition 2024 --config skip_children=true --emit stdout "$unit" >/dev/null
done
# The CLI crate exposes the checker libraries to its examples and tests.
mkdir -p "$export_dir/antt/crates/antt/examples"
cp research/application/native.rs "$export_dir/antt/crates/antt/examples/observe.rs"
CARGO_PROFILE_DEV_OPT_LEVEL=0 CARGO_INCREMENTAL=0 cargo build --locked --manifest-path "$export_dir/antt/Cargo.toml" \
  --target-dir "$export_dir/target" -p antt --example observe
ANTT_ROOT="$export_dir/antt" node dist/test/applications.js --standalone "$export_dir/target/debug/examples/observe"
