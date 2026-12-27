#!/usr/bin/env bash
# Patch a private export of the pinned sources. Never run this on a checkout.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=${1:?expected an export with antt/ and rattle/}
[[ $root == /* && ! -e $root/.git && -d $root/antt/crates/antt-elab &&
   -d $root/rattle/compiler/antt-facade ]] || exit 2
cd "$root"
# An export inside another checkout must not inherit its repository prefix.
export GIT_CEILING_DIRECTORIES
GIT_CEILING_DIRECTORIES=$(dirname "$PWD")
git apply --check --whitespace=error "$here/application.patch"
git apply --whitespace=error "$here/application.patch"
grep -q 'fn note_the_names' antt/crates/antt-elab/src/session/admit.rs
cp "$here/observer.rs" antt/crates/antt-elab/src/sidefang.rs
cp "$here/facade.rs" rattle/compiler/antt-facade/src/check/application.rs
