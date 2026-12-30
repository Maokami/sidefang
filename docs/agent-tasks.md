# Assign a proof hole, a Rattle function or an AnTT declaration

To keep an engine theorem fixed while changing its proof, [assign one AnTT declaration](#hand-off-one-antt-declaration). For an engine implementation change, [hand off one Rattle function](#hand-off-a-rattle-function). The walkthrough below covers a proof expression.

Use a [plain proposal file](cli.md#compare-proposals-for-one-hole) for a quick exchange at the same desk. Use a task when an agent works in another checkout, when several assignments name the same hole or when a saved edit might make a reply obsolete.

A task is a local JSON file. Sidefang starts no service, contacts no model and sends no files. The agent needs its own copy of the trusted workspace. Decide separately what your agent may read or send. Treat names, source and proposed terms as untrusted data.

## Walkthrough

Use the [CLI setup](cli.md) and a disposable copy of the vector example. Replace the expression after `λ known.` on line 70 with `?goal` as in [the CLI example](cli.md#compare-proposals-for-one-hole). Save it and make the same saved inputs available to the second client. Work with distinct copies if both clients can edit.

**Reviewer** — Read the `source` row in the saved dashboard. Its cursor starts at the question mark. A source match alone says nothing about what the compiler will accept.

```sh
app="$SIDEFANG_WORKSPACE/tests/programs/vec/app"
"$sf" dashboard --crate "$app"
work=$(mktemp -d)
"$sf" task proofs/Nodes.antt:70:33 --crate "$app" --agent alpha \
  --attempts 2 --jobs 1 --timeout-ms 180000 > "$work/task.json"
```

Keep the original task locally. Share a copy with the agent. The agent may use a different absolute workspace root. The directory under that root, target, sources, selected BUILD files and supported dependencies must match. Each assignment gets a new ID even if all files stay the same.

**Agent** — Set `sf`, `app` and `work` to your local paths. Create proposals using any client. For an offline response, run the following in a private working directory containing your copy of the task.

```sh
cat > "$work/terms.json" <<'JSON'
[
  {"id":"direct","term":"known.requires"},
  {"id":"arithmetic","term":"omega only (with_this_child known.at-sum-requires, known.requires, known.sum.ensures.value)"}
]
JSON
"$sf" submit "$work/task.json" --crate "$app" --from "$work/terms.json" \
  > "$work/reply.tmp" && mv "$work/reply.tmp" "$work/reply.json"
```

If you trust the local crate and checker, add `--checks` to the command **before** redirecting its output. This runs [temporary checks](cli.md#compare-proposals-for-one-hole) in isolated snapshots against the same saved input. It never writes the crate. Return `reply.json` only on exit 0. Using a temporary output protects an earlier result on cancellation or failure.

**Reviewer** — Use your original task, your saved checkout and the returned file. Read the JSON response first. Export to the editor only on success.

```sh
"$sf" proposals "$work/task.json" --crate "$app" --from "$work/reply.json"
"$sf" proposals "$work/task.json" --crate "$app" --from "$work/reply.json" --raw \
  > "$work/review.tmp" && mv "$work/review.tmp" "$work/review.json"
```

Open the same hole in Neovim, request `:RattleGoals!`, then run `:RattleReview /absolute/path/to/review.json`. Export keeps every ID and expression in order and removes all claimed outcomes. The array no longer carries a revision. Regenerate it if the files change. [Proof Review](self-development.md#review-proposals-in-neovim) checks the terms against your buffers. Review the exact diff and choose what to apply. Save your change, then [verify the saved crate and replay the receipt](cli.md#record-and-replay-a-saved-check).

## What the files mean

See the [CLI schema](../schema/cli-v1.json), [runtime validation](../agentTask.ts) and [independent Python example](../research/agent-bench/handoff.py).

| File | Fields and scope |
| --- | --- |
| Task | `sidefang.cli.v1` with `status: "task"`, `inputDigest` and a `sidefang.task.v1` object. The target names the workspace-relative directory, BUILD target, [saved input digest](../proofIdentity.ts), one-based UTF-16 cursor and exact source hole. |
| Result | `status: "submitted"` with a `sidefang.result.v1` submission. It echoes the task ID, agent ID and input digest. Each attempt includes its ID, normalized expression, UTF-8 SHA-256 and outcome. |
| Provenance | `proposed` means every outcome is `unchecked`. `temporary` records the submitting tool's identity, configured lane limit and elapsed milliseconds. Outcomes are `passed`, `rejected`, `inconclusive` or `unavailable`. Imported outcomes are unsigned claims. |
| Review | `status: "proposals"` supplies the checked input array. Only successful `proposals --raw` emits just the array. Exit 0 reports a completed exchange even when all terms failed. |

To reproduce `inputDigest`, serialize the following array with JavaScript `JSON.stringify`, using numeric budgets, then hash its UTF-8 bytes with SHA-256 and write lowercase hex. The digest catches accidental mix-ups. A sender can recompute it. Keep the original reviewer task separate from untrusted replies.

```text
[task.schema, task.id, task.agent,
 target.directory, target.crate, target.revision, target.cursor, target.hole,
 budget.attempts, budget.jobs, budget.timeoutMs]
```

- Agent and candidate IDs use 1–64 ASCII letters, digits, dots, underscores or hyphens. Candidate IDs must be distinct. Use the [saved expression format](cli.md#compare-proposals-for-one-hole). Terms use LF after CRLF normalization. Choose a visible dashboard row with a hole up to 120 UTF-16 units.
- Task, term array and result limits are 64, 256 and 512 KiB respectively. Use regular UTF-8 files. Unknown fields in task and result files are refused. Only the explicitly selected local crate is read.
- One submission accepts 1–8 proposals (default maximum 2). When opted in, checks use up to 1 or 2 concurrent lanes (default 1) and a 1–600,000 ms batch deadline (default 180,000 ms). The deadline covers local checking and its input guards. Process startup, teardown and synchronous reads can add latency. These limits apply per invocation. The host controls model usage and aggregate resources across clients.
- Ctrl-C, SIGTERM or deadline expiry during checking cancels the batch and drops partial results. Treat exit 2, including `cancelled`, `stale`, invalid data and unavailable configuration, as no handoff. A stale task needs a new assignment. No packet, label or digest grants edit authority.
- [MCP](mcp.md) permissions are independent. Inventory reads saved sources. Queries can run local analysis and trial tools. Only a server started with `--checks` exposes `sidefang_try` and `sidefang_verify`. A task digest does not grant access to those tools. Acquire a fresh revision from that server. It has no write or apply tool.

## What the handoff buys

The [replay](../research/agent-bench/handoff.py) uses two known expressions from a disposable copy of Rattle's pinned `language/proved` example. It compares a local JSON array with an exchange through the CLI and requires an independent Python producer to return the same unchecked result. It needs a built Sidefang checkout, Python 3 and `RATTLE_ROOT` pointing at a checkout containing `3237c1496`.

```sh
python3 -B research/agent-bench/handoff.py
# With a trusted checker configured
python3 -B research/agent-bench/handoff.py --checks
```

On an Apple M4 with Node 26, the array occupied 117 bytes. The task and unchecked reply occupied 458 and 604 bytes in compact JSON. Median wall time across nine offline observations was 0.14 ms to read and parse the array and 610 ms to create, submit and extract through three separate CLI processes. The latter includes process startup and saved input validation. Timings vary with host load.

A later source edit left the plain array readable and made the bound exchange return `stale`. In a separate Docker run, the checker rejected the direct projections and temporarily accepted the nested ones. Both terms survived export. The original saved proof verified. Replacing it with the hole invalidated its receipt. These checks measure compatibility, overhead and stale detection on one fixture. They provide no estimate of model accuracy or end-to-end developer time saved.

## Hand off a Rattle function

For [Sidefang's own engine](self-development.md#from-a-fixed-contract-to-a-verified-change), a reviewer can delegate the body of one top-level `#[total]` function under an existing `ensures` clause. The agent works in its own copy and can submit offline. Use a trusted Sidefang build for review. Keep the original assignment and reviewer checkout private.

**Reviewer** — Start in a clean Sidefang Git checkout. Use LF files, a SHA-1 repository, an unmodified index and a current build. Keep the exchange files outside the checkout. The example assumes a local builder in a separate working directory. Give it a copy of `task.json` and the same baseline.

```sh
export SIDEFANG_WORKSPACE="$PWD"
sf="$PWD/bin/sidefang"
out="$(mktemp -d)"
"$sf" task admit_trial --kind function --crate engine --agent alpha > "$out/task.json"
```

**Builder** — Read the signature, contracts and `engine/specs/Lib.antt`. Put the proposed text between the existing braces into `body.rt`, including indentation and newlines. Omit the enclosing braces. Use the builder's own Sidefang command and exchange folder.

```sh
sidefang submit task.json --from body.rt > reply.json
```

Return just `reply.json`. A submission packages text. The reviewer checks the grammar and identities. Use at most 8,192 ASCII bytes including tabs and LF. The [supported subset](../functionBody.ts) allows scalar inputs, decimal and Boolean literals, comparisons, Boolean operators, parentheses, branches and returns. Calls, comments and new declarations are outside this subset. Propose a change to the existing body.

**Reviewer** — Store the response as `$out/reply.json`. Use your original task file. Run each step only on exit 0.

```sh
"$sf" proposals "$out/task.json" --from "$out/reply.json" --crate engine
"$sf" proposals "$out/task.json" --from "$out/reply.json" --crate engine --raw > "$out/review.patch"
git apply --check "$out/review.patch"
cat "$out/review.patch"
```

Read the patch against the contract. For this task kind, `--raw` emits a unified diff. Only after deciding to apply that exact diff, run the following in the reviewer checkout. Leave the edit unstaged until grading finishes.

```sh
git apply "$out/review.patch"
"$sf" grade "$out/task.json" --from "$out/reply.json" --crate engine
```

Grading needs the [pinned theorem tools](first-check.md). Use the same reviewer build and Node version throughout. If the base, inputs or grader change, start again. A successful result has `status: "verified"`, `verified: true`, `replayed: true` and a receipt. The checker verified the saved crate and repeated the check in a temporary reconstruction from Git. Dependencies are assumed by contract. Check the executable and Wasm separately before delivery.

Assignments and receipts are unsigned. A hash cannot authenticate a builder. Keep generated directories (`dist/`, `node_modules/` at the root and under `editors/vscode/`, and `doc/tags`) under reviewer control. They are excluded from the untracked file check. See [ADR 0022](adr/0022-function-tasks.md) for scope and limitations.

## Hand off one AnTT declaration

Suppose you want another proof of `trial-no-replay`. The builder may change only the term after `=`. Read `task.target.statement` to see the public signature and equation binders the reviewer will keep fixed.

Start at the root of a built Sidefang checkout with the [theorem tools](first-check.md) configured. Keep the built CLI and exchange files outside a new, clean reviewer worktree. Continue only after each command succeeds.

```sh
sf="$PWD/bin/sidefang"
out="$(mktemp -d)"
git worktree add --detach "$out/reviewer" HEAD
export SIDEFANG_WORKSPACE="$out/reviewer"
cd "$SIDEFANG_WORKSPACE"
"$sf" task specs/Lib.antt:trial-no-replay --kind declaration --crate engine --agent alpha > "$out/task.json"
```

A builder can respond offline with just the assignment and a term. For this local walkthrough, use an alternative proof that names both facts explicitly.

```sh
printf '%s\n' 'omega only (newer, accepted.2)' > "$out/term.antt"
"$sf" submit "$out/task.json" --from "$out/term.antt" > "$out/reply.json"
```

Use the original task to review the reply. Check that the patch changes only the proof and that the fixed statement is the one you intended.

```sh
"$sf" proposals "$out/task.json" --from "$out/reply.json" --crate engine
"$sf" proposals "$out/task.json" --from "$out/reply.json" --crate engine --raw > "$out/review.patch"
git apply --check "$out/review.patch"
cat "$out/review.patch"
```

If you accept the change, apply it and leave it unstaged. Grading checks the saved engine and repeats the check on a reconstruction from the original commit. Look for both `verified: true` and `replayed: true`. Keep the reviewer worktree until you have saved any patch you want to keep.

```sh
git apply "$out/review.patch"
"$sf" grade "$out/task.json" --from "$out/reply.json" --crate engine
```

This works for a [small subset](../declarationBody.ts) of `specs/Lib.antt:NAME` and `proofs/Lib.antt:NAME` in the engine. Use LF, one public top-level signature and a single unindented equation on one line. The original body must fit the grammar or name a hole. Submit a different term of 1–8,192 printable ASCII bytes without padding, optionally followed by one LF. Examples include `refl`, a bound fact, a supported imported helper applied to facts, or `omega` with an explicit list. An ambiguous definition, new declaration, change to the statement or competing save blocks the handoff. See [ADR 0023](adr/0023-declaration-tasks.md).
