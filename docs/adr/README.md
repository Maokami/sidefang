# Architecture decisions

A decision record explains a choice future maintainers will need to understand. [The roadmap](../roadmap.md) links the work that implements these decisions. [The design notes](../design.md) describe the running system.

| Record | Status | Decision |
| --- | --- | --- |
| [0001](0001-evidence.md) | Accepted | Keep source, trial and theorem evidence separate |
| [0002](0002-analysis-boundaries.md) | Accepted | Put reusable analysis in Rattle and state its proof boundary in AnTT |
| [0003](0003-build-inputs.md) | Accepted | Preserve verified compiler inputs and pin the backend by commit |
| [0004](0004-candidate-evidence.md) | Accepted | Attribute candidate diagnostics without inferring local acceptance |
| [0005](0005-structured-report.md) | Accepted | Keep formatted observations separate from compiler-origin reports |
| [0006](0006-checker-lifetime.md) | Accepted | Keep proof checks fresh across edits and compiler replacements |
| [0007](0007-field-evidence.md) | Accepted | Attribute dependencies to source occurrences, group reads or printed field terms |
| [0008](0008-origin-producer.md) | Accepted | Inspect a generator observation in a separate, opt-in trial |
| [0009](0009-name-identities.md) | Accepted | Use resolved identities for navigation and rename previews |
| [0010](0010-application-evidence.md) | Accepted | Ask the checker about one term, and keep its answer apart from the theorem |
| [0011](0011-held-trial.md) | Accepted | Recheck a single answer in a retained AnTT trial |
| [0012](0012-proof-clients.md) | Accepted | Share proof queries across editor and command line |
| [0013](0013-superseded-edits.md) | Accepted | Keep a synchronized trial worker across rapid edits |
| [0014](0014-saved-query-sessions.md) | Extended by [0018](0018-saved-checks.md) | Reuse saved proof queries in one local client |
| [0015](0015-candidate-authorization.md) | Accepted | Require an explicit request before returning a proof edit |
| [0016](0016-live-feedback.md) | Accepted | Refresh a visible trial after an edit |
| [0017](0017-grouped-trials.md) | Accepted | Check open answers as one diagnostic set |
| [0018](0018-saved-checks.md) | Accepted | Share saved proof checks across agent hosts |
| [0019](0019-shared-review.md) | Accepted | Separate saved comparisons, proposed edits and replayed checks |
| [0020](0020-proof-review.md) | Accepted | Share proposal text and recheck before editing a live proof |
| [0021](0021-review-evidence.md) | Accepted | Bind a proof review to the intended saved inputs across clients |
| [0022](0022-function-tasks.md) | Accepted | Review one engine function against a fixed base |
| [0023](0023-declaration-tasks.md) | Accepted | Keep the AnTT statement fixed when assigning its proof |
| [0024](0024-hole-suggestions.md) | Accepted | Keep the selected hole separate from its enclosing answer |
| [0025](0025-live-preparation.md) | Accepted | Keep dependency builds across successive proof edits |

## When a record helps

Write one for a change that affects trust, the compiler protocol, state ownership, cache validity or another decision that would be expensive to reverse. Small interface refinements usually fit in the issue and PR.

1. Copy the [template](template.md) into the next free four-digit filename. Explain the problem with a concrete case, the options, the selected trade-off and how to test it. Link the issue and relevant source.
2. Start with **Proposed**. Review the decision alongside the experiment or implementation. Mark it **Accepted** in the merge that adopts it, or **Rejected** with the reason. Update this index in the same PR.
3. Correct factual errors in place. To change an accepted decision, write a new record, link both directions and mark the original **Superseded by** the new number. Preserve the original rationale.

A decision can be accepted before every implementation step ships. Use the issue and release notes to check availability.
