# Inspecting Rattle Foundation reports

[Foundation issue 820](https://github.com/rattle-foundation/rattle/issues/820) proposes a way to find the source of an obligation even after it has an answer. [PR 975](https://github.com/rattle-foundation/rattle/pull/975) extends a different format, the output of `cargo rattle prove --message-format json`. [Sidefang's import functions](../foundation.ts) keep those sources separate. They read data supplied by the caller, launch no compiler and issue no Sidefang theorem verdict.

| Question | Obligation sketch, format 1 | Prove JSONL, version 1 |
| --- | --- | --- |
| Which goals are here? | All reported entries, answered or open | Open goals the compiler printed, potentially truncated |
| Where? | File byte offsets and optional cursor targets | One-based display locations with an explicit precision when available |
| What was checked? | `answered` only indicates that an answer was supplied | The producer's run verdict and optional list of covered functions |
| Is this the current input? | Check the named source bytes before selecting | Unknown. An imported stream does not establish freshness |

The [CLI commands](cli.md#importing-a-report) read these reports without starting a compiler. The [upstream implementer](https://github.com/rattle-foundation/rattle/issues/820#issuecomment-8167980322) plans to consolidate the agreed shape before coding. Test the first compiler sample against the same source bytes and both operation corpora before enabling any automatic origin provider.

## Selecting an obligation

The [handwritten example](https://github.com/rattle-foundation/rattle/issues/820) and [follow-up agreement](https://github.com/rattle-foundation/rattle/issues/820#issuecomment-8133413948) are the design inputs. The report is still a draft. No compiler-produced fixture or on-wire digest field was available for this integration. Keep the producer's digest separate until its encoding and file identity are specified.

```ts
const report = parseFoundationObligations(json);
const selection = selectFoundationGoals(report, 'src/main.rt', sourceBytes, 1119, producerSha256);
```

Use raw UTF-8 bytes for that exact file. The SHA-256 argument must come from the producer for that file, independently of the current editor buffer. Recomputing both digests from today's buffer would silently allow obsolete offsets. A digest match only ties offsets to file content. It says nothing about the current dependencies, checker or proof state.

- Ranges include the start byte and exclude the end. Convert an LSP cursor to bytes first. Keep line endings and any leading BOM. An invalid boundary or malformed report raises an error.
- An absent digest returns `missing-digest`. A mismatch returns `stale`. Both yield no selections. Unlocated entries remain in the report but cannot provide jumps.
- Select **all** matching `focus` ranges. Otherwise use the smallest enclosing `span` and return every goal sharing it. Crossing ranges without a smallest one return `ambiguous`. A cursor outside all ranges returns `none`.
- Preserve each record's `function`, `goal` and `precision`. A macro can only take the editor to its invocation. Keep separate owners for an async block and its enclosing function.

In [the pinned input](https://github.com/rattle-foundation/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/vec/app/src/main.rt#L47), byte 1116 selects both `sum` obligations by focus. The opening parenthesis at 1119 selects both by span. The semicolon at 1121 selects neither. Prefixing the file with `// é` and a CRLF leaves valid offsets pointing at the wrong token. [Regression tests](../test/foundation.test.ts) exercise this case and repeated calls after a Unicode comment.

## Inspecting a draft in Neovim

With a local Rattle source open, use the optional command below. It takes a report and the independent producer digest for the current file. [Sidefang issue 63](https://github.com/Maokami/sidefang/issues/63) tracks the work toward a live provider.

```vim
:RattleOrigins {report-file} {producer-sha256} [function goal]
```

Omit the last two arguments to inspect all obligations under the cursor. Provide both names, for example `impl-Node-sum sum-smaller`, to locate one reported obligation in that same source file. A duplicate function and field pair is ambiguous across the report, even if only one entry has a location. A missing span or a unique entry for another file cannot produce a jump.

The [editor adapter](../foundationOrigins.ts) derives the relative path from the open document URI. It checks the exact UTF-8 encoding of the current text against the producer digest. A changed buffer, normalized line endings or a stripped BOM can make the result stale. The adapter never silently substitutes bytes from disk. It returns the document version and zero-based UTF-16 ranges for the original span and optional focus. A macro still denotes the invocation. A supplied answer (`answered`) may have come from a tactic and does not establish a proof verdict.

For [the pinned parity tests](../test/foundationOrigins.test.ts), set `RATTLE_ROOT` to the absolute path of the matching Rattle checkout. Run `npm run build` and `node --test dist/test/foundationOrigins.test.js`. Setting only `PROOFLINE_VEC` to the vec/app directory runs the vec/app case alone. Both cases use handwritten reports and independently pinned source digests.

The CLI and editor adapter compare five positions in vec/app and four in [blocks](https://github.com/rattle-foundation/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/blocks/src/main.rt#L27-L33). In blocks the `+` on line 32 lies inside both spans. It selects `overflow_add-result` in `main-closure-1-async-block`. The `async` on line 27 selects `async-block-requires` in `main`. The editor checks the reverse links using the [owner names confirmed upstream](https://github.com/rattle-foundation/rattle/issues/820#issuecomment-8160079418). This tests how Sidefang consumes a draft. The live driver still declines the nested addition without an origin report.

## Reading a proof run

Use `parseFoundationProve(jsonl)` with stdout alone. The adapter projects [the pinned protocol](https://github.com/rattle-foundation/rattle/blob/368f130c57201de9116fcce1f975917e571a53b8/stack/cargo-rattle/PROVE-JSON.md) into `goals`, `diagnostics` and `summary`. Unknown version-1 reasons are skipped. Unsupported versions, inconsistent counts and missing or repeated final records fail the import. The projection retains ordered goal facts and the producer's warning and assumption counts, but omits paste blocks, unfolding suggestions and counterexample details.

A goal with `exact_to: "line"` has an approximate column. A function-only location covers less precise evidence. Older version-1 records can lack precision or coverage fields. Treat missing precision as unknown. Treat unlisted functions as unknown even with `checked_may_lack` absent. The presence of a function in `checked` says nothing about the strength of its contract. Consult `assumed`, `taken`, `axioms` and warning counts before interpreting the result.

The [recorded proved and refused streams](https://github.com/rattle-foundation/rattle/tree/368f130c57201de9116fcce1f975917e571a53b8/stack/cargo-rattle/tests/fixtures/prove-json) came from Preview 4. A reported success has `freshness: "unknown"` even when it lists checked functions. Run Sidefang's own explicit verification to check the open crate, as described in [the evidence policy](adr/0001-evidence.md).
