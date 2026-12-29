# Sidefang architecture review and production criteria

The shortest useful loop is **select an operation → understand the obligation → inspect an answer → try a change → verify the saved crate**. The user may switch between an editor and an agent in the middle. Every step needs a location, evidence source, freshness rule and an honest way to stop. An answer field on disk can be stale, contain a hole or belong to another declaration.

[ADR 0012](../adr/0012-proof-clients.md) is the decision record. This review covers the architecture at [the workbench baseline](https://github.com/Maokami/sidefang/commit/07552e2b871a7a0f282f08dc41a2224f447c1eb5) and the changes in this branch.

## Two inputs, one proof query

```text
  Neovim buffer + changedtick         Agent request + files on disk
       ↓  LSP (server.ts)                  ↓  one-shot CLI (cli.ts)
       └───────────────────┬────────────────┘
                   analysis.ts
          text overlays, files, project, toolchain
                           ↓
               Workbench.query / pair
              ┌────────────┼───────────────┐
        source index   typed driver    proof trial
       .rt ↔ .antt     steps, names    claims, facts, holes
              └────────────┼───────────────┘
          owner → unique observation → possible links
                           ↓
           recheck inputs and scope before display

  try     → hole in this snapshot → temporary theorem run → preview
  verify  → saved or open inputs  → fresh theorem run → scoped verdict
  imports → Foundation report     → offline observations only
```

The CLI reads disk. The editor includes unsaved buffers. The same rules can produce different answers if the inputs differ. Even an identical proof name can occur under multiple owners. Retain all matching obligations on one call. Drop a link if its owner or operation cannot be identified.

## Review by responsibility

| Boundary | What the implementation does | Highest remaining risk and next test |
| --- | --- | --- |
| [Editor](../../nvim.lua), [panel](../../lua/sidefang/info.lua), [progress](../../lua/sidefang/progress.lua) | Separate requests, live and pinned views, buffer versions, source and proof windows, temporary edits and theorem signs. | Pending, stale and current are different. Exercise cancel, buffer close, edit on disk and return to a pin during a long trial. Clear stale signs before a result can be acted on. |
| [Host](../../server.ts), [index](../../analysis.ts), [project](../../workspace.ts) | Maintain LSP overlays and a bounded index, reconstruct literal BUILD dependencies without running Starlark, re-read strict inputs before publishing. Keep unrelated overlays out of the trial graph. | Synchronous I/O competes with typing. Count reads per request. Preserve an authoritative final check of source, BUILD, dependencies and toolchain even when a watcher misses an event. |
| [Parser](../../language.ts), [navigation](../../navigation.ts), [answers](../../proofRefs.ts) | Mask comments, match delimiters and owners, distinguish answer fields from local records in simple let expressions. Withhold a caller's goals inside unsupported nested bodies. | Lexical scopes cannot recover every macro, pattern or elaborated owner. Test one wrong owner, ambiguous duplicate and deliberate refusal alongside each supported form. |
| [Rattle engine](../../engine/src/main.rt), [Wasm host](../../engine/host.ts) | Run matching, evidence transitions, change comparisons and reachability decisions in Rattle. See [exact proof obligations](../self-hosting.md). | The AnTT contracts do not certify host parsing, the emitted Wasm, the checker or screen contents. Preserve native/Wasm comparisons and add properties when moving more decisions into Rattle. |
| [Compiler client](../../compiler.ts), [Rattle driver](../../driver/src/main.rt), [linker](../../operations.ts) | Stream source deltas and typed steps. Decode normalized UTF-8 endpoints in byte order, restore driver order and match unique steps against observed goals. | Precision depends on both producers. A typed call can have many goals or none. An expansion range can denote only the invocation. Test crossing spans, repeated expressions, Unicode and macros separately. |
| [Trials](../../goals.ts), [goal reader](../../goal-reader/src/main.rt), [session](../../trialSession.ts), [optional worker](../../heldTrial.ts) | Distinguish generated, remaining and verification inputs. Share eligible trials, invalidate superseded work, and isolate candidate data. The reader extracts named obligations from compiler output. | Fresh checking dominates edits. Compare warm results to a cold run after every input class changes. Include cancellation, resource limits and worker failure. Never reuse a successful trial as a theorem. |
| [Exploration](../../proofTree.ts), [term trace](../../fieldTrace.ts), [search](../../proofSearch.ts), [revisit](../../revisit.ts) | Show candidate helpers, written references, dependency observations and potentially affected proofs. | A written reference or printed term cannot establish a complete set of necessary premises. Keep evidence labels visible after filtering and when results are empty. |
| [CLI](../cli.md), [Foundation adapters](../foundation.md) | Project shared results into JSON. Import coverage and origins separately. | The draft origin producer is pending. A digest binds bytes of one file. A whole-project verdict also needs the actual dependency and checker inputs. |

## What other implementations teach us

We downloaded pinned source trees and read the following paths. These comparisons describe implementation mechanisms. No competitor build or cross-product speed comparison was performed.

### rust-analyzer · give each request a consistent view

[AnalysisHost](https://github.com/rust-lang/rust-analyzer/blob/7840703b44218e2f35f330868757f40bdd6228cf/crates/ide/src/lib.rs#L166-L212) owns the database and hands out analysis snapshots. An input change can cancel active queries. The [server snapshot](https://github.com/rust-lang/rust-analyzer/blob/7840703b44218e2f35f330868757f40bdd6228cf/crates/rust-analyzer/src/global_state.rs#L566-L609) carries surrounding VFS and settings. A stable syntax tree alone cannot say which workspace an answer belongs to.

In Sidefang the input set includes the effective proofs, dependency contracts, compiler files and the chosen backend. We extracted one index for both clients. A failed strict read retires the previous graph. During a live cursor request an edit counter cheaply detects intervening changes. An authoritative disk comparison still runs at publication. The current graph contains mutable LSP documents, so code must continue checking revisions across awaits. Before sharing it with workers, freeze text and versions at the request boundary and bound the number of retained versions.

### Lean 4 · ask how far the checker got

[Request handling](https://github.com/leanprover/lean4/blob/fc0ac8824f9c85096a6b880df700b027b40b1005/src/Lean/Server/Requests.lean#L176-L233) can wait for a snapshot satisfying a predicate and account for file changes. [Hover](https://github.com/leanprover/lean4/blob/fc0ac8824f9c85096a6b880df700b027b40b1005/src/Lean/Server/FileWorker/RequestHandling.lean#L95-L131) queries by position. In Rattle a function trial can report an obligation without verifying any prefix of the program. A progress rail must distinguish a reported goal, an active request and the scope of a successful theorem. Rendering a green prefix from the last reported line would misstate what the checker established.

The next producer integration should preserve the compiler's owner, half-open span and optional focus separately. The [origins draft](https://github.com/rattle-foundation/rattle/issues/820) supplies a useful shape. Test an answered obligation, a macro and a coroutine against actual producer output before enabling jumps from that provider.

### lean.nvim · protect the view during out-of-order completion

[A pin tracks processing and staleness](https://github.com/Julian/lean.nvim/blob/22a6cf97b18b10c04cff1d1f48c777c12f26cd98/lua/lean/infoview.lua#L1698-L1724). [Refresh checks the tick and live view](https://github.com/Julian/lean.nvim/blob/22a6cf97b18b10c04cff1d1f48c777c12f26cd98/lua/lean/infoview.lua#L1828-L1859). Even an unchanged file can have a different selected operation by the time a response arrives. Sidefang needs both a panel request identity and a source revision. Test the sequence A → B → A with the first A completing last. Keep an old pin readable with a stale label and disable apply until the hole is freshly located.

### TypeScript · order publication and keep positions tied to text

[Session](https://github.com/microsoft/TypeScript/blob/89f33179f4362995cc4a9d523e49493f52127b31/tsc/internal/project/session.go#L101-L150) separates project transitions from immutable snapshots and guards background registration with a snapshot ID. [Position mapping](https://github.com/microsoft/TypeScript/blob/89f33179f4362995cc4a9d523e49493f52127b31/tsc/internal/project/snapshot.go#L217-L234) uses the snapshot file. In Sidefang a compiler byte offset, a Foundation byte offset and a displayed column refer to different representations. The typed driver sees normalized newlines. Imported offsets use raw bytes including CRLF and BOM. Editor ranges use UTF-16. Avoid sharing offset caches across these representations. Sidefang now builds one endpoint map and one proof-field lookup per query, so a proof-only edit cannot inherit a previous answer location.

## Release criteria and execution order

1. **Prevent false links and false success.** Run [v1](operation-links.md) and [v2](operation-links-v2.md) separately. Require zero known wrong operations. Count exact, line-only and deliberately declined cases separately. Check that unsupported targets, sibling overlays, repeated fields and incomplete checker reports cannot yield a verified crate. Compare a real temporary rejection, temporary success and restored theorem in [the CLI test](../../test/cliLive.ts).
2. **Measure the loop users feel.** Track driver cold start, cached cursor movement, edit to first current diagnostic and explicit verification separately. [Cursor replay](workbench-latency.md) isolates linking with 250 operations. Use a working p95 budget of 10 ms for that replay and 50 ms for a warm local LSP response, measured on the same machine over at least 30 samples. Record the distribution, revision, versions and memory before setting a CI time threshold. CI should enforce correctness independently of shared-runner speed.
3. **Make edits fast without weakening freshness.** The [existing experiment](incremental-checking.md) reports multi-second fresh diagnostics on the stock path. [Issue 37](https://github.com/Maokami/sidefang/issues/37) targets a one-second p95. Profile proof edit, declaration edit, BUILD edit and dependency edit separately. Keep the retained checker opt-in pending agreement with cold checking, bounded memory and cancellation tests. A replay benchmark cannot close this issue.
4. **Adopt compiler origins by capability.** Capture #820 when a real fixture exists. Pin producer version and input identity. Compare it with Sidefang across both corpora and unedited/edited Neovim sessions. Withhold ambiguous, stale and unsupported jumps. [#975](https://github.com/rattle-foundation/rattle/pull/975) supplies proof-run coverage in a separate format.
5. **Earn a persistent agent interface.** First collect local timings for repeated CLI calls and prove a need for shared state. A future daemon or MCP endpoint needs a session identifier, explicit snapshot token, bounded eviction, cancellation and a preview-only default. Keep edits in the reviewing client. Re-run full verification after applying them.

A release candidate should record the pinned source, compiler and driver versions, test counts and skips, platform, known declines, raw timings and an editor smoke test. Retain the previous release until its replacement passes the same corpus. A regression in evidence handling blocks release regardless of speed.
