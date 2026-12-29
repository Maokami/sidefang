# 0013 · Keep a synchronized trial worker across rapid edits

**Status** Proposed

**Date** 2026-12-29

**Tracking** [#62](https://github.com/Maokami/sidefang/issues/62) · [Held trial](0011-held-trial.md) · [Checker lifetime](0006-checker-lifetime.md)

## Context

A second keystroke can arrive while the optional AnTT worker is checking the first. Discarding the whole process makes the next keystroke pay for a fresh compiler invocation and worker startup. Sending another request immediately could assign the first diagnostic to the second edit. The worker protocol permits one outstanding request.

## Decision

The [server](../../server.ts) marks a superseded text edit when invalidating the [snapshot](../../goals.ts). The old snapshot loses publication rights immediately. For a warm request only, the [worker adapter](../../heldTrial.ts) gives the outstanding reply up to 250 ms to finish. This allowance leaves most of the one-second target for the latest edit and exceeds the [measured warm p95](../research/incremental-checking.md#edits-through-a-held-trial) on both fixtures. The normal deadline also stays in force.

Read and discard that reply before releasing the serial queue. Check the sequence, source digest, diagnostic, byte range and selected hole line even for a discarded reply. A missing or invalid frame retires the process. Recheck the new request against all the eligibility rules in [ADR 0011](0011-held-trial.md). A different input outside the supported edit still requires a fresh trial.

Explicit cancellation of a running check and shutdown start retirement immediately. A caller waiting for startup can leave immediately. Startup keeps its own deadline. Ordinary checks, including verification, receive the abort immediately.

## Consequences

The grace period bounds extra waiting for a frame. Process cleanup, cold fallback and worker startup can each take longer. Discarded replies count toward the 64-report limit. The worker remains opt-in and only produces hole diagnostics.

## Validation

[Process tests](../../test/heldTrial.test.ts) split a reply across an edit, report a different hole, stall the worker and stop it during cleanup. [Queue tests](../../test/goals.test.ts) supersede an explicit theorem check.

The live check requires the [pinned worker](../../research/worker/README.md) with `RATTLE_ROOT`, `PROOFLINE_TOOLCHAIN` and `SIDEFANG_WORKER_BUILD` set.

```sh
npm run build
node dist/tools/bench-held.js --burst
```

The [benchmark](../../tools/bench-held.ts) observes the worker input write before sending the next edit over LSP. Each project runs 30 pairs on one worker. Only the latest version may publish a hole, and its diagnostic and returned issues must match the corresponding ordinary control. Report cold and startup samples separately.

### Local run on December 29

The pinned Rattle build `3237c1496` ran on macOS 26.2 (arm64), Node 26 and Docker 29.2.1 (linux/amd64). Each worker answered through request 62 with zero stale publications. Each sample measures the interval from sending the latest change to receiving the versioned hole diagnostic. The p95 is sample 29 of 30 after sorting.

| Project | Cold trial (s) | First edit with startup (s) | Latest edit median / p95 / max (ms) | Worker peak (KiB) |
| --- | ---: | ---: | ---: | ---: |
| vec/app | 10.88 | 27.44 | 69.735 / 89.48 / 156.08 | 1,007,112 |
| separate/c | 15.43 | 39.55 | 48.56 / 54.62 / 62.14 | 1,011,656 |

These samples alternate two binders in one open assignment per fixture. They cover supersession on one compiler revision. Broader edit classes and comparisons across revisions remain open in [#37](https://github.com/Maokami/sidefang/issues/37).
