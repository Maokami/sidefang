#!/usr/bin/env bash
# Ask a private checker about one term in a read-only snapshot. This issues no theorem.
set -euo pipefail
(( $# >= 8 )) || exit 2
build=$1 release=$2 snapshot=$3 file=$4 from=$5 to=$6 crate=$7 prefix=$8
shift 8
for dir in "$build" "$release" "$snapshot"; do
  [[ $dir == /* && $dir != *,* && -d $dir ]] || exit 2
done
here=$(cd "$(dirname "$0")" && pwd)
manifest=("$here/../research/application/manifest.py" "$build" "$release")
python3 -B "${manifest[@]}"
compiler=upstream/rattle/build/stage2/rattle
tmp=$(mktemp -d)
cidfile=$tmp/id
if [[ ${SIDEFANG_CHECKER_CID:-} == 1 ]]; then cidfile=$snapshot/.sidefang-cid; fi
pid=
# shellcheck disable=SC2329 # Invoked by the EXIT trap.
cleanup() {
  if [[ -n $pid ]]; then
    if [[ $cidfile == "$tmp/id" ]]; then
      kill -TERM "$pid" 2>/dev/null || true
    else
      # The parent owns container cleanup and waits for this client to exit.
      kill -KILL "$pid" 2>/dev/null || true
    fi
    if [[ -s $tmp/id ]]; then
      id=$(cat "$tmp/id")
      [[ ! $id =~ ^[0-9a-f]{64}$ ]] || docker container kill "$id" >/dev/null 2>&1 || true
    fi
    wait "$pid" || true
  fi
  rm -f -- "$tmp/id" "$tmp/report"
  rmdir "$tmp"
}
trap 'cleanup' EXIT
trap 'exit 143' TERM INT HUP
docker run --cidfile "$cidfile" --init --rm --pull=never --platform linux/amd64 \
  --network none --memory 3g --cpus 2 --read-only --tmpfs /tmp:rw,size=512m --cap-drop ALL \
  --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
  --mount "type=bind,source=$build/$compiler,target=/work/$compiler,readonly" \
  --mount "type=bind,source=$build/profile,target=/work/profile,readonly" \
  --mount "type=bind,source=$release,target=/release,readonly" \
  --mount "type=bind,source=$snapshot,target=/input,readonly" \
  --mount "type=bind,source=$here/proof-trial.sh,target=/trial.sh,readonly" \
  debian:bookworm-slim bash -c 'exec bash /trial.sh /work/profile /input "$@" 3>&1' trial \
  "$crate" "$prefix" application "$file" "$from" "$to" "$@" > "$tmp/report" &
pid=$!
status=0
wait "$pid" || status=$?
pid=
(( status == 0 )) || exit "$status"
# A build replaced during the check cannot answer for either version.
python3 -B "${manifest[@]}"
cat "$tmp/report"
