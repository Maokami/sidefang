# Cursor work after the compiler replies

A cursor move can still cost time when the driver and goal rows are already
available. [This replay](../../tools/bench-workbench.ts) measures the part of
that work inside `Workbench.query`. For timings with a real compiler and
checker, see [checker latency](check-latency.md).

## Where the time went

- Rebuilding a UTF-8 buffer and decoding two prefixes for every driver step
  made source mapping scale with file length times step count. The mapper now
  sorts unique, validated byte endpoints, decodes disjoint slices and emits
  UTF-16 ranges in driver order. Nested steps can share an endpoint.
- Linking each goal and timeline row used to parse every written answer again.
  The workbench now indexes each record once for these links, and looks up
  operations by goal name. Duplicate fields stay ambiguous, including when the
  same name occurs three or more times.

Both indexes live for one query. They retain no document, proof location or
verdict across edits. Existing snapshot and revision checks still run. Reverse
jump anchors still search other steps for overlaps, so a large number of
operations can still produce quadratic work.

## Replay

On an Apple M4 (arm64, macOS 26.2, Node 26.0.0), each row summarizes three
pairs of runs, baseline [`07552e2`](https://github.com/Maokami/sidefang/tree/07552e2b871a7a0f282f08dc41a2224f447c1eb5)
then the indexed implementation. Each run uses a new Node process. Per case
there are five warmups and 40 timed cursor moves, with a stride of 17 calls.
The table reports the median of the three run medians and the median of
their nearest-rank p95 values in milliseconds.

| Prefix lines | Calls and fields | Before median / p95 | Indexed median / p95 |
| ---: | ---: | ---: | ---: |
| 0 | 8 | 0.123 / 0.152 | 0.058 / 0.099 |
| 2000 | 20 | 3.987 / 4.395 | 0.543 / 0.664 |
| 2000 | 100 | 23.127 / 24.172 | 0.896 / 1.064 |
| 2000 | 250 | 82.746 / 87.714 | 1.760 / 2.040 |

The synthetic function contains repeated calls, one requirement per call,
and a corresponding AnTT record. The prefix uses Unicode and CRLF. For each
move the replay checks the selected obligation, reverse jump anchor and proof
line outside the timed section. It also checks that measured moves reuse
driver rows and retain the full timeline.

The replay substitutes in-memory rows for `Compiler.check` and
`ProofGoals.query`. It times driver snapshot checks, step decoding,
observations, links, anchors and result construction. It excludes initial
graph construction, compiler execution, goal generation, LSP transport and
editor rendering. These generated fixtures exercise scaling. Actual timings
depend on file shape and system load.

## Reproduce

From the repository root, build the current tree and a baseline with the
same replay script. The baseline lives in a temporary directory.

```sh
npm ci --ignore-scripts
npm run build
baseline=$(mktemp -d)
git archive 07552e2 | tar -x -C "$baseline"
cp tools/bench-workbench.ts "$baseline/tools/"
(cd "$baseline" && npm ci --ignore-scripts && npm run build)
for run in 1 2 3
do
  (cd "$baseline" && node dist/tools/bench-workbench.js)
  node dist/tools/bench-workbench.js
done
```

## Measuring the editor path

[The Neovim benchmark](../../tools/bench-cursor.lua) sends real synchronous
requests over stdio. It checks the four obligations on vec/app line 47, the
AnTT answer at line 70 and the selected names under `+=`, `at` and `sum`.
Every warm response must reuse both typed steps and the trial. It excludes
debounce, drawing and input events. Use the same driver, workspace and
toolchain environment as [the operation corpus](operation-links.md#repeat-the-measurement)
and set `PROOFLINE_VEC` to the absolute vec/app directory.

```sh
npm run build
nvim --headless -n -i NONE -u nvim.lua -c 'luafile tools/bench-cursor.lua'
```

One local run on Apple Silicon with Node 26, Neovim 0.11.6 and the pinned
Linux amd64 Docker tools took 11.30 seconds for the first goal request.
The following 60 requests had median 7.67 ms, p95 11.14 ms and maximum
14.85 ms. These timings document a single warm session. They do not measure
fresh diagnostics after an edit, the time to draw the panel, or the cost of
starting a separate CLI process.
