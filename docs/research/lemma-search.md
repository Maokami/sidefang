# Find a helper for a reported AnTT hole

[Issue #114](https://github.com/Maokami/sidefang/issues/114) · [Application checks](candidate-search.md) · [Agent evaluation](../../research/agent-bench/README.md)

## Try it in Neovim

1. Put the cursor on an AnTT hole in a Rattle answer. Run `:RattleGoals` to load generated facts for the answer, then `:RattleGoals!` to obtain the diagnostic for the hole on the same revision.
2. Press `\L` or run `:RattleSuggest`. The menu starts with visible local bindings. Helpers follow with a source location and a reason. `:RattleSuggest!` jumps to a declaration without a trial. Use Ctrl-O to return.
3. Choose a term in the ordinary menu. Edit any `_` placeholders and confirm to **preview** it. Cancel to leave the buffer unchanged. Only this explicit preview asks the checker about the application. An optional [application observer](../../research/application/README.md) may explain why a term fits one hole while another remains open.
4. Inspect the proposed edit. Use `:RattleTry!` to check again and apply a passing term in memory. A separate saved crate check is required for a saved verdict.

For example, a helper with type `(bytes : List ℕ) → length bytes ≤ 0 → bytes ≡ []` matches the shape of `now.bytes.now ≡ []`. The conclusion suggests a useful lemma. The obligation to provide a proof of the bound remains. The loop example below uses `is_empty now.bytes.now omega`.

## What the menu knows

[Source analysis](../../answerScope.ts) indexes complete earlier signatures and clause groups per file snapshot. An explicit top-level named import can contribute a public declaration in the attached crate under its local alias. A private declaration in another file, a shadowed name or a name found only in a workspace search cannot provide a preview term. For conflicting local names or explicit aliases, inspection retains separate locations. Unresolved imports, nested declarations, implicit namespace lookup and re-exports can leave gaps. The checker owns visibility and overload resolution.

[Structural matching](../../proofSearch.ts) uses the expected type and context printed for this hole. It intersects context names with lexical scope. Typed lets and typed parameters also supply written types. A repeated variable must match consistently. A unique matching binding can fill an explicit argument. Ambiguous choices remain `_`. This bounded parser does no reduction, implicit argument search or type-directed overload resolution. It limits helper types to 512 UTF-16 units, 256 tokens, 48 nested parses and eight explicit arguments. Up to 24 helpers are displayed after ranking. Explicit type and conclusion searches over the entire project still include declarations that may be out of scope.

The host sends three Boolean features to [Rattle](../../engine/src/main.rt). A matching conclusion shape ranks above a shared head, which ranks above an unrelated declaration. A matching available argument breaks ties in each group. [AnTT](../../engine/specs/Lib.antt) checks the rank rule and the two preference properties. [Parity](../../tools/parity.ts) exercises all eight combinations in native code and Wasm. These checks cover ordering given the supplied features. Parsing, name resolution, data freshness and the usefulness of a suggestion require separate evidence.

Within a tie the menu keeps the nearest earlier declaration first, with one exception at rank zero. A computed goal can still call a function after the surrounding predicate has unfolded. If the same name heads two distinct calls, Sidefang promotes local helpers that pass that name as a fixed argument in their conclusion. For example, `Start (wrap checks)` can surface for `Box (checks a) × Box (checks b)`. This spelling hint leaves the Rattle score and all argument slots unchanged. It cannot establish that the names resolve to the same definition.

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

On a rerun of these three cases, retrieval stayed at 3/3 and the regular templates still passed 1/8. The one additional arithmetic preview passed the temporary check. It coincided with the complete loop reference, so the harness ran that expression once and recorded both roles. In that run the recursive template still had two blanks and no composition preview. These are the same small examples, with no evidence of a general success rate.

### Use one equality from the enclosing answer

In `set/tree`, replace the expression inside `sym (...)` in `proofs/Lib.antt` on line 105 with `?probe`. The hole calls for an equality about membership. The generated answer also contains a fact that the input is empty. The menu keeps `same_keys _ _` intact and adds a separate `compositionTrial` of `same_keys known.args.key (ap keys known.in-None.is)`. This maps the branch equality through `keys` and then uses the helper at the requested key. The [Neovim rehearsal](../../test/compose_live.lua) and [saved CLI](../cli.md#inspect-a-saved-hole) exercise the same candidate. The CLI can request both compiler trials. The menu reads only already loaded facts.

[Search](../../proofSearch.ts) handles a narrow shape. It requires a single binder, explicit imports, a matching field on both endpoints, and one usable equality from a directly nested record field. It checks up to 64 facts of at most 4,096 code units each. Duplicates, ambiguous bindings, missing locations and incomplete equality parses withhold the composition. [The rule for authorizing a preview](../self-development.md#one-new-rule-two-independent-checks) covers the supplied counts. The checker decides whether the expression works.

### Measure a saved repair

[The expanded study](https://github.com/Maokami/sidefang/issues/130) adds four upstream expressions, selected before running the new search, to the three original tasks. `ended` uses an effect proof, `inputs/variable` needs several projections, `reopen` uses a file operation and `steps` uses a record helper. This is a diagnostic sample from one upstream repository. The original tasks influenced the design.

The harness masks each expression, asks for saved suggestions, compares them with local search and tries the top three templates plus any separate previews. It marks reference expressions independently and tries identical terms only once. In replay mode it writes the first passing **proposed** expression to a separate copy of the crate, verifies it and replays the receipt in a fresh session. A reference supplied only by the harness cannot count as a repair. For instance, the new search ranked `at_zero` first but failed to complete its application. The reference passed at the same hole.

### Complete an equality argument

In `inputs/variable` the goal gives a list and an element. The final parameter of `at_zero` asks for evidence that looking up position zero returns that element. Sidefang substitutes the two projections into the premise and looks for exactly one matching equality in the generated answer context. The resulting suggestion supplies all three arguments.

```antt
at_zero known.in-Some.field-0.now known.element-value.value known.element-value.is
```

The last argument is labelled `generated equality`. It uses the matching record field as written. The matcher handles explicit records and a terminal `.now` on supported reference models. It skips unresolved or duplicate facts, unavailable binders, ambiguous symbols and differing projected types. It does not reduce terms or invent a theorem. In `steps` the helper `halves` has a multiline record body. The closing brace at column zero now belongs to the preceding clause. Its template `halves _` keeps the argument for AnTT to infer.

The seven published cases are regression examples. Two additional expressions in `head` and `cp/named` probe nested session and write proofs. [#137](https://github.com/Maokami/sidefang/issues/137) tracks results separately.

### Reproduce

Apple M4, Node 26.0.0, Docker Linux amd64, Rattle `3237c1496`, 2026-12-30. Run from the Sidefang checkout after setting `RATTLE_ROOT` to a checkout containing the pinned upstream commit and configuring the [saved checker](../cli.md). The harness reads Git objects and uses a temporary workspace. Any unavailable check invalidates the run.

```sh
npm run build
SIDEFANG_LEMMA_REPLAY=1 node dist/test/lemmaSearchLive.js
```

[The replay](../../test/lemmaSearchLive.ts) uses one initial diagnostic per case, then one search and 100 repeated searches with the same graph and diagnostic. Search times include scope analysis, source matching, Rattle ordering and construction of result rows. They exclude compiler startup, graph creation, the temporary checks, transport and drawing. The first diagnostic is timed separately. Machine load can affect both measurements. Every temporary check uses a revision token for the masked file. After the independent saved checks, the harness requests the current token again and requires unchanged source bytes and the same hole diagnostics before any remaining attempts.

Pass one or more task names to run a subset. Omit `SIDEFANG_LEMMA_REPLAY` to measure temporary checks only. The per-case clock starts just before the initial diagnostic, after exporting and masking the source. It includes subsequent saved queries, repeated searches and temporary attempts. In replay mode, `verifiedMs` measures to first successful saved verification and `replayedMs` through the second check. Missing `repair` in this mode means none of the proposals made it to a saved result. `elapsedMs` includes the rest of the attempts and the reference control.
