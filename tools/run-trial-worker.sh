#!/usr/bin/env bash
# Serve a single private proof snapshot. Only the caller owns its lifetime.
set -euo pipefail
(( $# >= 7 )) || exit 2
build=$1 release=$2 snapshot=$3 file=$4
shift 4
[[ $3 == remaining && $file =~ ^proofs/([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.antt$ &&
   ! $file =~ ^proofs/(Impls|Invariants)(/|\.antt$) &&
   $1 =~ ^[A-Za-z_][A-Za-z0-9_]*$ && ! -e $snapshot/artifacts &&
   -f $snapshot/app/$file && ! -L $snapshot/app/$file ]] || exit 2
for dir in "$build" "$release" "$snapshot"; do
  [[ $dir == /* && $dir != *,* && -d $dir ]] || exit 2
done
here=$(cd "$(dirname "$0")" && pwd)
python3 -B "$here/../research/worker/manifest.py" "$build" "$release"
suffix=${file#proofs/}
suffix=.${suffix%.antt}
module=Rattle-$1-crate-proofs${suffix//\//.}
compiler=upstream/rattle/build/stage2/rattle
tmp=$(mktemp -d)
pid=
# shellcheck disable=SC2329 # Invoked by the EXIT trap.
cleanup() {
  if [[ -n $pid ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    if [[ -s $tmp/id ]]; then
      id=$(cat "$tmp/id")
      [[ ! $id =~ ^[0-9a-f]{64}$ ]] || docker container kill "$id" >/dev/null 2>&1 || true
    fi
    wait "$pid" || true
  fi
  [[ ! -e $tmp/id ]] || unlink "$tmp/id"
  rmdir "$tmp"
}
trap 'cleanup' EXIT
trap 'exit 143' TERM INT HUP
exec 9<&0
trial_env=(--env "SIDEFANG_TRIAL_MODULE=${module%.Lib}")
if [[ ${SIDEFANG_TRIAL_DEBUG:-} == 1 ]]; then
  trial_env+=(--env SIDEFANG_TRIAL_DEBUG=1)
fi
docker run --cidfile "$tmp/id" --init --rm --interactive --pull=never --platform linux/amd64 \
  --network none --memory 3g --cpus 2 --read-only --tmpfs /tmp:rw,size=512m --cap-drop ALL \
  --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
  --mount "type=bind,source=$build/$compiler,target=/work/$compiler,readonly" \
  --mount "type=bind,source=$build/profile,target=/work/profile,readonly" \
  --mount "type=bind,source=$release,target=/release,readonly" \
  --mount "type=bind,source=$snapshot,target=/input,readonly" \
  --mount "type=bind,source=$here/proof-trial.sh,target=/trial.sh,readonly" \
  "${trial_env[@]}" \
  debian:bookworm-slim bash -c 'exec bash /trial.sh /work/profile /input "$@" 3>&1' trial "$@" <&9 &
pid=$!
status=0
wait "$pid" || status=$?
pid=
exit "$status"
