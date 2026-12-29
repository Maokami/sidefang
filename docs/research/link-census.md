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

**141 of 168 projects** pass the strict snapshot and project input checks, up
from 121 after recognizing [literal test settings](../trial-dependencies.md#supported-build-inputs).
This means Sidefang can assemble the requested inputs. Whether the proof succeeds
remains a separate question. The other 27 have unsupported BUILD rules, loads or
settings, or a symlink in the active crate. Each refusal is listed in `unsupported`
in the JSON output.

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
