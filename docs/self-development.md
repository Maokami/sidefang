# Can Sidefang help build itself?

Our long-term goal is a proof workbench written in Rattle, verified with AnTT and developed with Sidefang itself. Today Rattle owns specific decisions in the [engine](../engine/src/main.rt). TypeScript still connects the compiler and clients, and Lua renders the Neovim view. [Cycle #106](https://github.com/Maokami/sidefang/issues/106) tracks what we can actually demonstrate.

## Give an agent one proof task

Use one writer per checkout. Give each builder a disposable checkout at the same commit, or an isolated masked export for [benchmarking](../research/agent-bench/README.md). The reviewer can read a fixed submission from a separate checkout. Keep the trusted tools and the accepted contract outside the writer's control.

```text
Base commit and tool identity = <full commit, Sidefang build, Rattle pin>
Crate, owner, hole and claim = <path, qualified name, one-based position, target>
Allowed changes = <one expression, or an explicit list of implementation files>
Protected inputs = contracts, specs, dependencies, BUILD, tests and evaluation scripts
Tools and budget = <static CLI or MCP, optional checks, time and call limits>
Return = proposal ID and expression, assumptions used, evidence scope and unknowns
Stop = budget exhausted, moving inputs, missing evidence or need to change protected files
Acceptance = independent diff review, fresh verification of saved inputs and replay
```

For a new rule, first agree on the contract and tests. Freeze them before asking the builder to implement the rule. Keep model logs, private paths and credentials out of shared artifacts. A person decides which edits enter the integration checkout.

1. Configure the [local CLI](cli.md) from a trusted build. In a saved crate run `sidefang doctor` and `sidefang dashboard`. The inventory is a source scan. For the [disposable example](cli.md#trying-a-proof), ask for `sidefang goals proofs/Nodes.antt:70:33 --remaining`. Confirm the checker reported the intended hole.
2. Submit only an array of [IDs and terms](cli.md#compare-proposals-for-one-hole). Use `sidefang candidates proofs/Nodes.antt:70:33 --from proposals.json` for saved trials. In [MCP](mcp.md), use `sidefang_inventory`, `sidefang_query` and, when enabled, `sidefang_try` at the matching revision. Record missing facts as unknown. A proposed helper might be unavailable.
3. The reviewer inspects the original contract and the exact diff. If a file, target, tool or revision changed, restart from the new inputs. A passing candidate cannot attest to a saved file. After saving, run a fresh `sidefang_verify` or use the commands below.

## Review proposals in Neovim

Use the plugin **and** server from main with [compiler support](guide.md#compiler-goals). The beta.9 plugin predates this command. Work in a disposable copy of the pinned `vec/app` crate. Leave the rest of the workspace intact.

1. In `proofs/Nodes.antt` line 70, replace just the expression after `λ known.` with `?target`, keeping its semicolon. Put the cursor on `?`, run `:RattleGoals!` and wait for the checker to report the hole. You can leave this edit unsaved.
2. Copy the [two proposals](cli.md#compare-proposals-for-one-hole) into an external JSON file. In the proof buffer press `\U` (local leader followed by uppercase U) or use `:RattleReview /absolute/path/to/proposals.json`. Supply 1–8 unique IDs and terms. The server checks each term in sequence. A malformed batch or unsupported expression can end the review.
3. Read the goal and each reason. Press `j` or `k` to inspect a replacement. `q` cancels. No model runs. The IDs are labels supplied by the author.

```text
Sidefang · Proof Review
impl Node::sum · overflow_add-total
Nodes.antt:70 · revision 1
⊢ known.loop-index.total + known.sum.result < 256

  direct          Rejected here
▸ arithmetic      Temporary pass

Saved verification · not checked
j/k select   a check and apply   q close

Replacement · arithmetic
- ?target
+ omega only (with_this_child known.at-sum-requires,
+       known.requires, known.sum.ensures.value)
```

The example uses a line break in the second term. The first term supplies a precondition. The second also connects the call to that condition and uses the child's postcondition. **Inconclusive** includes a report mentioning only other holes. It gives no verdict on this expression.

4. On a temporary pass, press `a` and select **Check and apply**. The server must authorize a fresh check of the same term. The client edits only the hole in memory. If inputs change, refresh and reopen. All temporary results disappear. The source window receives focus.
5. Save the reviewed buffers yourself. Switch back to the review window and press `v` to check the saved crate. A pass assumes dependency contracts. Press `r` to run the checker independently with the same input identities. Use `q` to cancel. If any source, dependency, tool or scope no longer matches the expected saved inputs, obtain a new review. For a portable result use [`verify --receipt`](cli.md).

Before applying, press `g` for the generated obligation and the assumptions in its enclosing answer. The diagnostic bindings above this section refer to the selected hole itself. These contexts can differ inside a nested expression. Press `b` and choose a separate base crate directory for a [saved source comparison](proof-review.md). Set `SIDEFANG_BASE_WORKSPACE` for a base in a different workspace. Unsaved text stays out of the comparison. The first 40 changed clauses are shown, and unknown coverage remains visible. A change in postconditions can matter even when the new proof verifies.

For separate agent checkouts use a [bounded task](agent-tasks.md). To exercise the whole path on a disposable vector example, build the server and set `RATTLE_ROOT` to the pinned checkout with your [compiler environment](guide.md#compiler-goals) configured. Run `node dist/test/reviewSession.js`. It exports a new fixture, checks two proposals, simulates the confirmation, writes only the disposable copy and checks the saved result twice. The [review decision](adr/0021-review-evidence.md) explains what the Rattle engine guarantees.

## Check a change to Sidefang itself

From a trusted built checkout configure [the theorem tools](cli.md), then point to two complete Sidefang trees. Run after the writer has stopped. Keep the output outside both trees.

```sh
export SIDEFANG_BASE_WORKSPACE=/absolute/path/to/base
export SIDEFANG_WORKSPACE=/absolute/path/to/submission
BASE_COMMIT="$(git -C "$SIDEFANG_BASE_WORKSPACE" rev-parse HEAD)"
sf="$PWD/bin/sidefang"
out="$(mktemp -d)"
"$sf" doctor
"$sf" review --base "$SIDEFANG_BASE_WORKSPACE/engine" \
  --crate "$SIDEFANG_WORKSPACE/engine" > "$out/review.json"
git -C "$SIDEFANG_WORKSPACE" status --short
git -C "$SIDEFANG_WORKSPACE" diff "$BASE_COMMIT" -- engine
"$sf" verify --crate "$SIDEFANG_WORKSPACE/engine" --receipt > "$out/check.json" &&
  "$sf" replay "$out/check.json" --crate "$SIDEFANG_WORKSPACE/engine"
```

Start with a clean base checkout at the agreed commit. Inspect the whole diff, including untracked inputs. The [saved review](proof-review.md) can list changed files while reporting `comparison: "unknown"` for tactic-generated proofs without explicit answer fields. Read the contracts directly. [Replay](cli.md#record-and-replay-a-saved-check) repeats the check against matching inputs. Receipts are unsigned. A successful crate theorem assumes dependency contracts and says nothing about the host or executable.

## What we learned on the first change

In [#107](https://github.com/Maokami/sidefang/issues/107) we added `candidate_outcome` to [Rattle](../engine/src/main.rt#L191) and specified [when a pass is admissible](../engine/specs/Lib.antt#L77) in AnTT. The builder used the released beta.9 CLI against the working engine.

- **Negative control.** An implementation that accepted a pass despite a conflicting local diagnostic failed the generated contract check. Sidefang reported the failing function and produced no receipt.
- **Correction.** Detached, conflicting and missing evidence yield an inconclusive result. The corrected crate verified. The native proof build and Wasm agreed with the oracle on 4,439 engine cases, including all eight combinations for this rule.
- **Independent check.** Switching to the rebuilt resolver invalidated the earlier receipt. A new verification and replay succeeded. The upstream checker established the crate theorem. A person still had to inspect how the host classified a diagnostic and authorized an edit.
- **Measurement.** A separate agent restored the single masked answer in the [public pilot](../research/agent-bench/README.md) using static CLI access. Independent scoring checked the saved crate and the untouched context. The run was unblinded, with no enforced isolation or matched baseline. It establishes no speedup. The later [held-out trials](../research/agent-bench/study.md) measured single responses to supplied evidence.

## From a fixed contract to a verified change

In the [interactive pilot](../research/agent-bench/engine-pilot.md), two builders could run their own checks. Each had permission to change one function body in `engine/src/main.rt`. This required isolated checkouts and an external evaluator. You can now [assign a bounded implementation change](agent-tasks.md#hand-off-a-rattle-function) with `task --kind function`. The default task still selects a proof expression. For a public engine lemma, [assign the proof of a fixed statement](agent-tasks.md#hand-off-one-antt-declaration) with `task --kind declaration`.

Both builders repaired the rule and the two submitted sources were identical. The builder with Sidefang also ran a second check. Time to independent replay was 111 seconds with compiler access and 132 seconds with both tools available. These two overlapping observations do not establish a speed advantage.

## What a function assignment checks

We tried [two separate checkouts](../research/agent-bench/function_task.py) on Apple Silicon with Node 26 and the pinned Linux compiler in Docker. Start from a full clone containing `1fb0f51`. Build the CLI, set `SIDEFANG_TOOLCHAIN` to the absolute directory for `3237c1496` and run the following command.

```sh
python3 -B research/agent-bench/function_task.py --checks
```

Without `--checks` the script exercises exchange, rejection of an unrelated edit and patch application only.

- The script seeded an incorrect `candidate_outcome` under its existing contract. An extra newline outside the assignment made the proposal stale. A wrong body failed without a receipt in 11.8 s. The repair verified and replayed in 33.2 s. Total time including setup was 50.0 s, with two scripted proposals and no human intervention.
- In a separate trial we replaced the body of `admit_trial` with `true` in a new history-free baseline. A Codex agent saw the task, the masked checkout and language guides. It returned one body without running a checker. The reviewing agent inspected the patch and applied it once. The submitted body recovered all seven conditions of `specs.TrialFrame` and matched the original bytes. Time from fixture setup through replay was 62 s, including 26 s for grading. No human supplied a correction.

Both trials restored known implementations. They test the review boundary. They do not measure novel design work, delivery builds or a speed advantage. The [decision record](adr/0022-function-tasks.md) explains what the reviewer must trust.

## One new rule, two independent checks

For [#135](https://github.com/Maokami/sidefang/issues/135) an agent worked on a new rule used by Sidefang itself. A helper such as `same_keys _ _` has two missing arguments. We want to display a second, filled expression only when one route supplies every blank. We froze [CompletePreview](../engine/specs/Lib.antt) before handing off either change.

Using the CLI at `9b3f021`, the reviewer prepared history-free copies. The builder received the statement with a hole and the function with a placeholder body. It proposed both pieces in one response. The reviewer inspected and graded the AnTT proof of `competing-previews`, then fixed that proof in the new base and graded the body of [admit_preview](../engine/src/main.rt) as a separate function submission. Neither required a revision. Each grade verified the reconstructed saved crate and replayed its receipt under dependency contracts. On the Mac with the pinned Docker kit the grades took about 26 and 28 seconds respectively, with 208 seconds overall including review and coordination. The two grades share one proposal and are not independent productivity samples.

The rule admits one or two missing arguments when the supplied count matches and the choice count is one. The AnTT statement rules out competing choices. The integrated engine ran 4,587 shared cases on native Rattle and Wasm, including 104 new cases. The host still determines which paths are in scope and supplies the counts. These proofs do not establish that a suggested expression typechecks, that the search is complete or that a file can be edited.

## Decide which goal owns a source link

For [#138](https://github.com/Maokami/sidefang/issues/138), we used the CLI at `1aab996` to extend the observation path shared by editor navigation and saved suggestions. The compiler reports one-based line numbers. Sidefang describes the owner's rows as a zero-based half-open interval. In an owner covering rows [1, 6), compiler lines 2 through 6 are eligible. A second occurrence of the same name, even one without a source location, makes the link ambiguous.

An agent received a fixed [AnTT predicate and negative theorem](../engine/specs/Lib.antt) and a stub for [admit_occurrence](../engine/src/main.rt). The reviewer's first declaration grade failed because the same crate still contained the deliberately false function body. We isolated the declaration on the prior engine, verified the unchanged proof and replayed the saved receipt. We then fixed the accepted proof and graded the implementation as its own task. That check also verified and replayed. The successful grades took 37 and 36 seconds, with 264 seconds from issuing the fixed task through both grades including the failed setup and coordination. One agent proposed both expressions.

[The host](../observations.ts) counts names in the complete timeline before batching numeric inputs. Rattle checks uniqueness, source presence and the line bounds. AnTT rules out admission when more than one occurrence competes. Parsing, counting and selecting the right snapshot remain host responsibilities. The bounded memo in [the adapter](../engine/host.ts) keeps only the previous batch of at most 1,024 numeric tuples and their decisions. It cannot supply a name, source, revision or theorem result. [Boundary tests](../test/observations.test.ts) include a duplicate across a batch split. Native and Wasm parity cover 292 new inputs.
