#!/usr/bin/env bash
# Link the observer from an export whose Rattle objects are already built.
set -euo pipefail
cd "$(dirname "$0")"
pin=3237c1496bb7566637d2bacf51c67d8c984d4e56
[[ $(cat "${PROOFLINE_TOOLCHAIN:?}/UPSTREAM_COMMIT") == "$pin" ]]
[[ ${CHECKER_BUILD:?} == /* && -d $CHECKER_BUILD/upstream/rattle/build/stage2 && -s $CHECKER_BUILD/assembly.nf ]]
[[ ! -e $CHECKER_BUILD/profile/application.manifest ]]
mkdir -p "$CHECKER_BUILD/tmp"
export TMPDIR=$CHECKER_BUILD/tmp
bash prepare.sh "$CHECKER_BUILD/upstream"
bash ../checker/image.sh
bash ../checker/linux.sh /probe/link.sh
bash ../checker/linux.sh /probe/stdlib.sh
python3 -B manifest.py "$CHECKER_BUILD" "$PROOFLINE_TOOLCHAIN" --create
