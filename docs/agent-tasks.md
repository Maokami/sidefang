# Hand one proof hole to an agent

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
