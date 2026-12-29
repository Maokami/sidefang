# 0015 · Require an explicit request before returning a proof edit

**Status** Accepted

**Date** 2026-12-29

**Tracking** [#66](https://github.com/Maokami/sidefang/issues/66) · [#67](https://github.com/Maokami/sidefang/issues/67) · [Candidate evidence](0004-candidate-evidence.md)

## Context

A normal preview can succeed. If it also returns a replacement edit, an editor bug or delayed callback could apply it after the user moved to a different hole. An unrelated failure can also prevent the checker from reaching the candidate.

## Decision

`proofline/try` accepts `apply: true` only on an explicit check-and-apply request. Neovim sets this for `:RattleTry!`. Each request substitutes one expression at one reported hole and runs a fresh check. There is no operation to redeem a previous preview.

- The server binds an attempt to a crate initialization, strict input revision, positive proof-file ordinal, exact document, hole, and term. A newer attempt supersedes the previous one in that server. The server rechecks the inputs after asynchronous work. A cancelled or superseded request cannot deliver an edit.
- [Rattle](../../engine/src/main.rt) compares the live and issued identifiers, requires an attached success and an explicit application, and returns a single authorization decision. [AnTT](../../engine/specs/Lib.antt) specifies the decision and rules out a preview-only edit and an older revision. Owner zero stays reserved for a crate verdict.
- A passing attached preview returns `passed: true` without an edit. Even a client that requests application must check for an actual edit. The [Neovim client](../../lua/sidefang/try.lua) rechecks its request, client, window, buffer, cursor, attached buffer versions, range, original text and replacement. Only the unsaved buffer changes.
- The crate verdict remains a separate [evidence decision](0001-evidence.md). The host must issue identifiers correctly, preserve inputs, run the checker and honor cancellation. Neither the file system nor the TypeScript, Lua and Wasm implementations are proved by the Rattle source theorem.

## Consequences

Rechecking costs time but removes stored edit capabilities and a cache invalidation path. A server and plugin from different releases can still show a status message. They must agree on the edit contract for application. The [lifecycle model](../../research/candidate-policy/README.md) also describes historical phases. The production decision covers authorization and the pre-existing separate theorem rule, without persisting a copy of the entire model.

## Validation

Run `npm test` for the decision table and Wasm behavior. Rebuild the native and Wasm engines with `tools/build-engine.sh` for parity. The headless Neovim suites `try`, `revisions` and `answers` cover cancellation, undo, changes outside the buffer, a pinned panel, real preview success without an edit and fresh explicit application. The last suite requires the pinned checker.
