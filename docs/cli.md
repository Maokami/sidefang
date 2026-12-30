# Sidefang CLI preview

[Check your first saved proof](first-check.md) · [한국어로 따라 하기](first-check.ko.md)

Use one process per request from a terminal or an agent. No service, account, model, or editor session is required. The CLI reads **saved files**. Save your editor changes before comparing results. It cannot apply an edit.

Build from a Sidefang checkout with Node 20 or later. Install [the local compiler tools](guide.md#compiler-goals) and [a matching driver](design.md#compiler-session) for operations. Set `SIDEFANG_TOOLCHAIN`, `SIDEFANG_WORKSPACE` and `SIDEFANG_DRIVER` in the shell. On macOS also set `SIDEFANG_LINUX_BINARY` and start Docker. Use an absolute workspace root containing your crate and its dependencies, and trust only local executables you installed. The CLI never installs tools or pulls images.

```sh
npm ci --ignore-scripts
npm run build
sf="$PWD/bin/sidefang"
"$sf" doctor
cd "$SIDEFANG_WORKSPACE/tests/programs/vec/app"
"$sf" dashboard
"$sf" goals src/main.rt:47:20
"$sf" context src/main.rt:47:20 --goal overflow_add-total
"$sf" locate proofs/Nodes.antt:70:4
"$sf" goals src/main.rt:47:20 --remaining
"$sf" verify
```

The example uses the pinned upstream checkout. For your own program, run in the crate directory or add `--crate DIR`. A file name is relative to that directory. Input lines and columns start at **1** and columns count UTF-16 code units. JSON location ranges use LSP coordinates with **zero-based** lines and UTF-16 characters, excluding the end. The separate goal `line` is one-based, with zero for an unlocated goal.

## Inspect a saved hole

Run `"$sf" suggest proofs/Lib.antt:105:27` at a reported AnTT hole. This example assumes the masked [set/tree proof](research/lemma-search.md). Use the actual location in your saved file. Omit `--remaining` and `--goal`. The command asks the checker for the hole diagnostic and queries the enclosing answer for generated facts. This can take two trials.

On success, `status: "suggestions"` describes **unchecked source hints**. Read `diagnostic` for the selected hole, `answer` for its enclosing field and `context` for availability of matching generated facts. Inspect up to 32 `locals` and 16 ranked `helpers`. Check `truncated` before treating either list as complete. Each helper keeps its `application`, `arguments` with reasons, declaration and count of `missing` arguments. An argument marked `generated equality` comes from a matching field of the generated answer. A `let projection` selects a field of a local value whose binding also appears in the diagnostic. Both need a check. When an unfolded goal still mentions the same function in distinct calls, a helper using that name can move up within the lowest rank. Its numeric score stays the same. An optional `arithmeticTrial` or `compositionTrial` is a separate expression you can submit to `try`. No candidate runs automatically. A missing or ambiguous diagnostic can yield `unavailable`.

## Print a client configuration

Run `"$sf" mcp-config --client copilot --crate "$PWD"` from the crate. Choose `copilot`, `vscode` or `claude` and add `--checks` for opt-in temporary and saved checks. This command prints [host-specific JSON](agent-hosts.md) on success and leaves the host settings alone. Check the exit code before importing it.

## Reading a result

Except for successful raw exports, each analysis invocation prints one [versioned JSON object](../schema/cli-v1.json) to stdout. `--json` is optional. Check the schema, command-specific status and process exit code before using any evidence. The message is for display. Keep unknown fields for forward compatibility. Reject unknown schema versions and never interpret an absent field as success.

| Command | Result and limits |
| --- | --- |
| `doctor` | Reports local tool files and availability of a Docker client. Driver fields are optional. The optional held trial and local application checkers show `disabled`, `incomplete` or `manifest-present`. Presence does not establish compatibility or a running worker. It does not start a container or test image availability. |
| `doctor --crate DIR` | Read-only [preflight](first-check.md). Checks the workspace, literal BUILD and saved receipt inputs against the pinned toolchain. Inspect `blockers` on exit 2. Exit 0 means compatible local inputs only. No compiler or Docker process runs. |
| `dashboard` | Inventories saved `proofs/` sources without running a checker. Counts include all possible holes, unresolved links and answer declarations. The first 500 rows include relative paths, UTF-16 ranges and a one-based `cursor` for the next command. The CLI has no live hole reports. An empty inventory does not certify a crate. |
| `goals` | Reports obligations on the line or for one answer, including unlocated goals when returned by the trial. `focus` contains names selected by the cursor. A line can contain more goals than the selected operation. |
| `context` | Restricts output to the focused observations. Includes the claim, compiler facts, givens and hints. A single call can have two goals. `--goal NAME` filters in the current request only. Compare `filter.before` and `filter.matched` when reading a filtered result. |
| `locate` | Searches in either direction. A successful link requires a written field and a typed anchor. A missing anchor produces `unresolved`. Never promote a line or spelling hint to an operation. |
| `try` | Recheck one reported proof hole in an attached crate with a temporary replacement. See below. |
| `review` | Compare two saved roots. Exit 0 means the report is available. Inspect `comparison`, `unknowns` and any requested `verification` separately. |
| `repair` | Request a temporary checked change for one renamed precondition. Exit 0 supplies edits. Exit 2 may include unverified examples for a changed postcondition. |
| `candidates` | Check up to eight expressions for one reported hole. Only temporary passes count toward the exit code. |
| `task`, `submit`, `proposals` | [Exchange one saved hole](agent-tasks.md) with another client. Add `--checks` to `submit` for temporary checks. Successful `proposals --raw` exports only terms and IDs for Proof Review. |
| `task --kind declaration`, `submit`, `proposals`, `grade` | [Review an AnTT term](agent-tasks.md#hand-off-one-antt-declaration) under a fixed engine statement. `declaration-review` shows the statement and patch. `--raw` emits only the patch. |
| `task --kind function`, `submit`, `proposals`, `grade` | [Review an engine function](agent-tasks.md#hand-off-a-rattle-function). A successful `proposals --raw` emits a unified diff. Apply only after review. Grade verifies the saved crate and replays in a clean reconstruction. |
| `replay` | Validate a saved verification record, compare inputs, then run `verify` again. |
| `verify` | Run a fresh theorem step for the unique crate entry. Only exit 0 with `status: "verified"`, `verified: true` and `proofState: "crate"` is a current success. It covers compiler-selected obligations under dependency contracts. It gives no verdict on the executable or the quality of the specification. |
| `prove-report` and `origins` | Read [Foundation data](foundation.md) offline. Neither command issues a current theorem verdict. |

For a `verify` response with `scope: "crate"`, a negative `status` and `proofState` agree. Only `failed` (exit 1) reports an attached compiler rejection. A missing checker or an interrupted run without rejection evidence gives `unavailable` (exit 2). A run without the BUILD graph gives `detached` (exit 2). Both leave correctness unknown.

`--remaining` runs the remaining-goal trial for goals, context or locate. An empty result can reflect existing proofs or tactics. It gives no theorem verdict. A detached snapshot omits the workspace BUILD graph. Set the workspace explicitly and recheck before relying on the crate.

One-shot requests and candidate batches on main use ordinary proof trials. They skip the optional retained worker because they cannot reuse it across later edits. For repeated edits, [MCP](mcp.md) can keep a saved session open.

## Trying a proof

At an actual named hole reported by the checker, pass the position of the question mark and one expression of at most 8,192 UTF-16 units. For example, after replacing the expression following `λ known.` on line 70 of a disposable vec/app copy with `?goal`:

```sh
"$sf" try proofs/Nodes.antt:70:33 --term 'known.requires'
```

The compiler rejects that term for the overflow goal. A complete diagnostic overlapping the replacement yields `rejected`. A successful temporary theorem gives `passed` with `scope: "temporary"`. Unrelated errors, other holes or an incomplete report can leave the candidate `inconclusive`. Diagnostic ranges in the candidate evidence refer to the temporary text. Review the proposed change, apply and save it yourself, then run `verify`. The [live test](../test/cliLive.ts) exercises both candidates and checks that the file stays unchanged.

For a multiline expression, replace `--term EXPRESSION` with `--term-file PATH`. Use a regular UTF-8 file of at most 24,576 bytes. The same 8,192 UTF-16 unit limit applies before CRLF normalization. Use LF or CRLF. Saved previews accept balanced `()`, `{}` and `⦃⦄` and refuse top-level commas and semicolons, double quotes, `«»`, `--` and `{-`. These conservative restrictions also apply over MCP. A temporary pass gives no guarantee of unchanged surrounding semantics. Review the diff before applying.

## Compare proposals for one hole

Two agents can suggest different expressions for the same saved hole. Give each suggestion a distinct ID of 1–64 ASCII letters, digits, dots, underscores or hyphens. Prepare a UTF-8 JSON file of at most 256 KiB. The example below uses the same disposable copy as above.

```json
[
  {"id":"direct","term":"known.requires"},
  {"id":"arithmetic","term":"omega only (with_this_child known.at-sum-requires, known.requires, known.sum.ensures.value)"}
]
```

```sh
"$sf" candidates proofs/Nodes.antt:70:33 --from proposals.json --jobs 2
```

In Neovim on the development branch, open the same hole and run `:RattleGoals!` followed by `:RattleReview /path/to/proposals.json`. [Proof Review](self-development.md#review-proposals-in-neovim) checks the terms again against the editor buffers. It accepts the input array above, never the CLI result as authorization.

By default one checker lane tries the proposals in sequence. `--jobs 2` allows up to two independent sessions and can double the checker resource cost. Each expression starts from the same saved program. `results` preserves input order and includes the ID, term digest and individual `try` response. Compare the listed `passed` IDs yourself. Exit 0 means at least one temporary pass, 1 means all were rejected, and 2 means no decision or invalid input. Discard a `stale` batch. Sidefang does not choose a winner or save a term.

## Review a change and request a repair

[Compare two trusted saved crate roots](proof-review.md) with `"$sf" review --base "$BASE" --crate "$HEAD"`. Add `--verify` to check the head separately. In the special case where only one named `requires` label changed, run the following command.

```sh
"$sf" repair --base "$BASE" --crate "$HEAD"
```

For instance, rename `halves` to `halves_input` in the pinned [steps example](https://github.com/rattle-foundation/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/steps). Sidefang looks for direct uses like `known.requires.halves` and the generated field name `twice-requires-clause-halves` at a direct call site. All edits must fit one unchanged proof file. It declines ambiguous owners, complex bindings and edits across multiple files. Only a successful attached check of a temporary copy returns `edits` in descending order with the original and proposed file digests. `unresolved` gives no usable proposal. Review the ranges against the original file, save your own changes, and verify the resulting crate.

For one changed, unlabelled `ensures` clause, `unresolved` (exit 2) can include `guidance` with both saved digests, the old and new clauses and up to three `returns` examples. The search compares simple single-parameter functions in the same source file, abstracts the input name and numeric literals, and requires the same simple types, proof file and binder. These are source matches. Type-check a candidate in a temporary snapshot before considering an edit. The [contract exercise](../research/agent-bench/contract_change.py) demonstrates this path.

## Record and replay a saved check

```sh
"$sf" verify --receipt > check.json && "$sf" replay check.json
```

Keep the full successful JSON response. A receipt records the crate and content identities for saved inputs, the local theorem toolchain, Sidefang version, adapter scripts and resolver Wasm. It is unsigned. It cannot authenticate a sender, attest the entire machine, or replace a check. Do not run code from an untrusted checkout. A changed identity returns `stale`. With matching inputs, replay runs the theorem checker afresh, using the same verdict rules as `verify`. Only a successful replay returns `replayed: true` and a receipt. The record is independent of any MCP session token.

## Importing a report

```sh
"$sf" prove-report /path/to/run.jsonl
"$sf" origins /path/to/draft.json --source src/main.rt --byte 1116
```

Report paths are relative to the invoking directory. Use a regular UTF-8 report up to 16 MiB. For origins, supply the exact crate-relative file under `src/`, and its zero-based byte offset. The [updated draft](foundation.md#selecting-an-obligation) reads the producer digest from the exact entry in `files`. For a legacy report without that list, add `--sha256 "$PRODUCER_SHA256"`. Byte offsets include original line endings. The origins format is a proposal. It cannot currently be requested from the standard Sidefang installation.

| Exit | Meaning |
| --- | --- |
| 0 | Report available, files configured, temporary run passed, or explicit verification succeeded. An imported refusal is a successfully read report. |
| 1 | No matching goal or span, a candidate was rejected at its site, or the attached theorem check reported a rejection. |
| 2 | Invalid arguments or inputs, missing configuration, detached verification, stale or inconclusive results, or an unresolved link. |

The CLI shares the [analysis and evidence rules](adr/0012-proof-clients.md) with the editor. A new invocation pays process and compiler startup costs. Keep the LSP running for unsaved editor changes. An agent can [reuse an MCP session](mcp.md) for repeated queries on saved inputs.
