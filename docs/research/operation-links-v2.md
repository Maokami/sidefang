# Operation links v2

What happens when several operations occupy one line, one function contains another body, or the answer starts with a local binding? The [live test](../../test/operationLinksV2.ts) checks eleven cursor positions in three upstream programs at [Rattle 3237c1496](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs). These cases target known failure modes and run separately from the [original 19 cases](operation-links.md). The [source census](link-census.md) checks project inputs and answer navigation across the larger upstream suite.

| Program and line | Operation under the cursor | Expected owner and goal | Answer field | Source precision |
| --- | --- | --- | --- | --- |
| local 42 | `4 * first` | main · overflow_mul-result | Lib.antt:28 | exact |
| local 42 | `40 + 4 * first` | main · overflow_add-result | Lib.antt:29 | exact |
| local 42 | `2 * again` | main · overflow_mul-result-2 | Lib.antt:30 | exact |
| local 42 | `40 + 4 * first + 2 * again` | main · overflow_add-result-2 | Lib.antt:32 | exact |
| local 42 | `40 + 4 * first + 2 * again + elsewhere` | main · overflow_add-result-3 | Lib.antt:34 | exact |
| blocks 27 | `run(async move …)` through line 33 | main · run-requires | Lib.antt:33 | exact |
| blocks 32 | `half + half` | nested async body | declined | no link |
| cancel 39 | `*next += 1` | take_ticket · overflow_add-next | Tickets.antt:13 | line only |
| cancel 40 | `*next - 1` | take_ticket · overflow_sub-result | Tickets.antt:14 | line only |
| cancel 70 | `polls -= 1` | run_for · overflow_sub-polls | Callers.antt:36 | exact |
| cancel 80 | `take_two(&mut next)` | is_all_or_nothing · take_two-requires | Callers.antt:49 | exact |

## What the checks distinguish

- **Exact operation.** Eight cursors select a single generated goal and the independently labeled half-open UTF-16 range. Opening the answer and jumping back must preserve the observation and land on the original operator or callee. The five nested expressions share a line and some share a start position. A line number or the first matching operator alone cannot pass.
- **Nested body.** The `+` on line 32 belongs to `main-closure-1-async-block`, whose answer for `overflow_add-result` is in Lib.antt:26. The current owner index cannot resolve this body. The cursor must return no owner, goals or pair. Previously the enclosing creation step selected `main/async-block-requires` and sent the user to Lib.antt:32.
- **Line only.** The `canceled` contract still belongs to `take_ticket`. Its two generated goals link to the correct source lines and answer fields. The pinned driver provides no matching typed operation here. Both rows require an empty focus and no anchor unless an exact match becomes available. At line 39 a spelling hint offers the answer. At line 40 the timeline also contains `returns`, and the workbench leaves the choice open. Both answers jump back to column zero. Neither reverse link counts as an exact operation.
- **Answer after a binding.** For `run_for`, matching the subtraction succeeds even when the answer finder fails. The test separately requires the field inside `let … in record` and exercises both directions.
- **Implicit parameter.** The call in `is_all_or_nothing` has a written answer in an equation with an instance argument `⦃hidden⦄`. The field should open in either direction with the same observation.

The corpus expects **eight exact operations, two line-only links and one required abstention**. Nine source cursors should open a single answer, including the line-only hint. Ten answer fields should link back to the expected source range or line. These measurements concern navigation. The generated trial gives no proof verdict.

## Reproduce

Use the [driver and toolchain setup](operation-links.md#repeat-the-measurement) with the revision above. The runner checks the toolchain's `UPSTREAM_COMMIT` and a SHA-256 per program over all scanned sources, specifications, lemmas and proofs in sorted relative path order. Each path and file content is followed by a NUL separator. A changed input or unavailable compiler fails the run.

```sh
npm run build
node dist/test/operationLinksV2.js > dist/operation-links-v2.json
node -p "require('./dist/operation-links-v2.json').summary"
```
