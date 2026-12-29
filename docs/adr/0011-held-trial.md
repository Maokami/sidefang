# 0011 · Hold one AnTT answer module for trial diagnostics

**Status** Accepted · Extended by [0017](0017-grouped-trials.md) for grouped diagnostics and concurrent startup. [ADR 0013](0013-superseded-edits.md) revisits cancellation on text edits.

**Date** 2026-12-27

**Tracking** [Edit latency](https://github.com/Maokami/sidefang/issues/37) · [Checker lifetime](0006-checker-lifetime.md)

## Context

In `Nodes.antt`, changing the binder of `overflow_add-total` from `known` to `prior` leaves the byte range of `?target` unchanged. The type and the available assumptions change. Replaying the previous diagnostic at that range gives a plausible but incorrect result.

The [phase probe](../research/incremental-checking.md) found that starting a theorem check and loading its inputs exceed the one-second budget even with a warm dependency bundle. The standalone AnTT IDE lacks the Rattle project's generated modules, mounted interfaces and resolver.

## Decision

Offer a separate, opt-in [trial worker](../../research/worker/README.md) for a single authored proof. Start it in a private, read-only snapshot. Rebuild dependencies and run the ordinary selected trial. Keep its resolver and checker inputs only when the trial yields a single located hole in the requested answer. Check that answer again using AnTT's named-module session. The first session report must agree with the ordinary trial before any reply leaves the worker.

The session retains the imported environment. For every edit it gives the checker a new text and releases the previous text's result. Use the same placement, error formatting and input integrity checks as the facade. Bind a reply to its request number, source digest and UTF-8 range. Return one diagnostic. Keep generated goals, application checks and explicit verification on their existing paths.

Rattle trials without records export only an [empty library](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/proving/prover/src/theorem.rt#L661-L669). Accept that particular export and retain its interface settings. Refuse a general interface-producing build. Check the module's declaration names and statuses against the initial report before sending a diagnostic.

Restrict reuse to a flat expression ending in a hole, in the same assignment with the same terminator. An opening block comment could hide an export on another line. Rattle also selects generated declarations from hyphenated words in the source, even when the words occur in a comment. Both the host and the checker exclude those edits.

A change to another line, source, module graph, dependency, target, installation or checker profile needs a new cold check. Retire the worker on cancellation, expiry, a bad reply or any uncertainty. Never reuse a request after losing its place in the stream. Follow [ADR 0006](0006-checker-lifetime.md) for the fresh fallback and all claims of verification.

## Consequences

A cold trial pays for the whole invocation plus the initial comparison and a private process. The warm path is bounded to 64 reports. A filled hole, a new error elsewhere or an unsupported edit can still take the full time. No protocol message expresses proof success. The pinned release remains independently usable.

## Validation

Compare the full CLI diagnostics, including context and UTF-8 locations, on `vec/app` and `separate/c`. Move the hole, use a multibyte binder, change an earlier declaration, edit a dependency and replace the toolchain at the same path. Supersede a running request and check that its result never reaches the user. Measure edit to publication on matching LSP versions separately from cold startup. Keep version changes distinct from reinstalling the same release.
