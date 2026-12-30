#!/usr/bin/env bash
# Rehearse the documented first check in a disposable export of the current commit.
set -euo pipefail
cd "$(dirname "$0")/.."
commit=$(git rev-parse HEAD)
work=$(mktemp -d "${TMPDIR:-/tmp}/sidefang-first.XXXXXXXX")
work=$(cd "$work" && pwd -P)
cleanup() {
  if (( $? != 0 )); then
    printf 'First check failed after %ss\n' "$SECONDS" >&2
    if [[ -s $report ]]; then cat "$report" >&2; fi
  fi
  rm -rf -- "$work"
}
report=
trap cleanup EXIT
mkdir "$work/source"
git archive "$commit" | tar -xf - -C "$work/source"
cd "$work/source"
unset "${!SIDEFANG_@}" "${!PROOFLINE_@}" NODE_PATH
export SIDEFANG_WORKSPACE="$PWD" npm_config_cache="$work/npm-cache"
printf 'commit=%s host=%s node=%s npm=%s\n' "$commit" "$(uname -sm)" "$(node -v)" "$(npm -v)"
image=debian:bookworm-slim
format='{{.Os}}/{{.Architecture}} {{.Id}}'
before=$(docker image inspect --platform linux/amd64 --format "$format" "$image" 2>/dev/null ||
  docker image inspect --format "$format" "$image" 2>/dev/null || true)
echo "before=${before:-absent}"

SECONDS=0
last=0
mark() {
  local now=$SECONDS
  printf '%s stage=%ss total=%ss\n' "$1" "$((now-last))" "$now"
  last=$now
}

npm ci --include=dev --ignore-scripts --no-audit --no-fund
npm run build
bin/sidefang dashboard --crate engine > "$work/dashboard.json"
mark build

run_cli() {
  report="$work/$1.json"
  shift
  bin/sidefang "$@" --crate engine > "$report"
}

rc=0
run_cli missing doctor || rc=$?
test "$rc" = 2
node - "$work/missing.json" <<'NODE'
const assert = require('node:assert/strict');
const report = require(process.argv[2]);
assert.equal(report.status, 'incomplete');
assert.deepEqual(report.blockers.map(b => b.code), ['toolchain']);
NODE
mark missing
report=

if [[ $before != "linux/amd64 "* ]]; then
  docker pull --platform linux/amd64 "$image"
fi
mark image
bash tools/install-goals.sh "$work/release"
export SIDEFANG_TOOLCHAIN="$work/release"
mark install
run_cli ready doctor
mark configured
run_cli check verify --receipt
mark verified
run_cli replay replay "$work/check.json"
mark replayed

node - "$work" <<'NODE'
const assert = require('node:assert/strict');
const read = name => require(process.argv[2] + '/' + name + '.json');
const ready = read('ready'), check = read('check'), replay = read('replay');
assert.equal(ready.status, 'configured');
assert.deepEqual(ready.blockers, []);
assert.equal(ready.verified, undefined);
for (const report of [check, replay]) {
  assert.equal(report.status, 'verified');
  assert.equal(report.verified, true);
  assert.equal(report.proofState, 'crate');
  assert.equal(report.dependencies, 'contracts');
}
assert.equal(replay.replayed, true);
assert.deepEqual(replay.receipt, check.receipt);
assert.equal(check.receipt.crate, 'proofline');
assert.equal(ready.target.crate, check.receipt.crate);
assert.equal(ready.target.sources, check.receipt.sources);
assert.equal(ready.toolchain.observed, check.receipt.toolchain);
for (const key of ['engine', 'checker', 'sidefang']) assert.equal(ready.adapter[key], check.receipt[key]);
console.log('Matched preflight, first proof and replay', check.receipt);
NODE
