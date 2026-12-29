# Proof trial dependency reuse

Generated and remaining trials share one dependency bundle in the running
language server. Each trial still starts a short-lived Docker container and
runs the active crate's theorem step. The separate type-checking driver keeps
its own session. `:RattleVerify` rebuilds every dependency and asks for a fresh
crate theorem under their contracts. This does not verify the dependencies'
proofs or produce an executable verdict.

The workspace reader follows literal local BUILD labels in declaration order,
visiting each dependency before its consumers. It records each crate's direct
edges separately. In a graph `c → b → a`, the compiler receives the pinned
library and `b` when compiling `c`. The file `b.contracts.below` carries
transitive contract information. The runner rejects computed dependency lists
and unsupported proof settings such as custom features, sources and axioms.
It does not evaluate Starlark.

On a miss the sandbox exports only the expected `.rti`, `.contracts` and
`.contracts.below` files through stdout. Bundles larger than 12 MiB are skipped.
On a hit these files join the read-only input snapshot. No writable host mount
or shared disk cache is needed. The key includes the ordered local graph, saved
dependency contents, crate name and pinned toolchain identity. Active source,
answer and spec edits still rerun the active theorem step. Installing a new
compiler, reader or theorem arguments changes the identity. Keep the pinned
release immutable while the server runs. File metadata and the release manifest
identify the installation without rehashing all installed logic on each edit.

## Reproduce

Use the pinned upstream checkout at `3237c1496`, a running Docker engine with
the `linux/amd64` Debian bookworm-slim image, and the installed goal reader.
The benchmark copies two fixtures to a temporary workspace and edits only
those copies.

```sh
npm run build
RATTLE_ROOT="$HOME/projects/rattle" \
PROOFLINE_TOOLCHAIN="${XDG_DATA_HOME:-$HOME/.local/share}/rattle-lsp/toolchains/3237c1496" \
  node dist/test/trialBenchmark.js
```

The first three rows exercise a cold trial, an app-only edit and a dependency
edit. The benchmark checks the same four full goal records at line 47 of
`vec/app`, requires a cache hit only on the second request, then verifies both
`vec/app` and `separate/c` from scratch. Timings include Docker startup and
vary with host load and filesystem caches.

## Supported BUILD inputs

Inside an absolute `PROOFLINE_WORKSPACE`, each participating package must have
one literal crate rule in `BUILD.bazel` or `BUILD`. Libraries use `rattle_library`
with `src/lib.rt`. An active binary uses `rattle_binary` or `program_test`
with `src/main.rt`. The optional upstream `load` may import that rule from
`//bazel:rules.bzl` or, for `program_test`, `//tests:defs.bzl`. Sidefang
reads the expected rule names without loading or checking macro definitions.

Use a double-quoted crate identifier for `name`, an optional literal `deps`
list of local labels such as `"//examples/lib"`, and, if specified, the
canonical `root` for the rule. The [pinned `program_test` macro](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/defs.bzl#L117-L155)
consumes these additional settings separately from the main binary's proof inputs.
Sidefang accepts a literal subset and never runs the tests or reads their data.

- A nonnegative integer for `status` and booleans for `interpret`, `optimize_too` and `loopback`.
- Simple double-quoted strings for `input`, `output` and `signal`.
- Lists of these strings for `arguments` and `ulimits`, or a dictionary of
  double-quoted word keys to these strings for `variables`. Escapes are unsupported.

The reader consumes at most 64 complete calls. It accepts the following
declarations alongside the crate because they do not supply theorem inputs.

- One `exports_files` before the crate can list simple filenames such as
  `"variants.sh"`. Sidefang never opens or runs these files.
- A literal `visibility` list on the crate can use `//visibility:public`,
  `//visibility:private` and local package labels ending in `:__pkg__` or
  `:__subpackages__`. Bazel still determines whether another package may build it.
- A library can be followed by [`rattle_test`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/bazel/rules.bzl#L523-L536)
  with `crate = ":NAME"` naming that library. A `program_test` can instead have
  [`errors_test`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/defs.bzl#L185-L219)
  declarations with local `.rt` and `.stderr` filenames and an optional literal
  dependency list. Each companion requires its own name and an import alongside
  the primary rule. An optional test size is allowed. These tests and their
  dependencies stay outside the crate's proof snapshot.

Unknown attributes, alternate roots, multiple crate targets, computed expressions
and missing BUILD files stop the request. The pinned library contracts are
always available. See the [project census](research/link-census.md) for the
remaining restrictions in the upstream examples.

Outside the configured workspace, or when it is unset, a detached snapshot
uses just the active crate's conventional entry point and the pinned library.
Its result describes that snapshot alone. It does not establish that a
project's BUILD target, custom settings or dependencies were checked.
