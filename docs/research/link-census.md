# Project inputs and source links across the Rattle examples

The [census](../../tools/link-census.ts) reads the tracked examples under
[`rattle/tests/programs` at 3237c1496](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs).
It measures what Sidefang can load and which AnTT answer locations it can
identify from source. It runs neither Bazel nor the proof checker. The
[operation tests](operation-links-v2.md) separately measure exact cursor links
against compiler observations.

## What the counts mean

A project is a directory with a tracked `src/**/*.rt` file. The 168 projects
contain 179 such files and 438 AnTT files under `proofs`, `specs` and `lemmas`.
The scanner finds 871 function declarations, including six `safe fn`
declarations. The test cross-checks name offsets against simple `fn NAME`
headers outside embedded proofs, comments and strings.

**150 of 168 projects** pass the strict snapshot and project input checks.
This count measures whether Sidefang can assemble the inputs. The original 121
grew to 141 with literal test settings. Nine more now use these
[additional declarations](../trial-dependencies.md#supported-build-inputs).

| Declaration | Newly accepted projects |
| --- | --- |
| `exports_files` | `allowing`, `cells`, `counter`, `importing`, `triples/marks` |
| `visibility` | `feeding/sinks` and its consumer `feeding/app` |
| `rattle_test` or `errors_test` beside the crate | `by_hand/scan`, `linear` |

Separately, all nine returned `verified` in a fresh `sidefang verify` run
per project on macOS with the pinned Linux toolchain in Docker. This checks
each crate's compiler-selected obligations under dependency contracts. It
does not cover the test targets, their inputs, or an executable verdict.

### Why 18 projects still stop

The census checks each refusal by project and error class. The JSON
`unsupported` entries give the root, category and first diagnostic. The
following groups explain which semantics would be needed to check each one.

| Projects | Missing support |
| --- | --- |
| `assembly/avx512`, `assembly/avx512_copies`, `assembly/avx512_instructions`, `assembly/floats` | Processor-specific proof selection, with two crate targets in three packages |
| `assuming`, `assuming/numbers` | Foreign libraries or conditional axioms |
| `bare`, `boxes`, `chosen` | A dependency on `bump` or `arena` uses [a specific type depth for contracts](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/bazel/proofs.bzl#L146-L148) |
| `cp`, `reports`, `quadratic/solve` | Computed test arguments, extra crate targets or generated inputs |
| `destructors/chain`, `destructors/late`, `orders/scalars` | The BUILD target explicitly disables proofs |
| `noting` | Cross-crate constant evaluation and dependency type depth |
| `set/tree`, `vec/vec` | The active source is a symlink outside the crate |

### Navigation coverage

Source navigation is measured across all 168 projects, including those refusals.
The denominator counts single-line public declarations under `proofs/` whose type
mentions the declared name with a `-needs` or `-goal` suffix. It comes from the
source text independently of the navigation index.

| Declaration | Found in source | Linked to a function | At least one readable answer | Unique answer locations |
| --- | ---: | ---: | ---: | ---: |
| `-needs` | 209 | 192 | 190 | 764 |
| `-goal` | 44 | 43 | 43 | 43 |

A location must resolve by owner and field name, contain the expected source
text and resolve back to the same field at its start. A named goal has one
location. A record can have several. This checks consistency of source links,
without establishing that every compiler obligation has a field or that any
answer was accepted.

The JSON `gaps` list includes 15 closure or async bodies, two derived `Drop`
implementations and the type-level `Stack-is_parametric` goal without a function
owner. Two functions have owners but no unique literal answer record. `divide`
uses two pattern equations and `impl-Scale-for-u8-shrink` delegates to a helper.
The test also checks five specific links, including the implicit-argument
equations in `cancel` and `separate/b`. Reading a field containing `!` identifies
its spelling, leaving the original operation inside a macro expansion unresolved.

## Repeat the census

Use a clean, full checkout of the pinned upstream revision and the installed
Sidefang dependencies. Run from the Sidefang root.

```sh
npm run build
RATTLE_ROOT="$HOME/projects/rattle" node dist/tools/link-census.js > dist/link-census.json
node -p "require('./dist/link-census.json').summary"
```

The command fails on a different upstream HEAD, modified tracked inputs,
extra source files, changed counts or broken reference links. Review changed
counts and refusals before updating expectations for a new pin.

To repeat the nine separate checks, configure the [driver and goal
toolchain](../guide.md#compiler-goals) with the same pin. Then run the
following from the Sidefang root.

```sh
export SIDEFANG_WORKSPACE="$RATTLE_ROOT/rattle"
for project in allowing cells counter importing triples/marks feeding/sinks feeding/app by_hand/scan linear; do
  node dist/cli.js verify --crate "$SIDEFANG_WORKSPACE/tests/programs/$project" || exit 1
done
```
