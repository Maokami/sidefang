# 0009 · Name targets only where the resolver settles them

**Status** Accepted

**Date** 2026-12-27

**Tracking** [Compiler targets](https://github.com/Maokami/sidefang/issues/30) · [Build inputs](0003-build-inputs.md) · [Origin controls](0008-origin-producer.md)

## Context

The driver reported typed calls. Declarations, imports, types and functions used as values still went through the source index, which matches spellings. In `pub trait Gives { type Out; }` and `pub trait Other { type Out; }`, nothing about the text `T::Out` says which trait declares it. A rename that guesses would edit the wrong program.

The pinned compiler keeps no table of resolved names. It does expose the resolver that a body check uses, `BodyScope`, and the definitions of a finished session.

## Decision

Add protocol version 2 to the driver. A `check` begins with `schema 2` and adds the place of each indirect call and of each call in an expansion. An expansion row keeps four things apart: the source text, the range in the expanded body, the outermost invocation and the macro rules that wrote it. A new `refs` request resolves names. An older driver exits on an unknown request, so the host sends `refs` only to a process that announced version 2. Otherwise calls and the source index work as before.

For `refs`, a second, one-shot session checks the same files and hands over its definitions. The retained session is unaffected. The driver walks each written item and expanded body and asks `BodyScope` about that very path. Each name becomes one of these rows.

| Row | Meaning |
| --- | --- |
| `item` | A declaration in the source |
| `ref` | A use whose own bytes spell the name, with the resolved item |
| `made` | A resolved name that a macro wrote, at its invocation |
| `gap`, `lost` | A name without an identity, in the source or from a macro |
| `scope`, `name` | A module and what the crate's own names mean in it, for completion |

An associated type takes its trait from the witness of the projection: the solver's `Holds` goal for it, the impl that provides it or the bound among the item's own parameters. With none of these it is a `gap`, even if just one trait has a member of that name. An impl's or a bound's trait comes from the resolved header.

The final name row counts the name records. The host rejects unknown protocol versions, mismatched counts, malformed name or call rows, ranges outside a file and declarations that do not spell their own names.

### Rename preview

`:RattleRenamePreview` shows edits and never applies them. It covers functions, types, constants and statics that the crate declares in its source. Every token that spells the old name must have an identity, or the preview is refused with the places that lack one. It also refuses

- a new name that already occurs in the crate
- a mention in a contract or an AnTT file, where the compiler gives no identity
- a trait's member or its implementation
- a declaration from a macro, a file marked as generated or another crate
- a name whose identity disagrees with the typed call at the same place

The edits are checked in a separate copy by a new driver process. Each declaration, name and typed call must keep its meaning under the one renaming. Repeated calls at one macro invocation must survive with the same multiplicity. A change to any source input during the check discards the result. Neovim displays the lines from the two checked snapshots without opening any extra buffers.

We considered matching the unresolved names by spelling when only one candidate exists. That is right until someone adds a second one, and the user can't see the difference. Patching the compiler to record names was unnecessary for these cases.

## Consequences

Definition, references, hover and completion use exact identities until the next edit. A name in a checked crate without an identity has no destination, where the source index might have offered one. Aliases of types, module segments in paths, imports of traits and fields remain gaps. A crate root that declares nothing itself has no scope to resolve its imports in, so those are gaps too.

Name evidence costs a second check of the crate. `:RattleCheck` pays for it and `:RattleCalls` does not. The preview pays twice. Proofs and crates that depend on this one are not checked, and the preview says so.

Revisit this if upstream exposes resolved names from the checked session, which would remove the second session and the gaps.

## Validation

[The corpus](../../test/identities.ts) runs a real driver on two traits that both declare `Out`, nested macros that share an invocation, function pointers, a dependency with a local namesake and a module without its file. [The editor test](../../test/names.lua) edits another unsaved buffer during a preview and expects no edits. [The unit tests](../../test/references.test.ts) remove and alter each row of a report in turn, and check that an older driver never receives `refs`.

```sh
npm run build
node --test dist/test/references.test.js
node dist/test/identities.js "$SIDEFANG_DRIVER"
nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/names.lua'
```
