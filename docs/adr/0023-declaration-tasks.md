# 0023 · Keep the AnTT statement fixed when assigning its proof

**Status** Accepted

**Date** 2026-12-30

**Tracking** [#129](https://github.com/Maokami/sidefang/issues/129) · [#124](https://github.com/Maokami/sidefang/issues/124)

## Context

An agent working on `trial-no-replay` can make a failing proof easier by changing a premise. A reviewer needs to see exactly which theorem the builder was asked to prove. A general patch could also add an axiom or modify the grader.

## Decision

Reuse the reviewer-controlled Git baseline, fixed toolchain and replay checks from [0022](0022-function-tasks.md). Identify a single engine module and public name, include the literal statement through the equation's equals sign in the assignment, and [parse both bodies](../../declarationBody.ts) with a restricted grammar. Only the proposed expression crosses back to the reviewer. The [reviewer](../../engineTask.ts) computes the diff locally and grades only the exact, unstaged result.

## Consequences

This admits small proofs over the engine's existing helpers. Complex terms, patterns, ambiguous declarations and general module edits require a separate review. The declaration selector enforces an edit boundary. The checker establishes the saved crate verdict under dependency contracts. The reviewer still has to trust the chosen statement, imports, checker, build and local machine. Task files are unsigned.

## Validation

Follow the [walkthrough](../agent-tasks.md#hand-off-one-antt-declaration) or run [the rehearsal](../../research/agent-bench/declaration_task.py) with `--checks`. A concurrent change must make the task stale. A false statement in a separate trusted baseline must fail grading even when the submitted expression fits the grammar.
