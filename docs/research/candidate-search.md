# Candidate search in a small AnTT project

[Issue 31](https://github.com/Maokami/sidefang/issues/31) starts with a comparison of written signatures and concrete applications. In this fixture the exact conclusion query misses three declarations that AnTT can use. It also finds a private helper that the caller cannot name. The same spelling can pass or fail when only the caller's scope changes.

## Reproduce

Run from the Sidefang root with the lockfile dependencies installed. Source-only mode uses the [production search](../../proofSearch.ts) and requires no checker.

```sh
npm run build
node dist/test/searchCorpus.js --source-only
export RATTLE_ROOT=/absolute/path/to/rattle
export ANTT_BIN=/absolute/path/to/antt
node dist/test/searchCorpus.js
```

The [runner](../../test/searchCorpus.ts) requires upstream checkout HEAD `3237c1496bb7566637d2bacf51c67d8c984d4e56`. The reference run used the existing macOS debug AnTT binary with SHA-256 `01e3830c52094092c6f1fa0f4815a4cfb3581b1a9713cb1b4263164bfb56ae9e`. For another trusted build from this pin, pass its independently recorded digest as `ANTT_SHA256`. The runner checks executable bytes before and after the batch. A checkout and a digest alone cannot establish build provenance.

The [Node matrix](../../.github/workflows/ci.yml) runs the source-only assertions on every change. When the search fixture or its implementation changes, [engine CI](../../.github/workflows/engine.yml) also runs the checker comparison using the digest of the binary built from the pinned checkout. The digest check detects a change during the batch.

Each run prints JSON. `catalog` lists all hits with one-based declaration lines, the exact target source, and the two same-name lookup results. Query order matches the `queries` array. The checker section gives the original goal and context for each scope, then candidate strings, source hashes, module verdicts, declaration reads and diagnostic byte ranges. It is null in source-only mode.

## What changed in the checker

[The fixture](../../research/search/Lib.antt) has no imports, axioms or native extensions. Its record field `selected` needs `Box on on`. Each candidate replaces only `?candidate` in a private module copy. The four scopes are original, opening `sealed` in the target body, shadowing `direct` with a local `Bit`, and breaking the adjacent `neighbor` field. Each has the same expected type at the hole, confirmed by `antt report --no-cache`.

The three columns below record whether the relevant **declaration** appears under `conclusion:` with the indicated pattern. They concern signatures before application. Search strips leading arrows, treats each underscore independently and requires repeated pattern variables to match identical written subtrees.

| Application and scope | `Box on on` | `Box ?x ?x` | `Box _ _` | Full module result |
| --- | --- | --- | --- | --- |
| `direct` | yes | yes | yes | Accepted |
| `converted` with `abbrev alias` | no | no | yes | Accepted |
| `opaque` | no | no | yes | Type mismatch |
| `opaque` with `unfolding sealed` | no | no | yes | Accepted |
| `implicit on` | no | yes | yes | Accepted |
| `implicit {x = off} on` | no | yes | yes | Type mismatch |
| `different` | no | no | yes | Type mismatch |
| `Left.shared` | yes | yes | yes | Accepted |
| `Right.shared` | no | no | no | Type mismatch |
| Bare `shared` | Left only | Left only | Left only | Scope error |
| `Left.hidden` | yes | yes | yes | Scope error |
| `direct` under a local binder of that name | yes | yes | yes | Type mismatch |
| `direct` beside an invalid field | yes | yes | yes | Type mismatch at `neighbor` only |

The index also finds the `selected` field itself. Name lookup for `Right.shared` returns both declarations because it uses the final component. The qualified applications test two homonyms in distinct modules. They do not exercise every form of overload resolution.

**19 fresh reports** cover four holes, thirteen replacements and two controls. Five replacements passed with the target admitted and kernel-checked. Five produced a type mismatch at the candidate and two a scope error there. The remaining replacement produced only the neighbor error. The runner checks each error's exact field span. It then puts `{! direct !}` and `{! different !}` beside the broken neighbor. Both report `probe-not-judged` with a null probe. Silence at the candidate cannot establish local fit.

This comparison observes whole-module results for a standalone AnTT fixture. It does not measure normalization steps, solver assignments, tactic effects or application in generated Rattle modules. It grants no editor action. [ADR 0004](../adr/0004-candidate-evidence.md) still governs candidate previews.

## The checker's answer for one term

The whole-module comparison above cannot separate a term from its neighbors. An [opt-in observer](../../research/application/README.md) asks AnTT about the term alone, by putting it between `{!` and `!}` at the hole and keeping the report that Rattle's facade drops. [A second corpus](../../research/application/Corpus.antt) asks 28 questions at eleven holes. Its modules `Left` and `Right` are files of their own, because Rattle refuses a named module written inside another file. Both export `shared`, at `ℕ` and at `Bool`. The table gives the ones where search and checker differ, or where one of them has nothing to say.

| Term and hole | Search for the hole's exact conclusion | Checker |
| --- | --- | --- |
| `converted`, through `abbrev alias` | not found | Fits |
| `implicit on` | not found | Fits |
| `opaque`, then with `unfolding sealed` | not found | Refused, then fits |
| `Left.shared` and `Right.shared` for `ℕ` | `Left` only | Fits, then refused |
| The same two for `Bool` | `Right` only | Refused, then fits |
| `Left.hidden` and bare `shared` for `ℕ` | found | Refused in scope |
| `direct` under a binder of that name | found | Refused, and the name is a local |
| `direct` beside `?neighbor` | found | Fits |
| `direct` beside a field with a type error | found | Undecided, the checker judges nothing there |
| `on` for a hole of type `Bit` | found | Fits, though the scope checker still lists `Bit.on` and `Switch.on` |
| `held`, a constructor of `Switch` | not applicable | Refused |
| `implicit ?rest` | not applicable | One goal observed inside, `Bit` |
| `rw p ?rest` at `a + a ≡ b + b` | not applicable | One goal observed inside, `b + b ≡ b + b` |
| `ap _ p` | not applicable | Undecided, `_` stays open although nothing is refused |
| `omega` with and without `p : a ≡ b` | not applicable | Fits, then refused |

On 2026-12-27 the [comparison](../../test/applications.ts) ran twice at [3237c1496](https://github.com/anthropics/rattle/commit/3237c1496bb7566637d2bacf51c67d8c984d4e56). One run used the patched AnTT library in a standalone macOS project. The other mounted the same three files in the proof root of `vec/app` and selected `impl-Node-sum` in the linked Linux compiler. Each run found 13 fits, 11 refusals, two terms with a goal inside and two undecided terms. All 28 rows matched after replacing the module prefix `corpus.` with `Rattle-app-crate-proofs.Corpus.`. The rows include the goal, remaining goals, name candidates, search hits and the reason for each refusal or undecided result.

We also replaced the actual proof of `overflow_add-total` in `vec/app/proofs/Nodes.antt` and `overflow_add-result` in `separate/c/proofs/Lib.antt` in private snapshots. Both original `omega only` terms fit. Both trials refused `sidefang_unavailable_item` during scope checking and rejected a visible name of the wrong type (`known.requires` and `known.score.result`, respectively). The report preserved the upper bound `2 ^ 8` where the CLI printed `256`. The comparison keeps each renderer's output. These six observations concern the selected terms only.

In [the two-hole editor check](../../test/unfinished.lua), try `rw known.sum.ensures.value ?inner` in `overflow_add-total`. The observer reports the following transition.

```text
Before         known.loop-index.total + known.sum.result < 2 ^ 8
After ?inner   suc (known.loop-index.total + sum known.at.result.now) ≤ 2 ^ 8
```

Reversing the equality with `sym` produces `RewriteNoOccurrence`. Submitting just `?inner` leaves the outer probe marked as fitting but provides no inner goal. The editor withholds a fit in that case. Neither preview supplies a theorem verdict.

The unmodified release has read the corpus in a copy of `vec/app`. In four trials it reported every hole left open, accepted nine terms that fit, and refused ten others at their own holes with the expected kind of error. A trial like this shows errors only. It cannot say that a term fits beside another problem, and it does not test the observer.

The observer reports neither solver assignments nor the constructor finally chosen.
