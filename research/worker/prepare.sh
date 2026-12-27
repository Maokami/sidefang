#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=${CHECKER_BUILD:?}/upstream
[[ $root == /* && ! -e $root/.git && -d $root/rattle/build/stage2 ]]
cd "$root"
# An export inside another checkout must not inherit its repository prefix.
export GIT_CEILING_DIRECTORIES
GIT_CEILING_DIRECTORIES=$(dirname "$PWD")
git apply --check --whitespace=error "$here/trial.patch"
git apply --whitespace=error "$here/trial.patch"
grep -q 'pub fn sidefang_trials(' antt/crates/antt-elab/src/session/held.rs
cp "$here/serve.rs" rattle/compiler/antt-facade/src/check/sidefang.rs
