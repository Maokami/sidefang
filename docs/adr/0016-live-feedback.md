# 0016 · Refresh a visible trial after an edit

**Status** Accepted

**Date** 2026-12-29

**Tracking** [#79](https://github.com/Maokami/sidefang/issues/79) · [#80](https://github.com/Maokami/sidefang/issues/80) · [#83](https://github.com/Maokami/sidefang/issues/83)

## Context

A user replaces an AnTT answer with a hole and keeps typing. The panel must retire the old evidence immediately. Running a fresh compiler on each cursor movement can take seconds and delay the only answer the user still needs.

## Decision

- [Neovim](../../lua/sidefang/live.lua) follows a visible unpinned trial. It retires stale links, coalesces changes, flushes attached buffers and requests remaining goals. Cursor motion in remaining mode can join or read current work. It cannot initiate a cold trial.
- For [#125](https://github.com/Maokami/sidefang/issues/125), [panel requests](../../goals.ts) start the optional worker only after the ordinary check reports eligible holes. Explicit panel refreshes and edits both use ordinary checks while the worker starts. Non-panel requests can still overlap startup with the first check and choose whether to wait on the next edit. Eligibility remains narrow. A ready worker shortens the delay before dispatch, without promising that it can handle the next edit.
- `:RattlePrepare` explicitly requests a [private bundle](../../trialSession.ts) of interfaces and contracts for saved local dependencies. Nothing runs on attachment. The checker receives only the dependency sources and build graph. It stops before the active crate theorem. App edits can continue. A request during another check returns busy. A panel can wait in the same queue for preparation to finish. Verification and candidate checks cancel preparation and rebuild from fresh inputs. The optional worker still builds its own dependencies.
- Keep up to eight function reports for one input revision. A conflict cannot authorize an edit. Local diagnostics, [candidate authorization](0015-candidate-authorization.md) and a fresh [crate theorem](0001-evidence.md) have separate meanings. Neither an empty trial nor an imported origin grants a verdict.

## Consequences

Cold checks still cost seconds. Retention costs memory and needs a matching experimental build. Disable automatic edits with `vim.g.sidefang_live_feedback = false`. A user can still request an explicit trial. Saved-file clients and the editor share the same evidence rules but have separate lifetimes.

## Validation

Run `npm test` and headless Neovim with `test/live_feedback.lua` and `test/holes.lua` for invalidation, split changes, navigation and stale replies. With the [pinned worker](../../research/worker/README.md), run `node dist/tools/bench-held.js --live` for startup and fallback. Use `test/live_edits.lua` to measure from an edit event to matching diagnostics and panel text. Report warm samples separately from startup. Run both `test/live_edits.lua` and `test/live_correction.lua` in new sessions with and without `SIDEFANG_LIVE_PREPARE=1`. Include the preparation time separately and in end-to-end totals. The first request after preparation still runs a fresh trial.
