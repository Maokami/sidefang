# 0024 · Keep the selected hole separate from its enclosing answer

**Status** Accepted

**Date** 2026-12-30

**Tracking** [#130](https://github.com/Maokami/sidefang/issues/130) · [#135](https://github.com/Maokami/sidefang/issues/135)

## Context

In `returns = λ known. sym (?probe)`, the hole needs an equality in the reverse direction from the answer. The diagnostic can name the binder without expanding the record fields needed to construct a term. Using the enclosing claim as the local goal can suggest a proof in the wrong direction.

## Decision

Use the diagnostic at one reported hole for the local goal. Let the [shared search](../../suggestions.ts) read additional fields only from the same attached answer in the same revision. An editor menu consumes matching cached facts. A saved [query](../../savedQueries.ts) may explicitly request the generated context. Preserve the original template and argument reasons.

The [Rattle predicate](../../engine/src/main.rt) permits a separate filled preview if there are one or two blanks, the supplied count matches, and there is one choice. The host supplies these counts. Keep the result as source evidence. Only an explicit check can report a temporary outcome. A new verification must evaluate the actual saved crate.

## Consequences

An editor with a cold cache can show fewer choices than a saved query. The saved query can incur two compiler trials. Inferring facts directly from a binder name would be faster but could silently combine different goals. A typed per-hole checker context could eventually replace the bounded source match.

## Validation

[Scope tests](../../test/suggestions.test.ts) withhold a composition for two matching fields, hidden imports or a different answer. The [Neovim rehearsal](../../test/compose_live.lua) checks a selected composition without modifying the file. The [saved experiment](../research/lemma-search.md) checks the independent receipt path.
