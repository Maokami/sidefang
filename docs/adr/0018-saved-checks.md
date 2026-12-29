# 0018 · Share a saved proof workflow across agent hosts

**Status** Accepted

**Date** 2026-12-30

**Tracking** [Saved checks and clients](https://github.com/Maokami/sidefang/milestone/11) · [#92](https://github.com/Maokami/sidefang/issues/92) · [#93](https://github.com/Maokami/sidefang/issues/93) · [#94](https://github.com/Maokami/sidefang/issues/94) · [#95](https://github.com/Maokami/sidefang/issues/95)

## Context

An agent working on a proof needs to find a target without a cursor, inspect the obligations, try an expression, then verify the actual saved change. A developer in an editor can be looking at a newer unsaved answer. The two clients must name their inputs and agree on the meaning of each result.

The [tooling study](../research/tooling-architecture.md) and the earlier Lean client analysis informed our request ownership and cancellation rules. We repeated the REA inspection on compiled Sidefang JavaScript. At `ac80d75` the CLI and saved sessions each referenced `Workbench` and `ProofGoals`. In the new build the CLI and MCP both reference `SavedQueries` and its `inventory`, `query` and `check` operations. The shared session owns both checker objects. We confirmed the paths in TypeScript. Static property references cannot establish request ordering, compiler behavior or the safety of an edit.

## Decision

Extend the saved-input interface in [0012](0012-proof-clients.md) and supersede the query-only constraint of [0014](0014-saved-query-sessions.md). Preserve the bounded session and the [editor apply decision](0015-candidate-authorization.md).

```text
Neovim buffers ── LSP ────────────────────────┐
                                               ├─ Workbench + Rattle evidence policy
CLI ────────┐                                  │          │
            ├─ SavedQueries (one saved crate) ─┘          ├─ trial, optional held worker
MCP stdio ──┘                                             └─ fresh temporary or saved theorem
```

1. Print client configuration for a known crate. Keep installation, credentials, model selection, edit approvals and worktree ownership in the host. Offer the same local protocol to agent development environments (ADEs). Default to inventory and queries. Make expensive checks a server launch option.
2. Check current inputs before dispatch and publication. Require a current session token on both MCP checks. Refuse overlap, retire on cancellation or an in-flight change and omit the token on response 64. A new session cannot reuse another session's token.
3. Rotate the token for every observed edit. Between calls a change in one existing proof module can retain a compatible worker. Recheck the installation, target, dependencies and exact worker eligibility. Retire for changes to `Impls`, `Invariants` or other inputs. The [grouped trial](0017-grouped-trials.md) remains an optional private build. Multiline candidates and crate verification run fresh.
4. Attribute a rejection only from complete diagnostics overlapping the temporary replacement. Restrict saved candidate syntax to reduce edits that escape the enclosing answer. This is a textual preview. The checker can establish that a temporary crate passed, without proving that only the intended AST or assumptions changed. Review the diff and verify after saving. [0004](0004-candidate-evidence.md) still applies.

## Alternatives and boundaries

A full VS Code extension would need editor-owned overlays, versioned links, cancellation, presentation and an apply flow. Start with [agent host support](../agent-hosts.md). Add a thin LSP client when users need unsaved feedback in a second editor and can exercise those paths. Keep Neovim as the interactive reference. A standalone ADE would duplicate host worktree, approval and session management.

A useful next experiment is a base-to-head review of changed claims, assumptions and disappeared obligations on identical compiler inputs. Require real operation identities and call out unknown matches. A session token cannot serve as a reproducible receipt. Avoid parallel candidates in one temporary crate because another candidate can change the meaning of a failure.

## Validation

Run `npm test` and the pinned `node dist/test/agentLive.js`. Check discovery, candidate rejection, multiline temporary success, byte preservation, stale-token refusal and fresh crate verification. For the private worker, run `node dist/test/savedEditsLive.js` on both fixtures. Require identical fresh diagnostics and advancing worker ordinals across compatible edits. Measure cold and warm steps separately.

Reproduce the static inspection after `npm run build`. The baseline used the first four source paths. The expanded run parsed seven modules, leaving 95 other files outside the selection. Use source and live tests for the runtime claims.

```sh
rea analyze-javascript-application dist \
  --source-path savedQueries.js --source-path mcp.js --source-path cli.js --source-path workbench.js \
  --source-path agentConfig.js --source-path savedTerm.js --source-path localTools.js \
  --detail summary --evidence_output /tmp/sidefang-evidence --json
```
