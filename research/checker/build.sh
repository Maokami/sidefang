#!/bin/bash
# A development compiler, not a release or a self-hosting bootstrap.
set -euo pipefail
cd "$(dirname "$0")"
[[ $# == 0 || ( $# == 1 && ( $1 == --worker || $1 == --application ) ) ]] || exit 2
pin=3237c1496bb7566637d2bacf51c67d8c984d4e56
[[ $(cat "${PROOFLINE_TOOLCHAIN:?}/UPSTREAM_COMMIT") == "$pin" ]]
[[ ${CHECKER_BUILD:?} == /* && ! -e "$CHECKER_BUILD/upstream" ]]
mkdir -p "$CHECKER_BUILD"/{upstream,tmp}
export TMPDIR=$CHECKER_BUILD/tmp
git -C "${RATTLE_ROOT:?}" archive "$pin" rattle antt x86-model | tar -xf - -C "$CHECKER_BUILD/upstream"
(
  cd "$CHECKER_BUILD/upstream/rattle"
  "${ANTT_BIN:?}" nf --whole --no-cache compiler/backend/abi/tables/assembly/src/Print.antt text > "$CHECKER_BUILD/assembly.nf"
)
bash linux.sh /probe/objects.sh
case ${1:-} in
  --application) exec bash ../application/build.sh ;;
  --worker) bash ../worker/prepare.sh ;;
  *) python3 instrument.py ;;
esac
bash image.sh
bash linux.sh /probe/link.sh
if [[ ${1:-} == --worker ]]; then
  bash linux.sh /probe/stdlib.sh
  python3 -B ../worker/manifest.py "$CHECKER_BUILD" "$PROOFLINE_TOOLCHAIN" --create
fi
