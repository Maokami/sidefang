# Candidate evidence policy

This standalone Rattle crate explores [#67](https://github.com/Maokami/sidefang/issues/67).
It models when an edit is allowed under [ADR 0004](../../docs/adr/0004-candidate-evidence.md)
while keeping the [crate verdict](../../docs/adr/0001-evidence.md) independent.
The [production engine](../../engine/src/main.rt) implements the decision
to authorize one edit. This crate models the broader lifecycle, including
how applying an edit retires older evidence.

## What changes state

An attempt has a phase and a ticket. The host allocates a **nonzero** crate ID
and a **nonzero** attempt ID per request. For candidates that ID binds one
hole and the exact replacement text. A ticket also carries the input revision
and owner. A candidate requires a positive owner. Owner zero denotes crate
scope and is reserved for a separate theorem request. The host compares
the ticket for the active attempt (`live`) with the one accompanying the
event (`issued`).

[The Rattle transition](src/lib.rt) accepts these pairs only when the tickets
match in all four fields. The `ensures` clauses specify each allowed outcome
in both directions.

| Prior phase | Event | Result |
| --- | --- | --- |
| Proposed | Start | Pending |
| Pending | Reject from a diagnostic attributed to the replacement | Rejected |
| Pending | Uncertain, or OverlayPassed with a detached snapshot or artifact count other than one | Inconclusive |
| Pending | OverlayPassed with attachment and exactly one artifact | Previewed |
| Previewed | ExplicitApply | Authorized |
| Authorized | Edited with a strictly newer revision | Applied at the new revision |

All other pairs, stale events and invalid tickets yield `Invalid`. Discard
that event. Do not overwrite a newer attempt. A retry starts with a fresh
ticket in `Proposed`. The host must check the live ticket again immediately
before writing, consume authorization once and supply `Edited` only for a
successful write. Its `live` argument describes the input at that write.

For example, an overlay passed at revision 7. Explicit approval for the
same attempt can authorize a change. After the buffer advances to revision 8,
a delayed preview or theorem from 7 cannot authorize another edit or give a
current verdict. An existing crate verdict can coexist with a preview until
its own inputs change.

## What can verify a crate

`verified` evaluates a separate report. It requires matching current tickets,
crate scope, a successful crate check, attachment and exactly one theorem
artifact. The [AnTT predicates and lemmas](specs/Lib.antt) show that an
overlay cannot verify the crate and that a newer revision excludes both
the old ticket and the old theorem. Neither authorization nor application
can create a theorem.

## Reproduce

Use the [pinned toolchain](../../docs/guide.md#compiler-goals) and Docker
on macOS. From the Sidefang root, after installing the Node dependencies,
run the following commands.

```sh
npm run build
export SIDEFANG_TOOLCHAIN="$HOME/.local/share/rattle-lsp/toolchains/3237c1496"
policy="$PWD/research/candidate-policy"
SIDEFANG_WORKSPACE="$policy" bin/sidefang verify --crate "$policy"
```

`python3 research/candidate-policy/check.py` runs that check and then makes
four independent changes in a temporary copy. It requires a proof failure
in the expected function for each change. It removes revision matching,
admits a crate-scoped candidate, authorizes an edit from Pending, and
substitutes overlay evidence for a successful crate check. Tool failures
and syntax errors fail the test.

## Production decision

The [TypeScript adapter](../../engine/host.ts) encodes two tickets plus
attachment, successful temporary check and explicit intent. It rejects ID
values outside the unsigned 32-bit range. The engine's
`authorize_candidate` contract is an equivalence with
[`Authorized`](../../engine/specs/Lib.antt). The predicate requires both
tickets to match, the three IDs to be nonzero and all three flags to be
exactly one. A matching revision may be zero. The function returns a
permission for this request only. It cannot emit a theorem verdict.

[Parity tests](../../tools/parity.ts) exercise independent mismatches in
the four ticket fields, all combinations of absent, present and invalid
flags, boundary IDs, malformed frames and reserved zeros. Run the
[native and Wasm build](../../docs/design.md#what-is-checked) to compare
the two executable paths against the expected decisions. The [host
tests](../../test/evidence.test.ts) cover integer conversion separately.

## Trust boundary

The theorem checks the compiler-selected obligations under supplied dependency
contracts. It assumes truthful inputs. The host must keep tickets with their
phases, avoid ID reuse, invalidate on input changes, recheck the hole and
candidate text, and classify diagnostics and artifacts correctly. File IO,
editing, transport, compiler identity and checker execution are outside this
policy. Parity tests check finite examples. The standalone model and
the production predicate are checked independently. There is no formal
equivalence proof between them or verification of the compiled Wasm.
