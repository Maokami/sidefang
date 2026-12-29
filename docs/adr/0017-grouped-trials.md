# 0017 · Check open answers as one diagnostic set

**Status** Accepted

**Date** 2026-12-30

**Tracking** [#86](https://github.com/Maokami/sidefang/issues/86) · [#87](https://github.com/Maokami/sidefang/issues/87) · [#90](https://github.com/Maokami/sidefang/issues/90)

## Context

A proof record can have several unfinished fields. Editing one can change the byte offsets and context of the others. Keeping a separate worker for each field would duplicate the imported environment and could combine answers from different edits. Waiting for an ordinary trial before starting a worker also makes the first edit pay for both runs in sequence.

## Decision

Extend [0011](0011-held-trial.md) to one group of one to eight simple answer lines in one module. The original worker remains limited to one. Use the same [cancellation rules](0013-superseded-edits.md) and [visible trial policy](0016-live-feedback.md).

1. Always start the ordinary trial on first use. The opt-in host can prepare one private checker concurrently when a bounded scan finds a single likely proof module. Ambiguous inputs wait for the ordinary result. A hint gives no authority to report an error or select a goal.
2. Take the eligible file and ordered hole lines from the ordinary trial. Refuse mixed diagnostics, several modules, repeated lines or a nonempty list of outstanding generated goals. Compare the entire first worker result with the ordinary report, including messages, before reuse. The first response to the editor always comes from the ordinary trial.
3. Keep the exact snapshot outside the permitted expressions. Recheck the whole module for each edit. A single frame contains all ranges and messages from that check. A missing, reordered or invalid entry discards the whole reply. Recompute positions from the new UTF-8 text before returning LSP ranges.
4. The [Rattle predicate](../../engine/src/main.rt) requires a current request number in 1–64, a group size in 1–8 and matching source and positions. [AnTT](../../engine/specs/Lib.antt) states the equivalence and rules out an earlier request. The host still parses bytes, compares digests, checks ordered line identity and owns process and snapshot lifetimes. The proof assumes correct inputs from that host.

## Consequences

An early worker may do unnecessary work if the ordinary trial disagrees. Two private compiler processes can overlap during startup. Each has its own limits. An unsupported edit stays on the ordinary path. No diagnostic group grants an edit or a theorem verdict. A trusted [Foundation proof server](../foundation.md) has its own diagnostic source and supplies no trial authority.

## Checks

Run `npm test` and `python3 -B research/worker/test_worker.py`. The process tests cover both arrival orders, failed controls and incomplete or reordered replies. With the [v2 profile](../../research/worker/README.md), compare `node dist/tools/bench-held.js --multi` against ordinary trials. Run `nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/live_multi.lua'` to alternate edits in a real proof without saving it. Report the ordinary result, the first retained edit including startup and subsequent edits separately.
