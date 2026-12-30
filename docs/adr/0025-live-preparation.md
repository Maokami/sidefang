# 0025 · Keep dependency builds across successive proof edits

**Status** Accepted

**Date** 2026-12-31

**Tracking** [#125](https://github.com/Maokami/sidefang/issues/125) · Extends [live feedback](0016-live-feedback.md)

## Context

On the [pinned examples](../research/incremental-checking.md#stage-boundaries), building the local dependency contracts takes seconds. During a cold check, editing the answer can discard a partial build. The next request repeats that work. Preparing every project on open would start a compiler even when the reader never asks for a trial.

## Decision

Keep the first request as a single ordinary trial. During a cold remaining-goals check, [stage the dependency export](../../trialSession.ts) only if it arrives in full before an edit. The pinned adapter emits the ordered interface and contract files after all dependency steps succeed and before starting the application theorem. Check the installation and nested logic inputs at both ends of the export. Keep at most one staged set for the interrupted panel and root, with a 17 MiB transport limit and 12 MiB decoded limit. Discard all goals, diagnostics and late bytes from the cancelled check. Cursor-only cache lookups cannot initiate work.

When the next active request is a live edit for the same panel and attached project, recheck the staged set against the current dependency sources, build graph, crate, installation and logic inputs. A match avoids a second build. Otherwise queue a separate [dependency preparation](../../test/prepare.test.ts) ahead of the current trial. The preparation reads only the saved dependencies and the graph. It can finish across further edits to the active answer. Only a complete, validated export enters the existing in-memory bundle. A changed dependency or installation prevents stale reuse. Each superseded trial loses publication rights. An explicit verification or candidate check that interrupts preparation runs once the cancelled work has cleaned up, ahead of queued panel refreshes. It rebuilds fresh inputs.

## Consequences

Observing a cold export adds two installation scans even if no edit follows. An edit before the last artifact can still cost an extra Docker invocation. The ordinary trial remains available if preparation is busy or unsuccessful. An edit arriving before cancellation cleanup completes can miss the opportunity. A warm hit, a project without local dependencies, and an uninterrupted first request avoid the extra invocation. This decision changes scheduling only. The private worker still builds its own dependencies.

## Validation

Run the [correction test](../../test/live_correction.lua) in a fresh Neovim process for each fixture with the pinned toolchain and the matching workspace. Disable the optional worker and omit explicit preparation.

```sh
unset SIDEFANG_WORKER_BUILD SIDEFANG_LIVE_PREPARE
for crate in vec/app separate/c; do
  SIDEFANG_LIVE_STARTUP=1 SIDEFANG_LIVE_CRATE="$crate" \
    nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/live_correction.lua'
done
```

The test starts a trial with a transient field name, types again after 1.2 seconds and enters the final field error 2.8 seconds later. It requires pending calls at both edits, rejects transient diagnostics and checks that restoring the saved text clears the error. Compare full diagnostic digests across revisions. The error row reports time in milliseconds from the initial request (`ms`) and the final edit (`latestMs`). Neither includes the subsequent correction.
