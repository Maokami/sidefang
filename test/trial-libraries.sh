#!/usr/bin/env bash
set -euo pipefail
toolchain=${1:?Expected the pinned Linux toolchain}
reject_shadow() {
  local reserved=$1 output code=0
  shift
  output=$(bash tools/proof-trial.sh "$toolchain" "$PWD" "$@" 2>&1) || code=$?
  if [[ $code != 2 || $output != "proof-trial: reserved library name $reserved" ]]; then
    echo "Expected a name collision for $reserved, got $code $output" >&2
    exit 1
  fi
}
reject_shadow core core f generated
reject_shadow std app crate verify std

# A worker may overlap one dependency's two producers, but neither may read an
# edit frame. Downstream crates need both outputs, even after a producer fails.
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export CHECK_DIR="$work"
mkdir -p "$work"/{bin,toolchain/{root,steps},input/{graph,app/src,deps/{a,b}/src}}
touch "$work"/toolchain/steps/theorem.args "$work"/input/{app/src/main.rt,deps/{a,b}/src/lib.rt,graph/a}
printf 'a\n' > "$work/input/graph/b"
printf 'b\n' > "$work/input/graph/c"
cat > "$work/bin/rattle" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
step=$1
shift
while (( $# )); do
  case $1 in
    --crate-name) crate=$2; shift ;;
    --output) output=$2; shift ;;
  esac
  shift
done
if [[ $crate != a ]]; then
  dep=a
  if [[ $crate == c ]]; then dep=b; fi
  [[ -f $CHECK_DIR/$dep.interface.done && -f $CHECK_DIR/$dep.contracts.done ]]
fi
if [[ $step == theorem ]]; then
  [[ $crate == c ]]
  if [[ -n ${SIDEFANG_TRIAL_MODULE:-} ]]; then
    read -r frame
    [[ $frame == 'edit 1' ]]
  fi
  printf ok > "$CHECK_DIR/finished"
  exit 0
fi
if [[ -n ${SIDEFANG_TRIAL_MODULE:-} ]]; then
  if read -r line; then exit 5; fi
  touch "$CHECK_DIR/$crate.$step"
  for _ in {1..200}; do
    if [[ -f $CHECK_DIR/$crate.interface && -f $CHECK_DIR/$crate.contracts ]]; then break; fi
    sleep .01
  done
  [[ -f $CHECK_DIR/$crate.interface && -f $CHECK_DIR/$crate.contracts ]]
elif [[ $step == contracts ]]; then
  [[ -f $CHECK_DIR/$crate.interface.done ]]
fi
printf data > "$output"
touch "$CHECK_DIR/$crate.$step.done"
if [[ ${FAIL_STEP:-} == "$step" ]]; then exit 7; fi
MOCK
chmod +x "$work/bin/rattle"

for failure in interface contracts none; do
  rm -f "$work"/{a,b}.*
  code=0
  SIDEFANG_TRIAL_MODULE=Lib FAIL_STEP=$failure bash tools/proof-trial.sh "$work" "$work/input" \
    c main remaining a b 3>&1 <<< 'edit 1' || code=$?
  if [[ $failure == none ]]; then
    [[ $code == 0 && -f $work/finished ]]
  else
    [[ $code == 7 && -f $work/a.interface.done && -f $work/a.contracts.done &&
       ! -f $work/b.interface && ! -f $work/finished ]]
  fi
done
rm -f "$work"/{a,b}.* "$work/finished"
bash tools/proof-trial.sh "$work" "$work/input" c main remaining a b
[[ -f $work/finished ]]
