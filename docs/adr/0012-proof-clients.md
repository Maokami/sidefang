# 0012 · Share proof queries across editor and command line

**Status** Accepted

**Date** 2026-12-29

**Tracking** [Roadmap](https://github.com/Maokami/sidefang/issues/13) · [Compiler interface](https://github.com/rattle-foundation/rattle/issues/820)

## Context

An editor selection can be wrong even when the reverse jump returns to the same place. In the upstream blocks program the outer async expression encloses an addition. Only the inner proof record supplies the addition's answer. The pinned driver skips coroutine bodies. A second client that parses the editor's text would inherit that mistake and lose the evidence that might reveal it.

## Decision

Use the same bounded file discovery, source index, Workbench, trial scheduler, hole check and evidence rules for LSP and local CLI requests. One editor session owns its overlays and revisions. A CLI invocation owns one disk snapshot, rechecks the inputs before publishing evidence, then closes its workers. CLI results have an explicit version. CLI positions are one-based UTF-16 line and column on input. Location objects retain LSP zero-based UTF-16 coordinates. A goal name has meaning only within its crate, owner and trial. Do not advertise a cross-session goal ID.

1. Source indexing proposes owners and written links. Withhold outer goals at unsupported nested bodies. The UI and CLI must preserve multiple obligations for one call.
2. The typed driver supplies steps, the trial reader supplies goals. Match only unique observations. Batch expensive mappings inside one query. No longer-lived source cache can bypass input checks.
3. A candidate is an in-memory replacement at a freshly reported hole. Never write an edit from a CLI request. An unrelated failure cannot reject the selected term. Only a fresh attached theorem check can report a verified crate, under dependency contracts.
4. Import Foundation reports explicitly and offline. [#975](https://github.com/rattle-foundation/rattle/pull/975) describes provider diagnostics and coverage. [#820](https://github.com/rattle-foundation/rattle/issues/820) is a draft for origins. Compare raw file bytes with an independently supplied producer digest before selecting a location. Neither report can establish current Sidefang verification. Keep unsupported or stale results observable.
5. Keep the one-shot interface stateless. [ADR 0014](0014-saved-query-sessions.md) evaluates reuse inside a separate local MCP process for repeated reads. A separate compiler fork would multiply version, distribution and trust obligations. Re-evaluate native origins once a released producer and test corpus exist.

## Consequences

A CLI process pays cold startup and cannot see unsaved editor buffers. No code from the project is required to select an offline origin. The workbench remains available with the pinned compiler while upstream evolves. Later adapters may improve precision without replacing the checker.

## Validation

Compare pinned CLI and Neovim results for the same operation, verify input changes retire evidence, and exercise an actual candidate on a disposable copy. Preserve the original 19 link checks as a baseline. Independently assert owner, expression and answer in other crates, including a case with a safe refusal. Measure large-file resolution separately from compiler, container and UI latency.
