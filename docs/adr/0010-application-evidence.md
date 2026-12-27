# 0010 · Ask the checker about one term, and keep its answer apart from the theorem

**Status** Proposed

**Date** 2026-12-27

**Tracking** [Elaborated types for search and tactics](https://github.com/Maokami/sidefang/issues/31) · [Candidate evidence](0004-candidate-evidence.md)

## Context

A writer tries `rw p ?rest` at a hole of a proof with other open holes. The theorem command fails, as it must. Its text can place a type error at the candidate, but it cannot say that a term fits or what a tactic left to prove. [ADR 0004](0004-candidate-evidence.md) therefore calls silence inconclusive and asks for a versioned checker report before saying more.

AnTT already has such an answer. The contents of `{! e !}` are elaborated against the hole they stand in, and the module report keeps the verdict, the refusal, whatever stayed unchecked and the goals inside. Rattle's facade turns that report into diagnostics and drops the rest.

## Decision

Offer an observation only when `SIDEFANG_APPLICATION_BUILD` names a private build made with [the observer](../../research/application/README.md). `:RattleTry` still runs the fresh theorem command first. If that command answers without accepting the crate, Sidefang repeats the trial on the same snapshot with the term as a probe and reads one report. It uses the generated modules, the selected function and the current dependencies.

The report must name the expected module, the digest of the exact submitted text and the same byte range. Its declaration is the one whose hole the scope checker read there. A report's own declaration range covers only the name and cannot establish that.

| Checker report | What the editor says |
| --- | --- |
| Every branch judged the finished term and rejected none | The term fits its hole |
| The same, with goals inside the term | The goals observed there, without the word *fits* |
| At least one branch refuses | Refused, with the expected and found types |
| No judgment, an unchecked blank, a waiting comparison, a hidden, cut or unreachable goal, another error in the declaration, or several branches with later goals | Undecided, with the reason |
| Another text, module, range or schema | No observation |

A tactic step is the whole submitted term: the goal at the hole, the checker's response, and the goals inside it once accepted. The list of tactic calls in a module cannot supply goals and is not used. Intermediate goals of `a ∙ rw p b`, solver assignments, retries and discarded alternatives are not reported.

Names come from the scope checker's own reading. One item is an identity. Several constructors sharing a spelling stay a set, because the elaborator chooses later and the observer does not see that choice.

An observation never offers an edit, changes a verification sign or enters a cache. Only the theorem command does what it did before. Without the build, search and preview behave as they did.

We rejected inferring fit from a missing diagnostic, a second unifier in Sidefang, and AnTT's editor session. The last would check the proof outside the environment that Rattle generates.

## Consequences

An unfinished or tactic term becomes useful before the rest of a proof is complete. It costs another fresh trial after a failed preview. The observer is unproved code in a separate compiler, needs its own standard contracts and is bound to one upstream commit by a manifest. The manifest detects accidental changes and does not authenticate a binary.

Revisit when upstream exposes module reports from the theorem command, or records a link from each later goal to its branch.

## Validation

[One corpus](../../research/application/Corpus.antt) runs both in a plain AnTT project and among the generated modules of a crate. It covers conversion, opacity, implicit arguments, shadowing, shared constructors, private names, unfinished neighbors and tactics. `direct` beside a field that cannot check must stay undecided. `ap _ p` must stay undecided although the checker does not reject it. [Decoder tests](../../test/application.test.ts) withhold a result for each open case and compare the source digest with one computed independently.
