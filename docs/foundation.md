# Inspecting Rattle Foundation reports

[Foundation issue 820](https://github.com/rattle-foundation/rattle/issues/820) proposes a way to find the source of an obligation even after it has an answer. [PR 975](https://github.com/rattle-foundation/rattle/pull/975) extends a different format, the output of `cargo rattle prove --message-format json`. [Sidefang's import functions](../foundation.ts) keep those sources separate. They read data supplied by the caller, launch no compiler and issue no Sidefang theorem verdict.

| Question | Obligation sketch, format 1 | Prove JSONL, version 1 |
| --- | --- | --- |
| Which goals are here? | All reported entries, answered or open | Open goals the compiler printed, potentially truncated |
| Where? | File byte offsets and optional cursor targets | One-based display locations with an explicit precision when available |
| What was checked? | `answered` only indicates that an answer was supplied | The producer's run verdict and optional list of covered functions |
| Is this the current input? | Check the named source bytes before selecting | Unknown. An imported stream does not establish freshness |

The [CLI commands](cli.md#importing-a-report) read these reports without starting a compiler. The [implementation summary](https://github.com/rattle-foundation/rattle/issues/820#issuecomment-8187337652) and [maintainer reply](https://github.com/rattle-foundation/rattle/issues/820#issuecomment-8187427289) agree on file hashes, a crate name and function-level precision. The examples here remain handwritten. Test the first compiler sample against the same source bytes and both operation corpora before enabling any automatic origin provider.

## Selecting an obligation

The [handwritten example](https://github.com/rattle-foundation/rattle/issues/820) and [follow-up agreement](https://github.com/rattle-foundation/rattle/issues/820#issuecomment-8133413948) are the design inputs. The updated draft carries one top-level `crate` and a `files` list with the exact path and a SHA-256 hex digest for each source. The CLI and Neovim check a supplied crate name against the literal active BUILD target. Unknown or conflicting targets stop the import. They never open paths supplied in the report.

A minimal handwritten example for [blocks](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/blocks/src/main.rt#L23-L26) follows.

```json
{
  "format": 1,
  "crate": "blocks",
  "files": [
    {"file": "src/main.rt", "sha256": "f7f2334d925428108b1b2fd65d908643886cc96379fa842d1aa9af486daab8a5"}
  ],
  "obligations": [
    {"function": "main", "goal": "returns", "precision": "function", "answered": true,
     "span": {"file": "src/main.rt", "start": 630, "end": 645}}
  ]
}
```

The head `fn main() -> u8` occupies bytes [630, 645). It selects `returns` at byte 635. Byte 645 is outside, and byte 682 in the body selects nothing. If the producer identifies the specific postcondition, [650, 675) selects just that clause. The client uses the supplied span, so producers must omit unrelated body statements. The [tests](../test/foundationOrigins.test.ts) cover these alternatives and the nested async owner.

```ts
const report = parseFoundationObligations(json);
const selection = selectFoundationGoals(report, 'src/main.rt', sourceBytes, 1119);
```

Use raw UTF-8 bytes for that exact file. For legacy reports without a file list, pass a separate producer digest as the fifth argument. An explicit digest cannot override a manifest or supply an entry missing from it. Recomputing both digests from today's buffer would silently allow obsolete offsets. A digest match only ties offsets to file content. It says nothing about the current dependencies, checker or proof state.

- Ranges include the start byte and exclude the end. Convert an LSP cursor to bytes first. Keep line endings and any leading BOM. An invalid boundary or malformed report raises an error.
- An absent digest returns `missing-digest`. A mismatch returns `stale`. Both yield no selections. Unlocated entries remain in the report but cannot provide jumps.
- Select **all** matching `focus` ranges. Otherwise use the smallest enclosing `span` and return every goal sharing it. Crossing ranges without a smallest one return `ambiguous`. A cursor outside all ranges returns `none`.
- Preserve each record's `function`, `goal` and `precision`. A macro can only take the editor to its invocation. Keep separate owners for an async block and its enclosing function.

In [the pinned input](https://github.com/rattle-foundation/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/vec/app/src/main.rt#L47), byte 1116 selects both `sum` obligations by focus. The opening parenthesis at 1119 selects both by span. The semicolon at 1121 selects neither. Prefixing the file with `// é` and a CRLF leaves valid offsets pointing at the wrong token. [Regression tests](../test/foundation.test.ts) exercise this case and repeated calls after a Unicode comment.

## Inspecting a draft in Neovim

With a local Rattle source open, use the optional command below. A report with an embedded file digest needs only its path. [Sidefang issue 63](https://github.com/Maokami/sidefang/issues/63) tracks the work toward a live provider.

```vim
:RattleOrigins {report-file} [producer-sha256] [function goal]
```

Omit the last two arguments to inspect all obligations under the cursor. Provide both names, for example `impl-Node-sum sum-smaller`, to locate one reported obligation in that same source file. A duplicate function and field pair is ambiguous across the report, even if only one entry has a location. A missing span or a unique entry for another file cannot produce a jump.

The [editor adapter](../foundationOrigins.ts) derives the relative path from the open document URI. It checks the exact UTF-8 encoding of the current text against the producer digest. A changed buffer, normalized line endings or a stripped BOM can make the result stale. The adapter never silently substitutes bytes from disk. It returns the document version and zero-based UTF-16 ranges for the original span and optional focus. A macro still denotes the invocation. A supplied answer (`answered`) may have come from a tactic and does not establish a proof verdict.

For [the pinned parity tests](../test/foundationOrigins.test.ts), set `RATTLE_ROOT` to the absolute path of the matching Rattle checkout. Run `npm run build` and `node --test dist/test/foundationOrigins.test.js`. Setting only `PROOFLINE_VEC` to the vec/app directory runs the vec/app case alone. Both cases use handwritten reports and independently pinned source digests.

The CLI and editor adapter compare five positions in vec/app and four in [blocks](https://github.com/rattle-foundation/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/blocks/src/main.rt#L27-L33). In blocks the `+` on line 32 lies inside both spans. It selects `overflow_add-result` in `main-closure-1-async-block`. The `async` on line 27 selects `async-block-requires` in `main`. The editor checks the reverse links using the [owner names confirmed upstream](https://github.com/rattle-foundation/rattle/issues/820#issuecomment-8160079418). This tests how Sidefang consumes a draft. The live driver still declines the nested addition without an origin report.

## Comparing a producer with both operation corpora

The [offline comparison tool](../tools/report-origins.ts) checks [19 v1 labels](research/operation-links.md) and [11 v2 labels](research/operation-links-v2.md) separately. **The supplied tests use handwritten reports.** A compiler-generated sample and a review of the differences are still needed for [#63](https://github.com/Maokami/sidefang/issues/63). Automatic selection stays off.

1. Use the [reference checkout](https://github.com/rattle-foundation/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56) for the input programs. Record the exact producer commit separately. Save each raw format 1 report in a trusted directory as `PROGRAM.json`. Use `vec/app`, `separate/a`, `macros`, [`probe`](../test/corpus/operation-links-v1), `local`, `blocks` or `cancel`. Keep the slash in names like `vec/app.json`.
2. Write `manifest.json` in that directory as shown below, with one entry per report. Replace the placeholders with the producer's full lowercase Git SHA and the SHA-256 of the **report file bytes**. Each report must also name its crate and the SHA-256 of the **source file bytes** in `files`. Use `handwritten` for both producer arguments when testing a manual sample. The producer ID is a caller assertion. Record where each original report came from.
3. Run the tool from a Sidefang checkout. Missing programs appear as `unreported`. A digest mismatch, conflicting crate, unsupported input or a retained link after an edit stops the comparison with exit code 2.

```json
{
  "version": 1,
  "producer": "<40 hex digits>",
  "reports": [{"program": "blocks", "sha256": "<64 hex digits>"}]
}
```

```sh
npm run build
export RATTLE_ROOT=/path/to/reference-checkout
node --test dist/test/reportOrigins.test.js
node dist/tools/report-origins.js /path/to/reports "$PRODUCER_COMMIT" > comparison.json
```

Inspect `corpora` and the rows under `results`. Each row records the selected keys at the cursor and the reverse lookup for one owner and goal. The tool repeats both lookups after inserting a Unicode comment and CRLF in memory. Both must return `stale` with no links. For v2 it also checks the pinned corpus digest over sources, specs, lemmas and proofs.

A `matched` row requires the exact operation span, focus token and complete expected selection, including goals that share a focus. The labels measure these particular cursor positions. A span-only match inside a multiline call or a function-level `returns` can be useful even when it misses that strict criterion. Examine coarse, ambiguous and unknown rows alongside the raw ranges. The nested `blocks` reference uses the handwritten async owner where the ordinary client declines a link. A successful run means the comparison completed. It establishes neither producer parity nor proof validity.

## Checking a proof while editing

The [Foundation proof server](https://github.com/rattle-foundation/rattle/pull/658) provides hover, definitions and diagnostics for handwritten proofs. It needs a **matching Linux compiler and proof kit** with `--antt-lsp`. Preview 4 and a standalone AnTT installation lack the generated crate context. See the [upstream setup and limitations](https://github.com/rattle-foundation/rattle/blob/8678c364afbace73d228b4a33c83af240708dfe7/stack/cargo-rattle/README.md#L445-L479). If the package uses URL dependencies, run `cargo rattle build` once first. Pass the same `--target-dir` to both commands if you set one.

### Opt in for a trusted package

By default Sidefang starts no Foundation process. In your **personal Neovim configuration**, map the real directory containing `Rattle.json` to the crate directory and an explicit argument list. Substitute your absolute paths. Opening a matching proof will execute this command in that package, so only enable packages and tools you trust.

```lua
vim.g.sidefang_foundation_lsp = {
  ['/home/me/operations'] = {
    ['.'] = { '/home/me/.cargo/bin/cargo', 'rattle', 'antt-lsp' },
  },
  ['/home/me/workspace'] = {
    ['crates/app'] = { '/home/me/.cargo/bin/cargo', 'rattle', 'antt-lsp', '--crate', 'app' },
  },
}
```

Open a saved `proofs/Lib.antt` under the configured crate. Use `K` for hover, `:lua vim.lsp.buf.definition()` for a definition with a source location, and `:RattleInfo` for checker messages on the current line, including hole goals when supplied. The upstream worker checks the open text against **saved imports** and regenerates context after saves. Allow up to 90 seconds for generation by default. For a larger crate append `'--startup-timeout', '300'` to the argument list.

- A nearer or equal `BUILD`, `BUILD.bazel` or `antt-project.json` keeps its existing route. Sidefang still uses [live trials](guide.md#edit-a-proof-with-live-feedback) in the pinned Rattle checkout. No command is inferred from a manifest. A configured package with a missing crate entry, invalid command, linked proof or manifest, or unsupported `ForTests` or `Impls` proof gets a warning and symbols only.
- [The current worker](https://github.com/rattle-foundation/rattle/blob/8678c364afbace73d228b4a33c83af240708dfe7/antt/crates/antt-lsp/src/server.rs#L792-L799) omits the document version. Sidefang marks these diagnostics **unversioned** in the panel. It clears displayed diagnostics on edits and rejects mismatched versions when supplied. A delayed unversioned message can still describe older text.
- These diagnostics never authorize candidate edits, establish a crate theorem or provide automatic origins for issue 820. Use `cargo rattle prove` separately for the saved package.

The [headless test](../test/foundation_lsp.lua) uses a mock stdio server. It covers routing, Infoview and diagnostic freshness. Running upstream generation with a matching Linux proof kit remains a separate integration check.

## Reading a proof run

Use `parseFoundationProve(jsonl)` with stdout alone. The adapter projects [the pinned protocol](https://github.com/rattle-foundation/rattle/blob/368f130c57201de9116fcce1f975917e571a53b8/stack/cargo-rattle/PROVE-JSON.md) into `goals`, `diagnostics` and `summary`. Unknown version-1 reasons are skipped. Unsupported versions, inconsistent counts and missing or repeated final records fail the import. The projection retains ordered goal facts and the producer's warning and assumption counts, but omits paste blocks, unfolding suggestions and counterexample details.

A goal with `exact_to: "line"` has an approximate column. A function-only location covers less precise evidence. Older version-1 records can lack precision or coverage fields. Treat missing precision as unknown. Treat unlisted functions as unknown even with `checked_may_lack` absent. The presence of a function in `checked` says nothing about the strength of its contract. Consult `assumed`, `taken`, `axioms` and warning counts before interpreting the result.

The [recorded proved and refused streams](https://github.com/rattle-foundation/rattle/tree/368f130c57201de9116fcce1f975917e571a53b8/stack/cargo-rattle/tests/fixtures/prove-json) came from Preview 4. A reported success has `freshness: "unknown"` even when it lists checked functions. Run Sidefang's own explicit verification to check the open crate, as described in [the evidence policy](adr/0001-evidence.md).
