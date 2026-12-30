# 0021 · Bind a proof review to the intended saved inputs across clients

**Status** Accepted

**Date** 2026-12-30

**Tracking** [Shared review](https://github.com/Maokami/sidefang/issues/113) · [Helper search](https://github.com/Maokami/sidefang/issues/114) · [PR summaries](https://github.com/Maokami/sidefang/issues/115) · [Agent tasks](https://github.com/Maokami/sidefang/issues/116)

## Context

An agent drafts an answer on one checkout. The author has the same proof open with unsaved edits. While the author is reviewing the answer, a dependency changes. A successful trial on the earlier checkout gives the author no verdict on the new saved crate. A changed contract can also make a previously difficult proof trivial.

## Decision

Keep calls local and bind each observation to its inputs. Extend [0020](0020-proof-review.md) at the transition from editor to disk.

- A [task](../agent-tasks.md) identifies a source hole and bounds the number of proposals checked together, parallelism and time for one invocation. The recipient supplies the trusted root. The input digest detects mismatches. It does not authenticate a person or enforce a global budget. A returned result can contribute only names and expressions to a review.
- [Helper search](../research/lemma-search.md) ranks source hints using the goal and available bindings. Names, shape and argument matches are heuristic. A user chooses whether to check any proposed expression.
- A reviewed `proofline/try` response contains [`sidefang.review.v1`](../../reviewState.ts). It identifies the owner, field, hole, range, revision, selected proposal digest, checker inputs when available, timing and temporary result. VS Code reads a single preview. Neovim compares a list and requests fresh authorization before editing. For an attached, unambiguous target the server predicts a saved input manifest by replacing the selected hole in the editor snapshot. The prediction grants no verification status.
- On application, Neovim retires all previews. The author saves the files. For `sidefang/review` verification, the server requires the saved files to agree with the open sources and the predicted manifest. A new [saved query](0018-saved-checks.md) checks the crate under its dependency contracts. A successful receipt can constrain another fresh run. Only the new answer supplies its verdict. A receipt from an agent cannot select a file or authorize a change.
- Base comparisons always use two saved directories. The editor and [PR summary](../pr-review.md) share an ordered diff of contract clause digests. Both disclose unknown coverage. Source differences do not determine whether a theorem holds.

## Consequences

An [AnTT contract](../../engine/specs/Lib.antt) specifies which combinations of revision, scope and checker matches are sufficient. A [Rattle rule](../../engine/src/main.rt) decides from these three booleans. Another rule ranks hints. Neither rule establishes that the host parsed a signature correctly, computed the right digest, delivered an edit or ran the expected process. Tests cover those boundaries separately.

Checking again costs time and requires a configured local checker. A formatter changing saved bytes can retire an otherwise valid review. Keep the normal CLI and editor verification commands available. A shared background process would need its own revision and permission model.

## Validation

- [Review lifecycle](../../test/review.lua) exercises a changed proposal file, a competing disk write, cancellation, peer buffers and mismatched receipts.
- [Saved checks](../../test/proofReview.test.ts) exercise stale sources, tool changes, scope changes, independent replay and late contract changes beyond the display limit.
- [End-to-end test](../../test/reviewSession.ts) moves a task through offline submission, manual selection simulated in Neovim, a temporary copy, a saved theorem and a second check of that theorem.
- [PR tests](../../test/prReview.test.ts) and [agent tests](../../test/agentTask.test.ts) exercise separate Git objects and untrusted exchange files.
