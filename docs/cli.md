# Sidefang CLI preview

Use one process per request from a terminal or an agent. No service, account, model, or editor session is required. The CLI reads **saved files**. Save your Neovim changes before comparing results. It cannot apply an edit.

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

## Print a client configuration

Run `"$sf" mcp-config --client copilot --crate "$PWD"` from the crate. Choose `copilot`, `vscode` or `claude` and add `--checks` for opt-in temporary and saved checks. This command prints [host-specific JSON](agent-hosts.md) on success and leaves the host settings alone. Check the exit code before importing it.

## Reading a result

Every analysis invocation prints one [versioned JSON object](../schema/cli-v1.json) to stdout. `--json` is optional. Check the schema, command-specific status and process exit code before using any evidence. The message is for display. Keep unknown fields for forward compatibility. Reject unknown schema versions and never interpret an absent field as success.

| Command | Result and limits |
| --- | --- |
| `doctor` | Reports local tool files and availability of a Docker client. Driver fields are optional. The optional held trial and local application checkers show `disabled`, `incomplete` or `manifest-present`. Presence does not establish compatibility or a running worker. It does not start a container or test image availability. |
| `dashboard` | Inventories saved `proofs/` sources without running a checker. Counts include all possible holes, unresolved links and answer declarations. The first 500 rows include relative paths, UTF-16 ranges and a one-based `cursor` for the next command. The CLI has no live hole reports. An empty inventory does not certify a crate. |
| `goals` | Reports obligations on the line or for one answer, including unlocated goals when returned by the trial. `focus` contains names selected by the cursor. A line can contain more goals than the selected operation. |
| `context` | Restricts output to the focused observations. Includes the claim, compiler facts, givens and hints. A single call can have two goals. `--goal NAME` filters in the current request only. Compare `filter.before` and `filter.matched` when reading a filtered result. |
| `locate` | Searches in either direction. A successful link requires a written field and a typed anchor. A missing anchor produces `unresolved`. Never promote a line or spelling hint to an operation. |
| `try` | Recheck one reported proof hole in an attached crate with a temporary replacement. See below. |
| `verify` | Run a fresh theorem step for the unique crate entry. Only exit 0 with `status: "verified"`, `verified: true` and `proofState: "crate"` is a current success. It covers compiler-selected obligations under dependency contracts. It gives no verdict on the executable or the quality of the specification. |
| `prove-report` and `origins` | Read [Foundation data](foundation.md) offline. Neither command issues a current theorem verdict. |

For a `verify` response with `scope: "crate"`, a negative `status` and `proofState` agree. Only `failed` (exit 1) reports an attached compiler rejection. A missing checker or an interrupted run without rejection evidence gives `unavailable` (exit 2). A run without the BUILD graph gives `detached` (exit 2). Both leave correctness unknown.

`--remaining` runs the remaining-goal trial for goals, context or locate. An empty result can reflect existing proofs or tactics. It gives no theorem verdict. A detached snapshot omits the workspace BUILD graph. Set the workspace explicitly and recheck before relying on the crate.

## Trying a proof

At an actual named hole reported by the checker, pass the position of the question mark and one expression of at most 8,192 UTF-16 units. For example, after replacing the expression following `λ known.` on line 70 of a disposable vec/app copy with `?goal`:

```sh
"$sf" try proofs/Nodes.antt:70:33 --term 'known.requires'
```

The compiler rejects that term for the overflow goal. A complete diagnostic overlapping the replacement yields `rejected`. A successful temporary theorem gives `passed` with `scope: "temporary"`. Unrelated errors, other holes or an incomplete report can leave the candidate `inconclusive`. Diagnostic ranges in the candidate evidence refer to the temporary text. Review the proposed change, apply and save it yourself, then run `verify`. The [live test](../test/cliLive.ts) exercises both candidates and checks that the file stays unchanged.

For a multiline expression, replace `--term EXPRESSION` with `--term-file PATH`. Use a regular UTF-8 file of at most 24,576 bytes. The same 8,192 UTF-16 unit limit applies before CRLF normalization. Use LF or CRLF. Saved previews accept balanced `()`, `{}` and `⦃⦄` and refuse top-level commas and semicolons, double quotes, `«»`, `--` and `{-`. These conservative restrictions also apply over MCP. A temporary pass gives no guarantee of unchanged surrounding semantics. Review the diff before applying.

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
