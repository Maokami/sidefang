# 0020 · Recheck a selected proposal in the editor

**Status** Accepted

**Date** 2026-12-30

**Tracking** [Candidate evidence](https://github.com/Maokami/sidefang/issues/107) · [Proof Review](https://github.com/Maokami/sidefang/issues/108)

## Context

An agent can check a saved file while a developer edits the same proof in memory. A saved position or a successful response can refer to different text by the time the developer chooses an answer.

## Decision

Exchange the [CLI proposal array](../cli.md#compare-proposals-for-one-hole), limited to IDs and expressions. The person selects the target. Neovim asks the attached server to check the terms against a single reported hole. Only the editor owns the pending change. Keep both the selected expression and its replacement diff visible.

[The Rattle rule](../../engine/src/main.rt#L191) consumes three flags supplied by the host. A temporary pass requires an attached check, success and no diagnostic at the replacement. Rejection requires an attached failed check with a diagnostic there. Other combinations are inconclusive. Stale requests are discarded separately. A result cannot authorize a later request.

After confirmation, recheck the expression and require [fresh edit authorization](0015-candidate-authorization.md). Before editing, compare inputs, proposal bytes, origin, revision, range, original text and exact replacement. Saved verification remains a separate user action.

## Consequences

Checking sequentially and repeating the selected trial cost time. This avoids trusting imported verdicts or carrying editor capabilities between processes. AnTT constrains the decision on the supplied flags. Diagnostic attribution, file I/O, the editor and transport still need separate tests. Later clients can adopt the same rules. A shared interactive session would require a new design for revision ownership.

## Validation

[Offline tests](../../test/review.lua) cover cancellations, unrelated holes, changed proposals, peer edits and mismatched authorizations. [The live test](../../test/review_live.lua) tries two expressions, rechecks a passing multiline term and confirms the original file stays untouched. [The engine exercise](../self-development.md#what-we-learned-on-the-first-change) includes a deliberately conflicting result.
