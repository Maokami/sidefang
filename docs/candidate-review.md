# Compare proof candidates in Neovim

Open an AnTT proof file under `proofs/`. Run `:RattleGoals!` and put the cursor on a reported hole. Press `\T` or run `:RattleTry` to enter a candidate. Press `\L` to edit a suggestion before checking it. These shortcuts use the default local leader.

Each check substitutes a single expression in a temporary copy of the crate. The popup shows the exact replacement and up to three earlier attempts at this hole, newest first. A review might look like this.

```text
Preview only · use :RattleTry! to check and apply
⊢ n < limit
Replacement · line 12 · revision 4 · temporary check only
- ?goal
+ known.requires
Earlier attempts · same hole · newest first
  Diagnostic here · refl
  Inconclusive · ?inner
```

The goal comes from the matching checker diagnostic when available. The revision identifies the input snapshot in this server. The minus line is the hole in the buffer. The plus line is the expression submitted to the checker. The current replacement appears in full. Long expressions in earlier attempts end with an ellipsis.

| Earlier result | What the checker established |
| --- | --- |
| Diagnostic here | A diagnostic intersects this candidate. |
| Only other holes reported | The checker reported holes elsewhere. It can skip the candidate, so its acceptance is unknown. |
| Inconclusive | The available evidence could not determine the result. |
| Temporary check passed | The theorem check succeeded on the temporary copy under dependency contracts. |
| Detached preview | The checker did not use BUILD. Sidefang cannot apply the expression, even if the temporary check finished successfully. |

**No preview verifies the open crate.** At the same hole, run `:RattleTry` again to edit the last expression or `:RattleTry!` to check and apply it. Both prompts offer the full expression. Review or change it, then press Enter to start a fresh check. Escape cancels. You can still pass a term directly to either command.

A preview request carries no edit, even on success. [The Rattle engine](adr/0015-candidate-authorization.md) checks authorization before the server returns a replacement. Only success on current inputs in an attached crate can replace the hole, and the edit stays unsaved. Run `:RattleVerify` from the crate entry file for a separate theorem result.

Sidefang keeps the latest term and short descriptions in memory for the last reviewed hole in each buffer. The prompt offers that term only when the server, document, hole text and attached buffers still match. The server checks the original workspace revision again on submission. Moving the cursor or changing an attached buffer while a check runs can discard the response. Refresh the holes and retry.

See [the candidate evidence decision](adr/0004-candidate-evidence.md) for the limits of diagnostic attribution.
