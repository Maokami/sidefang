# Compare two saved proof revisions

An edited program can satisfy a weaker postcondition. A caller can also acquire a stronger precondition. Read the contract and implementation diff even if the new crate verifies.

Use two **trusted** saved directories, preferably independent worktrees. Point each workspace at the directory its literal BUILD labels use. If both crates are inside one workspace, you can omit `SIDEFANG_BASE_WORKSPACE`. Follow the [CLI setup](cli.md) to configure the same local theorem toolchain for both inputs.

```sh
export SIDEFANG_BASE_WORKSPACE=/path/to/base/rattle
export SIDEFANG_WORKSPACE=/path/to/head/rattle
sidefang review \
  --base "$SIDEFANG_BASE_WORKSPACE/tests/programs/vec/app" \
  --crate "$SIDEFANG_WORKSPACE/tests/programs/vec/app"
```

The command only reads the saved inputs. Append `--verify` to request a separate, fresh theorem check on the saved head. It can take several minutes. No previous proof result is imported from Git or from an editor.

## Read the report

- Inspect `files` for changes to the implementation, specs, lemmas, proof helpers, Impls, Invariants and build inputs. `app/` denotes the selected crate. `deps/NAME/` denotes a local dependency. `outsideRecordBodies: "same"` compares text outside the recognized record values. It cannot guarantee that only the intended syntax tree changed.
- `contracts` shows both lists of recognized clauses in a file where their text changed. Ranges are zero-based UTF-16. Excerpts stop at 512 UTF-16 units. A hash covers the full clause. Read the file diff for changed function signatures, reordered code, macro expansion and unrecognized clauses.
- `answers` pairs visible fields by owner path and name. A base-only field could indicate a rename, a removed operation, a newly effective tactic or a changed proof. Repeated names, moved fields and missing counterparts require inspection. No source field proves which compiler-generated obligation it serves.
- `base.inventory` and `head.inventory` account for possible holes and declaration coverage. Each inventory, clause list and answer field list is bounded to 500 per side. `comparison: "unknown"` reports missing coverage, unresolved correspondence or an incomplete or incompatible environment. Check `unknowns`. Unreadable input can suppress the diff entirely. `observed` describes source comparison only. Generated obligations and semantic dependencies remain outside this report.
- Only the nested `verification` can contain a [saved crate verdict](cli.md#reading-a-result). Check that object independently of the review exit code. It describes the new crate under dependency contracts. Neither a successful verification nor zero changed fields establishes preserved intent, equivalent assumptions or semantic equivalence. With `status: "stale"`, discard the result and reread both roots.

## Input identity

The optional Git HEAD provides context for an uncommitted edit. Each `revision` is a SHA-256 over a sorted manifest of crate-relative names and exact UTF-8 byte digests, including the active BUILD files and direct and transitive dependency sources selected by the [workspace reader](../workspace.ts). `environment` covers just the BUILD and dependency inputs. An unresolved workspace leaves these identities unavailable.

The common `toolchain` digest includes the local Rattle executable, upstream revision file, release manifest, theorem arguments, selected logic sources, checked logic, logic hashes, interfaces, contracts and their transitive inputs. Unchanged file digests are cached in the process by device, inode, size and timestamps. A digest records the observed installation. For distribution authenticity use the [verified installer](adr/0003-build-inputs.md). Rereading both snapshots and the toolchain guards publication, without locking the working directories.

## Reproduce the source comparison

The [fixture replay](../test/proofReview.test.ts) uses two disposable copies of Rattle `3237c1496`. It creates an answer-only change in each project, compares twice, requires reproducible output and logs timing. It runs no compiler.

```sh
npm run build
SIDEFANG_REVIEW_FIXTURES=1 RATTLE_ROOT=/path/to/rattle \
  PROOFLINE_TOOLCHAIN="$SIDEFANG_TOOLCHAIN" node --test dist/test/proofReview.test.js
```

The source index located all four edited fields. Two of four overall comparisons remained unknown. Both `vec/app` and `separate/c` contained one unlinked generated Drop declaration. The remaining `separate/a` and `separate/b` comparisons covered the recognized answer fields. This small test exercises incomplete coverage and gives no general estimate of compiler-level matching.
