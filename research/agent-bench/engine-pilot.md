# One engine change with two independent builders

[Protocol fixed before the attempts](https://github.com/Maokami/sidefang/issues/127) · [Decision rule](https://github.com/Maokami/sidefang/issues/126) · [Earlier single-response study](study.md)

## What happened

Both builders made the same change. When two compatible names are already known the choice is ambiguous. With fewer than two, uncertainty blocks selection. Only a complete scan with one match can supply a name. In the seeded function the count alone could select a name. A separate check of that seed failed the engine theorem for `argument_choice` and issued no receipt.

| Observed on 2026-12-30, seconds | Compiler available | Compiler + Sidefang available |
| --- | ---: | ---: |
| Builder from first command through handoff | 64 | 84 |
| Checker calls in order | proved build 47 | saved check 36, proved build 28 |
| Independent saved verification | 16 | 17 |
| Independent replay | 16 | 18 |
| Elapsed from first command through replay, including coordination | 111 | 132 |
| Failed builder checks / human interventions | 0 / 0 | 0 / 0 |

This pair gives no evidence of a speedup. The second builder chose an extra check. The attempts overlapped on one Apple Silicon Mac with Docker running Linux amd64. The first independent check overlapped the end of the other build. The two graders also overlapped. Tool setup, preparing the frozen task, time before the first command and the final combined native/Wasm build are outside the timed interval. Times use one-second wall-clock timestamps. Per-worker token counts were unavailable.

The two Codex workers used the same default worker configuration, separate fresh contexts, identical instructions except for locations and available commands, at most four checks and eight minutes each. Both could inspect code, edit the body and choose when to check. The compiler action ran the pinned `rattle-run --threads 2 --proved --name proofline --build-only`. The additional action used `sidefang verify --crate engine --receipt` from the trusted baseline. No model received the other submission. Worktrees and instructions provided separation, with no adversarial sandbox or blinding. The command wrappers recorded calls and the evaluator checked budgets after return.

## Recreate the task

Use a trusted clone containing both commits, the [pinned setup](../../docs/first-check.md), Python 3, Git and shasum. The evaluator can see the solution. Give builders only the seed in separate workspaces. The public example is for replication. Use new tasks to measure generalization.

```sh
set -eu
base=0f0384a431a669cb10456d3d2770fa7f40105a9d
rule=d427b3440c9931c0adcb01a84ff36d7f73f928b1
out=$(mktemp -d)
printf 'Pilot directory %s\n' "$out"
git worktree add --detach "$out/seed" "$base"
git -C "$out/seed" restore --source="$rule" -- \
  engine/specs/Lib.antt engine/src/main.rt tools/parity.ts
python3 - "$out/seed/engine/src/main.rt" <<'PY'
import hashlib, pathlib, sys
p = pathlib.Path(sys.argv[1])
src = p.read_bytes()
start = src.index(b'\n{\n', src.index(b'pub fn argument_choice(')) + 3
end = src.index(b'\n}\n', start)
seed = src[:start] + b'    if count == 1 { 1 } else { 0 }' + src[end:]
assert hashlib.sha256(seed).hexdigest() == '7e4cfb466d966804b22ef5eedc2086f8a92fd3b3d73498bb701e0826dfecaaa8'
p.write_bytes(seed)
PY
git -C "$out/seed" diff --no-ext-diff --binary --abbrev=7 > "$out/seed.patch"
echo "72b88ba6d2cf9ce0086aa5baaf286916fb4069bb0fa66749abf39a713cf7dc8b  $out/seed.patch" | shasum -a 256 -c -
```

The only editable bytes are inside the body of `argument_choice`. Reject changes to the signature, contracts, specifications, build, test cases or any other inputs. Inspect the body for proof escapes and extra definitions. The two accepted `engine/src/main.rt` files both had SHA-256 `c0800624a1d1bbf3681430dc1556fe9d74a0a0f795ca69f65bd45f0e589230c5`. Compare with `git show "$rule:engine/src/main.rt"` after handoff. To remove the disposable seed after inspecting it, reverse only the prepared patch with `git -C "$out/seed" apply -R "$out/seed.patch"`, then run `git worktree remove "$out/seed"`.

## Acceptance

The evaluator checked the tracked diff, index, untracked files and the unchanged prefix and suffix around the body. For each arm it reapplied the seed to a fresh export of the baseline, admitted the inspected source with the protected bytes intact and ran a new verify and replay using the trusted baseline checkout. The two accepted versions produced the same saved source digest. Each result covers the selected crate under dependency contracts. Neither builder's local success authorized a change.

The integrated engine also passed 4,483 native and Wasm comparisons, including the fixed argument-choice oracle and malformed inputs. The theorem describes decisions given a count and uncertainty flag. Scope discovery, type parsing and display have separate host tests. See [the lemma experiments](../../docs/research/lemma-search.md). For a larger study, randomize order and record tool startup, cache state, timeouts, failed attempts, human corrections and terminal time to an independently checked change.
