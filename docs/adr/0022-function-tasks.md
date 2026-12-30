# 0022 · Review one engine function against a fixed base

**Status** Accepted

**Date** 2026-12-30

**Tracking** [#128](https://github.com/Maokami/sidefang/issues/128) · [#124](https://github.com/Maokami/sidefang/issues/124)

## Context

A builder changing `admit_trial` could accidentally weaken the condition on which its own solution is judged. The proof-hole task in [0021](0021-review-evidence.md) cannot express a Rattle implementation change. Accepting arbitrary diffs would require interpreting paths, file modes, proof options and changes to the grader.

## Decision

The reviewer keeps the original assignment, a trusted installation and an isolated Git checkout. The builder receives a copy of the assignment and returns the interior of one function as data. It has no write access to the reviewer's inputs. Digests detect mismatches. They provide no authentication.

1. [Read the baseline](../../functionBase.ts) from Git blobs, pin the commit and tree and compare the index, file modes and working bytes. Require the single-source Sidefang engine. Pin its dependency inputs, the expected theorem toolchain and the local reviewer identity.
2. [Select a unique function](../../functionBody.ts) with a totality attribute, scalar signature and explicit postcondition. Admit only a small grammar of expressions, branches and returns. Require the original and replacement to fit. Keep the braces, signature and every byte outside them fixed.
3. [Render a patch](../../functionTask.ts) locally. The reviewer decides whether to apply it. Grade only the exact saved result with an unchanged index. Recheck identities around verification and replay the resulting receipt in a new workspace reconstructed from the pinned blobs and proposed body.
4. Report a crate theorem under dependency contracts only after both checks succeed. A proposal, patch or failed replay cannot authorize a verdict. Keep [the delivery build](../../.github/workflows/engine.yml) responsible for executable tests and Wasm parity.

## Consequences

The builder needs no checker. Each successful grade costs two checks. The reviewer needs a trusted local environment, including Git, Node and installed packages. Generated output directories stay outside the source comparison. The reviewer must keep them private. A hostile local process racing filesystem reads is outside this model.

The first version excludes additional source files, methods, macros, attributes inside bodies and arbitrary expressions. Expand it only with compiler-backed ownership and new negative tests. A proof declaration requires its own boundary.

## Validation

Run `npm test` for ambiguity, boundary escapes, altered inputs and stale submissions. Run [the two-checkout exercise](../../research/agent-bench/function_task.py) with `--checks`. An unrelated newline invalidates the proposal, the wrong body fails without a receipt and only the corrected body verifies and replays.
