# Find a helper for a reported AnTT hole

[Issue #114](https://github.com/Maokami/sidefang/issues/114) · [Application checks](candidate-search.md) · [Agent evaluation](../../research/agent-bench/README.md)

## Try it in Neovim

1. Put the cursor on an AnTT hole in a Rattle answer. Run `:RattleGoals!` to obtain a diagnostic against this revision.
2. Press `\L` or run `:RattleSuggest`. The menu starts with visible local bindings. Helpers follow with a source location and a reason. `:RattleSuggest!` jumps to a declaration without a trial. Use Ctrl-O to return.
3. Choose a term in the ordinary menu. Edit any `_` placeholders and confirm to **preview** it. Cancel to leave the buffer unchanged. Only this explicit preview asks the checker about the application. An optional [application observer](../../research/application/README.md) may explain why a term fits one hole while another remains open.
4. Inspect the proposed edit. Use `:RattleTry!` to check again and apply a passing term in memory. A separate saved crate check is required for a saved verdict.

For example, a helper with type `(bytes : List ℕ) → length bytes ≤ 0 → bytes ≡ []` matches the shape of `now.bytes.now ≡ []`. The conclusion suggests a useful lemma. The obligation to provide a proof of the bound remains. The loop example below uses `is_empty now.bytes.now omega`.

## What the menu knows

[Source analysis](../../answerScope.ts) indexes complete earlier signatures and clause groups per file snapshot. An explicit top-level named import can contribute a public declaration in the attached crate under its local alias. A private declaration in another file, a shadowed name or a name found only in a workspace search cannot provide a preview term. For conflicting local names or explicit aliases, inspection retains separate locations. Unresolved imports, nested declarations, implicit namespace lookup and re-exports can leave gaps. The checker owns visibility and overload resolution.

[Structural matching](../../proofSearch.ts) uses the expected type and context printed for this hole. It intersects context names with lexical scope. Typed lets and typed parameters also supply written types. A repeated variable must match consistently. A unique matching binding can fill an explicit argument. Ambiguous choices remain `_`. This bounded parser does no reduction, implicit argument search or type-directed overload resolution. It limits helper types to 512 UTF-16 units, 256 tokens, 48 nested parses and eight explicit arguments. Up to 24 helpers are displayed after ranking. Explicit type and conclusion searches over the entire project still include declarations that may be out of scope.

The host sends three Boolean features to [Rattle](../../engine/src/main.rt). A matching conclusion shape ranks above a shared head, which ranks above an unrelated declaration. A matching available argument breaks ties in each group. Within a tie the menu keeps source order starting from the nearest earlier local declaration. [AnTT](../../engine/specs/Lib.antt) checks the rank rule and the two preference properties. [Parity](../../tools/parity.ts) exercises all eight combinations in native code and Wasm. These checks cover ordering given the supplied features. Parsing, name resolution, data freshness and the usefulness of a suggestion require separate evidence.

### Why an argument is blank

A goal such as `Box T` can determine the implicit `A` in `{A : Type 0} → A → Box A`. A sole visible `h : T` then supplies the explicit argument. A missing or duplicate type for a second possible binding leaves the slot open. Bindings from a closed scope are excluded.

| Detail | Meaning |
| --- | --- |
| `no match` | None of the classified locals matches this parameter. |
| `ambiguous` | At least two locals match. Further evidence cannot make the choice unique. |
| `incomplete` | A relevant type could not be classified and at most one known local matches. |

The [Rattle rule](../../engine/src/main.rt#L211) accepts a unique choice exactly when the count is one and uncertainty is false. The host stops at the second match and loads the six possible decisions from Wasm in one batch. Types, binder visibility and capture consistency are observations of the host. The checker determines whether the whole application works. [Two builders](../../research/agent-bench/engine-pilot.md) implemented this rule independently.

## Three masked expressions

This small retrieval test extends [#109](https://github.com/Maokami/sidefang/issues/109). It uses different upstream projects from the worked examples and the [agent study](../../research/agent-bench/study.md). Each full proof contains a call to a helper. The harness replaces the selected subexpression with one hole, obtains its real diagnostic and ranks the available declarations. The gold label is the helper the upstream author used. It need not be the only suitable helper. There are no model calls.

| Pinned upstream case | Helper | Candidates | Position by source / rank | First diagnostic | First search | Warm median / p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Arithmetic · `quadratic` byte conversion | `three_is_a_byte` | 2 | 2 / 1 | 23.37 s | 5.97 ms | 0.30 / 1.83 ms |
| Recursion · `set/tree` lookup | `same_keys` | 4 | 2 / 1 | 21.42 s | 3.55 ms | 0.49 / 1.93 ms |
| Loop · `inputs/echo` byte slice at exit | `is_empty` | 6 | 5 / 1 | 7.84 s | 3.27 ms | 0.23 / 1.12 ms |

The reference appeared first in 3/3 results and in the top three in 3/3. Ordering the same pool by nearest source alone gave 0/3 and 2/3 respectively. The recursion case had a tie on the equality head. These hand-selected examples test retrieval on small pools, with no statistical claim about larger projects.

### Does the suggested template pass as written?

The harness also submitted each of the first three templates per case, or all of them when there were only two. Of eight attempts, one passed the temporary check and seven were rejected at the replacement. The two top-ranked incomplete templates needed additional arguments. All three original applications passed when tried at the same holes.

| Task | First template | Temporary outcome | Complete reference |
| --- | --- | --- | --- |
| Arithmetic | `three_is_a_byte` | Passed | Same as template |
| Recursion | `same_keys _ _` | Rejected | `same_keys known.args.key (ap keys known.in-None.is)` |
| Loop | `is_empty _ _` | Rejected | `is_empty now.bytes.now omega` |

This distinction matters when reading a menu or consuming `proofline/suggestions`. The field `evidence: "source"` describes an inferred hint. A high rank cannot authorize a replacement, provide a missing argument or establish a theorem.

### Argument-choice regression run

A run with the [new choice rule](https://github.com/Maokami/sidefang/issues/126) on the same three cases reproduced the three first-place results and 1/8 accepted templates. All three reference applications still passed. Warm p95 across 100 searches per case was 1.23 ms for arithmetic, 2.87 ms for recursion and 0.70 ms for the loop. First diagnostics took 10.00, 8.21 and 7.85 seconds respectively. Host load varied. The added implicit-type and ambiguity cases are [unit tests](../../test/lemmaHints.test.ts). The three compiler examples give no evidence that more templates pass as written.

### A separate arithmetic preview

When the goal identifies a projection from a uniquely scoped fact, the menu can now show `is_empty now.bytes.now _` and explain the projection. The final underscore records a missing proof. A separate `arithmeticTrial` offers `is_empty now.bytes.now omega` for preview. This option requires one remaining final premise, an explicit natural-number comparison tied to a supplied natural or list length, and no ambiguity in the local context. Choosing the suggestion opens the usual editable preview. It never applies an edit by itself.

On a rerun of these three cases, retrieval stayed at 3/3 and the regular templates still passed 1/8. The one additional arithmetic preview passed the temporary check. It coincided with the complete loop reference, so the harness ran that expression once and recorded both roles. The recursive template still has two blanks. Inferring a composition such as `ap keys known.in-None.is` remains open. These are the same small examples, with no evidence of a general success rate.

### Reproduce

Apple M4, Node 26.0.0, Docker Linux amd64, Rattle `3237c1496`, 2026-12-30. Run from the Sidefang checkout after setting `RATTLE_ROOT` to a checkout containing the pinned upstream commit and configuring the [saved checker](../cli.md). The harness reads Git objects and uses a temporary workspace. Any unavailable check invalidates the run.

```sh
npm run build
node dist/test/lemmaSearchLive.js
```

[The replay](../../test/lemmaSearchLive.ts) uses one initial diagnostic per case, then one search and 100 repeated searches with the same graph and diagnostic. Search times include scope analysis, source matching, Rattle ordering and construction of result rows. They exclude compiler startup, graph creation, the temporary checks, transport and drawing. The first diagnostic is timed separately. Machine load can affect both measurements. Every temporary check uses the same revision token and the harness checks that the saved proof still contains the hole.
