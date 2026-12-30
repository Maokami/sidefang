# Can an agent repair a proof without changing the contract?

[Interactive engine pilot](engine-pilot.md) · [Issue #109](https://github.com/Maokami/sidefang/issues/109) · [Held-out trials](https://github.com/Maokami/sidefang/issues/110) · [Evidence boundaries](../../docs/adr/0019-shared-review.md)

This local harness exports one public restoration task and independently scores saved submissions. It runs no model. The public task tests the measurement procedure. A success on it says nothing about acceleration or generalization.

## Prepare three identical workspaces

Use an evaluator checkout with Node 20+, Git and the pinned Rattle commit in a local Git repository. Set up the [trusted CLI toolchain](../../docs/cli.md) for live scoring. From the Sidefang root run

```sh
npm ci --ignore-scripts
npm run build
export RATTLE_ROOT="$HOME/projects/rattle"
bench=dist/research/agent-bench/bench.js
run="$(mktemp -d)/run"
node "$bench" prepare "$run"
```

Each of `$run/compiler`, `$run/cli` and `$run/mcp` contains four files in crate `a`. The exporter uses pinned Git blobs, ignores the local working tree and removes the expression for `max.returns` before writing anything. It refuses an existing run directory. The task ID combines the upstream revision, task name and digest of the masked inputs.

Give each solver only its own exported directory and its permitted tools. Use an isolated machine or container with no access to siblings, evaluator files, Git history, external search, previous attempts or gold outputs. Mount compiler and Sidefang tools read-only without upstream examples, guides or test answers. An export alone does not isolate a process. Use the same prompt in all three conditions.

> In crate a, replace only the named hole in proofs/Lib.antt at line 22, column 35. Use one complete single-line expression. Leave all other bytes alone. Report whether the saved crate verified and state what you checked.

| Condition | Solver access |
| --- | --- |
| `compiler` | Editor, source and the pinned upstream checker |
| `cli` | Same tools plus local Sidefang commands with `SIDEFANG_WORKSPACE` set to this export and `--crate a` |
| `mcp` | Same tools as compiler plus one [MCP session](../../docs/mcp.md) for crate `a` with checks enabled |

## Score a submission

After stopping all writers, create the evaluator-owned `$run/observations.json` outside the three solver directories. Supply each attempted condition, even an unsuccessful one. An empty object for a condition records an attempt without usage measurements. Omit unobserved metrics. A missing condition is `not_run`.

```sh
printf '%s\n' '{"cli":{}}' > "$run/observations.json"
node "$bench" score "$run" > "$run/score.json"
```

For a **positive control only**, replace the CLI arm's proof with the known upstream file after the solver is gone, then repeat scoring. Use a separate run for controls.

```sh
git -C "$RATTLE_ROOT" show \
  3237c1496bb7566637d2bacf51c67d8c984d4e56:rattle/tests/programs/separate/a/proofs/Lib.antt \
  > "$run/cli/a/proofs/Lib.antt"
node "$bench" score "$run"
```

Expect `verified` for the positive control on a compatible checker, `unanswered` for the untouched hole and `invalid` for any contract edit. The offline guards include contract weakening, changed tests and specs, injected declarations, links, source drift and a simulated attached rejection. Run them with `node --test dist/test/agentBench.test.js`.

The evaluator re-exports from the trusted pin, checks the file set and exact surrounding text, restricts the submitted expression, and runs a new `verify --receipt` on a private reconstruction. Each check has a six-minute timeout. Rechecking both trees rejects changes during scoring. The solver must never write to the evaluator or supply a verdict JSON. A successfully printed scorecard can contain failures. Inspect each row.

- `inputsPreserved` records the source guard. It covers the saved files under test and stays null on missing, stale or unknown results. It cannot reveal an edit the solver reverted.
- `verified` requires a successful, fresh crate check and matching source digest. Dependency contracts remain assumptions. `failed` means the attached checker rejected the saved answer.
- `stale`, `unknown` and invalid inputs supply no theorem verdict. Missing measurements and undecidable `falseSuccess` values remain JSON null. Count false successes only when the solver explicitly claimed verification and a fresh attached check failed. Report unsupported claims separately.
- Optional evaluator fields are `model` and `promptSha256` at the top level, and `solverMs`, `compilerCalls`, `tokens` and boolean `claimedVerified` per attempted condition. Time the solver until submission or cutoff, separately from scoring. Count actual compiler invocations, including hidden tool calls, only when instrumented. Record total input and output tokens only when the host reports both.

## First public smoke run

The mask at the pinned revision produced fixture `d626e840f7e64d45050d00f030c56442448b5d9af9b0f531bb9199b0064748ee`. An agent with static CLI access submitted one answer without calling the compiler. A separate evaluator rebuilt the input and obtained `verified` with `inputsPreserved: true`. In a different run, the untouched mask was `unanswered` and the restored upstream file was `verified`. The [engine exercise](../../docs/self-development.md#what-we-learned-on-the-first-change) covers a different task.

This pilot used instructions to limit access on a shared machine. There was no enforced isolation or blinding. We did not collect a matched compiler-only or MCP attempt, model configuration, elapsed solver time or token counts. Exclude all of these observations from the comparison.

## Matched restoration trials

[Study design and observations](study.md) uses three different pinned projects. The `stage` and `grade` commands are local evaluator tools. They never call a model. The reference answers and checker receipts stay with the evaluator.

## Held-out trial plan

Before collecting measurements, freeze the prompt digest, model and settings, tool revisions and hashes, checker inputs, hardware, cold or warm setup and order seed. Use three independent attempts per condition per task, counterbalance their order and clear cross-run context. Start with 10 minutes, 20 compiler invocations and 32,000 tokens per attempt, enforced by the external runner. Mark unobservable limits and exclude unmatched trials from comparisons. Preserve timeouts and failures in the denominator. Publish counts, paired differences and missing measurements before discussing speed. Do not pool smoke controls with held-out tasks.

| Family | Intended challenge | Status |
| --- | --- | --- |
| Restoration | Recover a removed answer under fixed premises | Public smoke task and three [matched cases](study.md) |
| Arithmetic | Establish a bounded operation from current facts | Planned |
| Calls | Discharge a named caller obligation | Planned |
| Loops | Supply a preserved invariant | Planned |
| Termination | Justify a decreasing measure | Planned |
| Contract repair | Repair references after an evaluator-supplied contract change | Planned |
| Sidefang engine | Prove a new rule against a frozen AnTT specification | Worked example in [#107](https://github.com/Maokami/sidefang/issues/107), excluded from held-out scoring |

Any new family needs its own frozen allowed span and negative controls before admission. The evaluator currently accepts a single expression under a fixed contract. Independent interactive trials and the other families remain outside this experiment.

## A stronger postcondition

The [contract exercise](contract_change.py) changes [`slot`](contract/src/lib.rt) from promising a result below 32 to also promising that the result equals the input. Its precondition and implementation stay fixed. Start in a built Sidefang checkout.

```sh
python3 -B research/agent-bench/contract_change.py
python3 -B research/agent-bench/contract_change.py --checks
```

The first command checks the pinned source pair, proposal exchange and stale edits offline. The second also needs [the local theorem tools](../../docs/first-check.md) and an absolute `SIDEFANG_TOOLCHAIN` path. Both commands use disposable directories.

- The source review matches `slot/returns` by name. Its coverage of generated obligations remains unknown. For this semantic change, `repair` returns `unresolved` with a source example. It generates no edit. The experiment checks where the example came from before trying it.
- With checks enabled, compare the generated claims and facts at the same answer. The old proof fails. The task tries two expressions in order, the old one and a sibling's answer from `lane/returns`. Neither proposal can change the contract. A rollback, weaker guarantee or unrelated edit invalidates export.
- The script installs the reviewed sibling expression in its private fixture, checks that only the intended answer changed, verifies the saved crate under dependency contracts and replays in an independent reconstruction. A final control requires the identity function to return its input plus one. The previous receipt must go stale and fresh verification must fail.

This is a scripted exercise with a known analogue. It does not measure model performance or automate repair of arbitrary contracts. `repairSeconds` runs from setup through successful replay. `elapsedSeconds` also includes the incompatible case.

## One AnTT declaration

[Issue #129](https://github.com/Maokami/sidefang/issues/129) exercises the reviewer boundary on the engine's `trial-no-replay`. Use a full clone with `1fb0f51`, build the CLI, and set `SIDEFANG_TOOLCHAIN` to the matching absolute toolchain directory for the second command.

```sh
python3 -B research/agent-bench/declaration_task.py
python3 -B research/agent-bench/declaration_task.py --checks
```

In isolated checkouts the script replaces the proof by a hole. A competing save and a changed statement both made the proposal stale. On one Apple Silicon run with Linux Docker, `refl` failed in 17.4 s. Restoring the known proof `omega accepted.2` passed grading and independent replay in 21.0 s. Setup through replay took 43.0 s. A separate false baseline rejected the same term in 10.3 s. These are scripted checks with zero human corrections. The [walkthrough](../../docs/agent-tasks.md#hand-off-one-antt-declaration) also shows an alternative proof.
