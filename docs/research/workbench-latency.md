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
- Each reverse jump used to scan every step at each possible target. The
  workbench now sorts step endpoints and records the cursor selection between
  successive endpoints. Reverse jumps look up these selections by binary search.

All three indexes live for one query. They retain no document, proof location
or verdict across edits. Existing snapshot and revision checks still run.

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

## Reverse anchors

A proof should take you back to a position that selects its original step.
For a chain like `x.child().child()`, the two calls start at the same byte.
The second answer must jump to the second `child`. A step wins only if its
range fits inside every other active range and it is the unique such step.
An unlinked inner step can block a jump. A winning macro expansion yields no
target. Loops participate only on the header line and compete using their
full range.

The following replay isolates the effect of indexing reverse anchors against
`77a478c`, which already includes the first two improvements. The machine
and sampling method match the replay above, with five pairs of runs and
the additional `--scale` cases. All times are in milliseconds.

| Calls | Prefix lines | Before median / p95 | Indexed median / p95 |
| --- | ---: | ---: | ---: |
| 8 separate | 0 | 0.076 / 0.111 | 0.079 / 0.126 |
| 20 separate | 2000 | 0.654 / 0.884 | 0.698 / 0.925 |
| 100 separate | 2000 | 1.059 / 1.323 | 1.018 / 1.221 |
| 250 separate | 2000 | 2.278 / 2.689 | 1.858 / 2.139 |
| 1000 separate | 2000 | 15.328 / 17.812 | 5.247 / 7.415 |
| 100 in one chain | 0 | 5.692 / 6.168 | 0.828 / 1.018 |

The two smallest cases were slightly slower. The index stores O(n) endpoints
and each lookup takes O(log n) time for n steps. Finding the winner at each
endpoint scans the active steps, so dense nesting can still take quadratic
time to index. Searching each expression for a suitable anchor can also
revisit earlier calls in a chain.

## Reproduce

From the repository root, build the current tree and a baseline with the
same replay script. The baseline lives in a temporary directory. For the
reverse anchor comparison, replace `07552e2` with `77a478c`, use five runs,
and pass `--scale` to both invocations of `bench-workbench.js`.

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

## First query after a fresh start

The typed driver locates the operation. The trial computes obligations for the
whole function. It only needs the file, owner and trial mode to start. The
[workbench](../../workbench.ts) now requests both concurrently, then uses
the typed span's first line for a multiline operation. A driver failure
leaves a line-only result. [ProofGoals](../../goals.ts) still serializes
theorem commands and checks the snapshot again after both sides return.
A source edit or toolchain change while the driver is pending can therefore
invalidate a completed trial. A claim of verification still requires a
separate fresh theorem check.

[The cold probe](../../tools/bench-cold.ts) opens a fresh saved-input client
and requests context on the addition at vec/app line 47. Each sample must
report the generated overflow obligation and its answer on line 70. Times
start after creating the client, excluding Node startup. `trialMs` records
the launch of the trial adapter. `driverMs` records when the driver returns
its rows. `totalMs` ends when the saved query returns. This measures overlap
at the host boundary, including Docker startup in total latency. It does
not time the first CPU instruction inside the container.

Use the same environment as the editor measurement above. Copy
`tools/bench-cold.ts` into the comparison checkout before building. Run
`node dist/tools/bench-cold.js` once per sample in each checkout, alternating
the order. Keep the Docker image local.

### One paired replay on December 29

On an arm64 Mac with Node 26 and the Linux amd64 Docker toolchain pinned to
`3237c1496`, both queries selected `overflow_add-total` and linked to
`Nodes.antt` line 70.

| Scheduling | Trial adapter launch | Typed rows returned | Saved result |
| --- | ---: | ---: | ---: |
| Serialized | 1,764 ms | 1,731 ms | 36.71 s |
| Concurrent | 154 ms | 1,920 ms | 44.08 s |

The adapter started before the driver returned in the concurrent run.
The second run was slower overall. These are individual samples on a heavily
loaded host with other builds running. They establish the order of dispatch
only. A repeat with isolated resources is needed to estimate the effect on
end-to-end latency. This path does not shorten the worker's own startup.

### First feedback on a written answer

On December 30 we ran [the correction test](../../test/live_correction.lua) twice per fixture on the same Mac with Docker, typed driver configured, optional worker disabled. A remaining-answer request can skip starting the typed driver when the trial has no outstanding operation to link. In an answer with pending operations the driver can start later and add latency. Generated-goal requests still start their typed work in parallel.

| Fixture | First diagnostic before (s) | After (s) | Correction before (s) | After (s) |
| --- | --- | --- | --- | --- |
| vec/app | 18.52, 14.78 | 12.98, 9.97 | 9.65, 11.46 | 7.06, 7.16 |
| separate/c | 17.56, 22.72 | 12.70, 12.02 | 10.91, 8.51 | 5.78, 6.75 |

The diagnostic digests matched within each fixture. Both corrected buffers cleared the error in every pair. These are editor observations with variable load, including overlapping Docker work during the first baseline. Two samples cannot establish a percentile. Three of the four new runs missed [the 10-second target](https://github.com/Maokami/sidefang/issues/125).

### Typing during startup

[ADR 0025](../adr/0025-live-preparation.md) describes the scheduling change. [The burst test](../../test/live_correction.lua) starts an ordinary remaining-goals trial with cold dependencies, submits edits after 1.2 and 2.8 more seconds and waits for the last diagnostic. The correction must clear it. The ordinary uninterrupted path still starts a single trial.

Here are two paired observations on the Mac with Docker, typed driver configured, optional worker disabled, no explicit preparation. Values are seconds from the **last edit** to the panel. The first comparison used the scheduling prototype. The second used the integrated scheduler with stricter pending-request checks, in reverse order.

| Fixture | First pair, baseline → prototype | Second pair, integrated → baseline |
| --- | ---: | ---: |
| vec/app | 10.52 → 9.33 | 19.05 → 28.43 |
| separate/c | 15.91 → 12.28 | 29.75 → 34.34 |

The final error digests matched in each fixture. No transient diagnostic reached the checks. The second pair was slower for both versions, including the corrections. The sample cannot establish a dependable speedup or a 10 s first response. A single interrupted edit can add a Docker invocation, and some cancellations finish too late to save work.
