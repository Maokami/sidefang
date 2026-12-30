# 0019 · Separate saved comparisons, proposed edits and replayed checks

**Status** Accepted

**Date** 2026-12-30

**Tracking** [Shared proof review](https://github.com/Maokami/sidefang/milestone/12) · [Saved checks](0018-saved-checks.md) · [Tooling review](../research/tooling-architecture.md)

## Problem

A reviewer sees a green check on a new commit. A contributor could have weakened an `ensures` clause. An agent may have checked a temporary replacement for a hole while the editor still contains another answer. The reviewer needs three independent questions answered. What changed? What did a proposed term establish? What can I reproduce from saved files?

## Decision

- The [VS Code client](../../editors/vscode) asks the existing server for goals at a document position and retires old requests. Neovim and VS Code may see editor overlays. Saved clients must read their own snapshots. They cannot borrow an editor verdict.
- [Review](../../proofReview.ts) compares two manifests and bounded source inventories. It preserves unknowns, including ambiguous fields. Only an explicit, separate head verification supplies a crate verdict. This avoids treating a textual diff as proof that an old claim still holds.
- [Candidates](../../proofCandidates.ts) checks independent substitutions for one hole, with at most two sessions. [Repair](../../contractRepair.ts) considers only a single named precondition rename and a limited set of projections. Neither writes files. A fresh saved check follows any human edit.
- [Receipts](../../receipt.ts) constrain a new run by input identity. The [Rattle policy](../../engine/src/main.rt) admits a record only for a matching, fresh crate verdict in a checking state. [AnTT](../../engine/specs/Lib.antt) specifies the transition. Host code supplies observations and input identities. File reads, the compiler, the OS and the host remain trusted.

## Alternatives and consequences

Trusting exported success JSON would let a copied or edited report bypass the checker. Rerunning costs time but avoids issuing transferable trust. A general proof rewriter would require stronger name and scope information than the source index supplies. Direct, checked proposals leave ambiguous cases to a person. The [producer comparison](../foundation.md#comparing-a-producer-with-both-operation-corpora) can evaluate new compiler data without silently changing operation selection.

## Checks

Exercise changed inputs, failed or temporary verdicts, duplicate owners and stale batches in the [review tests](../../test/proofReview.test.ts). Compare the engine against the [parity oracle](../../tools/parity.ts). Use [live trials](../../test/cliLive.ts) to reject a bad term, accept a good one, rerun a saved verification, refuse an edited snapshot and preview a repair without writing to the original.
