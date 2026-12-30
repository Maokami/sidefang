# Sidefang roadmap

Start at a Rattle operation. Read its contract and the obligation the compiler generated. Inspect the AnTT answer or begin a missing one, then check the result without losing the implementation.

[Live roadmap and progress](https://github.com/Maokami/sidefang/issues/13) · [Milestones](https://github.com/Maokami/sidefang/milestones) · [Decisions](adr/README.md) · [Releases](https://github.com/Maokami/sidefang/releases)

## Current work

[Time to verified change](https://github.com/Maokami/sidefang/issues/124) follows one edit through diagnosis, correction, review, saved verification and independent replay. Include tool startup, failed attempts and human help. Keep every stale result out of the current view.

- [First use](https://github.com/Maokami/sidefang/milestone/15) starts with a [local setup check](first-check.md). Reproduce a first proof on macOS and Linux. Test compiler compatibility in parallel. Keep VS Code distribution behind the onboarding checks.
- [Measured changes](https://github.com/Maokami/sidefang/milestone/16) cover editor feedback, an [interactive paired pilot](../research/agent-bench/engine-pilot.md) and a protected Rattle function body.
- [Proof repair](https://github.com/Maokami/sidefang/milestone/17) extends to AnTT declarations, lemma arguments and repairing a proof after its contract changes.

## Foundations and milestones

[The first matched restoration experiment](../research/agent-bench/study.md) tested whether supplied facts help a solver answer one hole. [Saved edit measurements](research/saved-startup.md) track how long the first diagnostic and later checks take. Both are part of [the self-development cycle](https://github.com/Maokami/sidefang/issues/106).

| Milestone | Work and acceptance criteria |
| --- | --- |
| [Can Sidefang help build itself?](https://github.com/Maokami/sidefang/milestone/13) | [Use Sidefang on the engine](self-development.md), review proposed proofs in Neovim, measure startup and [evaluate agents on controlled tasks](../research/agent-bench/README.md). |
| [Across editors and pull requests](https://github.com/Maokami/sidefang/milestone/14) | [Review a saved proof](self-development.md#review-proposals-in-neovim), [find helpers](research/lemma-search.md), [hand a task to an agent](agent-tasks.md) and [compare PRs](pr-review.md). |
| [Installation and compiler support](https://github.com/Maokami/sidefang/milestone/15) | Check clean installations, VS Code distribution and compatibility with official compiler releases. |
| [Shared proof review](https://github.com/Maokami/sidefang/milestone/12) | [Inspect goals in VS Code](vscode.md), [review saved changes](proof-review.md), [compare proposals](cli.md#compare-proposals-for-one-hole), preview a label repair and replay a fresh check. |
| [Saved proof checks](https://github.com/Maokami/sidefang/milestone/11) | [Discover saved answers, try a multiline candidate and verify after review](mcp.md). Connect [VS Code and Claude Code](agent-hosts.md) without changing editor settings. |
| [Live proof feedback](https://github.com/Maokami/sidefang/milestone/9) | [Follow edits in Neovim](guide.md#edit-a-proof-with-live-feedback), keep current hole diagnostics during startup, import [function and contract ranges](foundation.md), and account for unsupported project inputs. |
| [Proof accuracy and editor feedback](https://github.com/Maokami/sidefang/milestone/8) | Match operations conservatively, distinguish absent checks from rejection, retire cancelled candidates, measure [upstream coverage](research/link-census.md) and [browse proof work across files](guide.md#browse-a-crate-and-compare-edits). |
| [Proof clients and responsive editing](https://github.com/Maokami/sidefang/milestone/6) | [CLI](https://github.com/Maokami/sidefang/issues/61), [overlapping edits](https://github.com/Maokami/sidefang/issues/62), [Foundation origins](https://github.com/Maokami/sidefang/issues/63), [cursor latency](https://github.com/Maokami/sidefang/issues/64) and [operation corpus](https://github.com/Maokami/sidefang/issues/68) |
| [Agent sessions and proof review](https://github.com/Maokami/sidefang/milestone/7) | [Read-only agent sessions](https://github.com/Maokami/sidefang/issues/65), [candidate review](https://github.com/Maokami/sidefang/issues/66) and [checked state transitions](https://github.com/Maokami/sidefang/issues/67) |

The [retained checker gate](https://github.com/Maokami/sidefang/issues/37) stays separate. Inspect [startup timings and ordinary controls](research/saved-startup.md). It needs independent replay on a second compatible compiler revision. A [draft import](foundation.md) also cannot settle live parity with the [upstream report](https://github.com/rattle-foundation/rattle/issues/820). The engine uses [checked edit authorization](adr/0015-candidate-authorization.md). The [full candidate lifecycle](../research/candidate-policy/README.md) remains a separate checked model.

## Release sequence

Versions below are targets. Each linked issue owns its acceptance criteria, dependencies and current state. The [v0.5.0 walkthrough](https://github.com/Maokami/sidefang/blob/v0.5.0/docs/neovim.ko.md) is the starting point.

## P0 · [v0.6.0 · Proof Workbench](https://github.com/Maokami/sidefang/milestone/1)

At `vec/app/src/main.rt:47`, select the addition and find its answer without reading a long list of facts. Remove that answer in an unsaved buffer and begin another one.

- [Identify the selected goal and its written evidence](https://github.com/Maokami/sidefang/issues/14) even when several goals share one line.
- [Open an absent answer](https://github.com/Maokami/sidefang/issues/15) and preview an unsaved draft where the destination is unique.
- [Expand a dependency branch](https://github.com/Maokami/sidefang/issues/16) from the addition through a helper to the invariant.
- [Distinguish compiler, trial and theorem results](https://github.com/Maokami/sidefang/issues/17) as the source changes.
- [Restore compiler downloads and reproducible builds](https://github.com/Maokami/sidefang/issues/35) after the original distribution became unavailable.

## P1 · [v0.7.0 · Interactive proof editing](https://github.com/Maokami/sidefang/milestone/2)

Work on one unfinished field while another is still open. An unrelated failure must not be attributed to the selected term.

- [Navigate holes](https://github.com/Maokami/sidefang/issues/18) and read their expected types.
- [Measure what the pinned checker exposes](https://github.com/Maokami/sidefang/issues/19) before [adding candidate feedback](https://github.com/Maokami/sidefang/issues/20).
- [Suggest declarations in the current scope](https://github.com/Maokami/sidefang/issues/21) and preview applications.
- [Measure edit latency and reuse safe inputs](https://github.com/Maokami/sidefang/issues/22). Compare complete diagnostics under cold, warm and changed inputs.

## P2 · [v0.8.0 · Structured compiler integration](https://github.com/Maokami/sidefang/milestone/3)

Carry a goal from the compiler to the editor with its origin, context and scope intact.

- [Prototype a versioned report](https://github.com/Maokami/sidefang/issues/23) and [measure exact operation links](https://github.com/Maokami/sidefang/issues/24) on a pinned corpus. The [compiler experiment](research/structured-report.md) and [ADR 0005](adr/0005-structured-report.md) describe which origins can be recovered.
- [Check freshness and scope transitions in Rattle and AnTT](https://github.com/Maokami/sidefang/issues/25).
- [Preserve full contexts through replay and comparison](https://github.com/Maokami/sidefang/issues/26), including duplicate and withdrawn facts.
- [Check edited answers in under a second](https://github.com/Maokami/sidefang/issues/37). The [optional worker](adr/0011-held-trial.md) met the [warm edit target](research/incremental-checking.md#edits-through-a-held-trial) for one open expression on both pinned fixtures. Startup is expensive. Keep the ordinary path available and repeat on a second supported upstream revision before closing the gate. [Cursor navigation](research/check-latency.md) is measured separately.

The [second operation corpus](research/operation-links-v2.md) tracks async and repeated expressions separately. The [CLI preview](cli.md) shares proof queries with the editor. The [Foundation adapters](foundation.md) read imported reports offline. Integrating a live origins producer still requires a pinned compiler sample and editor parity tests. See [production criteria](research/tooling-architecture.md#release-criteria-and-execution-order).

## P3 · [v0.9.0 · Semantic proof explorer](https://github.com/Maokami/sidefang/milestone/4)

Trace a change to a contract through the proofs that may depend on it.

- [Investigate what the AnTT environment can export](https://github.com/Maokami/sidefang/issues/27). The [field experiment](research/field-dependencies.md) and [ADR 0007](adr/0007-field-evidence.md) distinguish written inputs, declaration reads and printed terms.
- [Inspect a compiler origin](https://github.com/Maokami/sidefang/issues/42) with the [opt-in producer](research/compiler-origins.md). [ADR 0008](adr/0008-origin-producer.md) keeps its statement ranges separate from the [editor's operation links](research/operation-links.md).
- [Trace an answer](https://github.com/Maokami/sidefang/issues/28) with [`E` in the workbench](guide.md#trace-one-answer). Compare the same helper in two fields and keep unavailable counts distinct from observed zeros.
- [Show why a proof needs another look](https://github.com/Maokami/sidefang/issues/29). [Start from a precondition or invariant](guide.md#revisit-proofs-after-an-edit), inspect the shortest local path and check the crate again.

## P4 · [Compiler coverage and self-verification](https://github.com/Maokami/sidefang/milestone/5)

Extend coverage as upstream interfaces mature. No release date is assigned.

- [Resolve traits, macro expansions and external crates](https://github.com/Maokami/sidefang/issues/30) with matching build inputs. [ADR 0009](adr/0009-name-identities.md) defines when a name can be used in a rename preview.
- [Compare search results with elaborated terms and inspect tactic effects](https://github.com/Maokami/sidefang/issues/31). [ADR 0010](adr/0010-application-evidence.md) explains which observations can be shown at a hole.
- [Develop Sidefang with its own workbench](https://github.com/Maokami/sidefang/issues/32). [Edit a loop invariant in the resolver](self-hosting.md) and review the boundary between the checked Rattle core and its adapters.

## Making changes to the plan

Use the pinned issue to find work and the milestone to see what is left. Link a PR to the smallest issue it completes, record the example and checks at the reviewed commit, and close it on merge. Link partial work with `Refs`. If a constraint changes, record the evidence on the issue, adjust its milestone and prerequisites, and update this page when the intended workflow changes. Use an [ADR](adr/README.md) for durable architecture decisions.

For a preview, verify the merged revision and its artifacts, publish the release and close the milestone after accounting for outstanding work. Keep the roadmap index open.
