# Can a proof checker stay alive between edits?

[Issue #37](https://github.com/Maokami/sidefang/issues/37) has a one-second p95 target for **current diagnostics after an edit**. On [Rattle `3237c1496`](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56) the original CLI took several seconds. The [optional trial worker](#edits-through-a-held-trial) reached 58.8 ms and 45.1 ms at p95 for a narrow class of edits after startup. It requires a private build. The [navigation experiment](check-latency.md) measured cursor movement and a container with an AnTT disk cache separately.

## Edit to diagnostic

A stdio client sent a full-document `didChange` followed immediately by `proofline/goals` with `remaining: true`. Timing stopped on receipt of the matching version's hole diagnostic. The client required a fresh trial, the selected hole's exact range and a hit on the dependency bundle. It checked the active proof's SHA-256 at the adapter boundary, URI, diagnostics, returned issues, exit status, goal reader output and complete compiler stderr against a cold control for each input. It removed only the dependency transport rows and rejected logs reaching the 256 KiB cap. An observed exit of 1 with one hole was expected. No theorem verdict was requested.

### Follow-up without overlapping Sidefang Docker jobs

The run used the [#41 production tree](https://github.com/Maokami/sidefang/commit/27eefa1f0bab5e5a56e96fbd13289379f5cab622) and the measurement harness from this experiment. Docker was idle at the start. We queued other Sidefang Docker tests until the two runs finished. The server was warm between edits, but the theorem command still ran for every edit. All 60 measurements matched their controls. The extra installation checks in the subsequent server patch were outside this measurement.

| Crate | Warm edits | Median ms | p95 ms | Max ms | Server peak KiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| vec/app | 30 | 5127.6 | 5981.4 | 6129.6 | 78064 |
| separate/c | 30 | 5294.1 | 5828.5 | 6227.0 | 69712 |

<details>
<summary>Follow-up latencies in order of collection, milliseconds</summary>

**vec/app**

```text
 4860.17  5373.59  5100.16  4783.67  4845.51  5082.40
 5155.04  5036.33  4960.01  5197.03  5067.09  5286.33
 4825.06  5068.62  5205.28  5020.53  5229.79  5032.04
 4793.55  5070.54  5092.66  5578.80  5329.71  5981.41
 6129.56  5906.19  5905.67  5529.53  5578.15  5950.85
```

**separate/c**

```text
 5625.11  5406.91  5275.60  5338.84  5270.62  4867.57
 5152.21  5169.47  6227.04  5484.07  5026.45  4972.40
 4903.50  4986.20  5732.00  5727.93  5758.66  5312.67
 5764.29  5828.47  5601.26  5765.11  5572.57  5821.52
 5045.10  5203.44  5256.92  5085.09  5259.68  4867.86
```

</details>

### Initial run with concurrent Docker jobs

The initial run used [v0.7.0](https://github.com/Maokami/sidefang/commit/eb270c5a4539ae25d9f8d9bd21a4aec0039f7251). All 60 warm diagnostics also matched their controls. Because the production tree and concurrent workload changed together, these measurements cannot isolate the effect of the code changes.

| Crate | Warm edits | Median ms | p95 ms | Max ms | Server peak KiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| vec/app | 30 | 6720.3 | 10082.7 | 10106.2 | 74128 |
| separate/c | 30 | 6134.3 | 20217.1 | 24298.8 | 69600 |

<details>
<summary>Warm latencies in order of collection, milliseconds</summary>

**vec/app**

```text
 5404.76  5722.75  5370.94  5709.01  5373.60  6094.35
 6610.51  6883.21  8232.12  7620.20  6616.15  6437.89
 6056.45  7755.82  9642.35  6620.16  6748.94  6747.26
 6371.57  5999.15  7395.85  8711.95 10082.69 10106.24
 6304.69  6693.38  8591.20  9983.30  9990.38  9492.58
```

**separate/c**

```text
24298.82 20217.11 10965.36 13772.56 13976.66 14261.45
10282.32  7684.07  6147.64  5930.49  5836.37  7818.63
 7288.09  8180.39  5720.96  5887.00  5680.78  5665.77
 5089.23  6414.65  5892.90  5581.08  5848.95  6120.96
 6110.47  5713.89  5395.83  5008.76  6172.59  6724.88
```

</details>

### Method

In each round, we started two servers per crate for the cold controls. The second server then alternated `?short` and `?a_longer_hole` 15 times each. These are narrow answer edits to `Nodes.antt`'s `overflow_add-total` in `Node::sum` and `Lib.antt`'s `overflow_add-result` in `main`. The p95 is the 29th sorted warm time. Server peak is the maximum Node `resourceUsage().maxRSS` sampled on adapter exit, including controls. The Docker job has its own 3 GiB limit and a 512 MiB tmpfs. The server figure excludes Docker, child processes and the client.

This measures an explicit LSP request including source scanning, transport and Docker on Apple M4, macOS 26.2, Node 26.0.0 and Docker Engine 29.2.1. Debian bookworm-slim ran Linux amd64 with a two-CPU quota on arm64. During the initial run other jobs shared the machine. Spot checks of Docker showed two running containers during vec/app and up to six during separate/c, including this job. Scheduling noise affects both distributions. The times do not isolate the effect of crate size. Each observation waited for the preceding request. There is no editor debounce, display, auxiliary typed driver, parallel edit queue or claim about a broad edit distribution. The 100 ms navigation target concerns already loaded results.

### Navigation after the installation check

The [headless navigation test](../../test/navigation-latency.lua) repeated 30 cursor moves on the patched server. Median time to the selected goal was 48.8 ms, p95 was 52.1 ms and the maximum was 69.7 ms. A burst of 15 moves produced one request. This uses both a completed trial and a warm typed driver. It measures a different path from a new hole diagnostic.

## Stage boundaries

Separate disposable containers rebuilt each dependency and checked one `?target` answer per fixture. The stage probe enables `ANTT_CACHE_DEBUG=1` and times each CLI invocation inside Linux. Each number is one observation except for the median of three `--help` calls. Those calls include process startup, argument handling and printing in an already running container. Both attempted theorem extensions (`--incremental`, `--watch`) were rejected by the installed CLI.

| Crate | Help ms | Dependency interface ms | Dependency contracts ms | Selected theorem ms | Container peak bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| vec/app | 14.52 | 179.31 | 3536.45 | 4827.55 | 2107256832 |
| separate/c | 13.59 | 223.69 + 169.83 | 3526.97 + 2938.25 | 5282.97 | 2101854208 |

In a repeat after the installation identity change, the selected theorem alone took 4602.87 ms and 4844.28 ms in fixture order. The container peaks were 2,106,802,176 and 2,101,694,464 bytes. These individual observations help identify where to profile next.

For separate/c the entries follow dependency order `a`, then `b`. The last column samples cgroup v2 `memory.peak` after the theorem command and covers the entire container up to that point. Debug logging affects these timings. The stage totals cannot be subtracted from the warm-edit measurements.

The AnTT coordinator reported 1.1 s and 1.2 s for “judging and loading files” during the two theorem invocations, respectively, and 0.5 s each waiting for threads. The counters in `antt/crates/antt-elab/src/session/checking.rs:237` and `session/graph.rs:213–245` cover coordinator states and round to tenths of a second. They combine loading and judging, exclude work on other threads and give no isolated parser cost. The installed CLI therefore leaves the split between parsing, loading and elaboration unresolved. Even excluding dependency compilation and Docker startup, each observed theorem invocation exceeded the feedback target.

## Changed inputs

The [change matrix](../../tools/bench-incremental.ts) compares each fixture with cold controls. It includes a digest over every source and graph path and its text in the adapter snapshot, excluding transported dependency artifacts. It also requires the server revision to advance whenever the input changes.

1. Rename `with_this_child` or `halves_are_smaller` throughout the proof file and insert a line before its declaration. The published hole moved with the source. The trial reused dependencies and matched the fresh control.
2. Restore the baseline proof and add a public function to the temporary `vec/vec` or transitive `separate/a` dependency. The dependency bundle missed. The snapshot changed while the selected hole stayed the same. Both the snapshot and diagnostics matched a fresh run for the changed dependency.
3. Before the helper edit, start a request with a different hole and supersede it. The original run sent the edit 1.2 s after starting the adapter. The current harness waits for the adapter process to spawn, which avoids a race on faster machines. The client must receive a changed-source response, observe no stale hole and obtain the current diagnostic. This does not establish when Docker reclaimed the old container.
4. In a disposable copy, replace `bin/rattle` and then `logic.hashes` with byte-identical copies. Keep the editor version and the changed dependency fixed. A new strict query must miss both caches, retire the old revision and reproduce the full cold diagnostic. The [headless regression](../../test/revisions.lua) also changes the contents of temporary input files and checks that verification with the previous revision cannot proceed.

Both fixtures passed all four controls. For each project, the dependency edit, compiler replacement and logic manifest replacement kept the document at version 5. The workspace revisions progressed from 4 to 5 to 6. Each request rebuilt the dependency bundle, matched the cold control and published the correct hole. The original compiler and manifest digests were unchanged.

The reinstallation test uses one release. [Installation identity](../../trialSession.ts) stamps the hash manifest and selected paths, relying on the installed release staying intact. Independent changes inside a logic source directory with unchanged manifests are outside this test. Cross-release diagnostic parity and the one-second goal remain open.

## Edits through a held trial

[The held trial](../../heldTrial.ts) starts an [optional worker](../../research/worker/README.md) after an ordinary trial has reported one hole and nothing else. The worker must repeat that diagnostic exactly. It checks edits to a flat expression ending in a hole in the same assignment. Both the host and the worker reject comments, changes to the field or terminator, and edits that could change which generated declarations Rattle selects. Each response carries its own sequence number and the digest of the exact source text.

[The benchmark](../../tools/bench-held.ts) takes every expected diagnostic from an ordinary theorem process on the same text. It compares published diagnostics and trial issues in full, requires consecutive sequence numbers from one worker, and reports the first edit apart from the warm ones because it includes the worker's start.

```sh
export SIDEFANG_WORKER_BUILD=/absolute/private/build
node dist/tools/bench-held.js 30
node dist/tools/bench-held.js --changes
```

One text, `prior`, has the same hole range as `known` and a different message. The `--changes` run replaces the worker binary, worker manifest, release compiler and release logic manifest with identical copies at an unchanged document version. It also edits an earlier declaration, changes a dependency and supersedes a running request. Each replacement must advance the revision. Completed requests must agree with the corresponding control. The superseded request must publish nothing. The run ends by checking that no worker container remains. `--controls` runs only the ordinary half.

### December 27 · current diagnostics after different edits

On [this integration tree](https://github.com/Maokami/sidefang/tree/508923d0f42c694a07bddeedc5d2a2b9207d0d9e), the LSP client sent 32 distinct texts per fixture to an ordinary checker, then to a fresh server with the worker enabled. The first text establishes an ordinary diagnostic. The first edit changes only the binder and waits for the worker to start. The next 30 edits vary binders, including `π`, and hole spellings and lengths. The timer runs from `didChange` through the matching `publishDiagnostics` notification, excluding the Neovim display. Each measurement requires one hole publication for the current document version, a new workspace revision, matching source, a consecutive worker response and identical diagnostics and returned issues. Replaying a completed answer fails the run.

The machine was an Apple M4 with 16 GiB, macOS 26.2, Node 26.0.0 and Docker 29.2.1 translating Linux amd64. Each container had two CPUs and a 3 GiB limit. No other Sidefang Docker test ran during measurement. The ordinary controls ran first, with the same 30 inputs as the warm sample. They start a new theorem process for each edit. The p95 is observation 29 after sorting each set of 30. Node memory covers the server only. Worker memory is Linux process RSS sampled from `/proc/self/status` at replies.

| Fixture | Ordinary median / p95 (ms) | First edit (s) | Warm median / p95 (ms) | Warm max (ms) | Node peak (KiB) | Worker peak / last (KiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| vec/app | 5,416.5 / 7,055.7 | 30.3 | 41.9 / 58.8 | 69.8 | 75,696 | 1,006,712 / 1,006,712 |
| separate/c | 5,191.3 / 6,445.3 | 37.6 | 34.1 / 45.1 | 48.9 | 71,168 | 1,009,004 / 1,008,976 |

<details>
<summary>Warm observations in edit order (ms)</summary>

**vec/app**

~~~text
   58.79    44.85    55.52    69.83    50.10    43.96
   41.09    41.77    42.55    44.32    41.08    40.37
   43.91    41.74    40.46    40.52    40.90    42.02
   43.40    43.17    41.40    41.25    40.59    40.13
   41.67    42.32    40.71    40.97    42.63    47.09
~~~

**separate/c**

~~~text
   44.38    36.57    32.38    33.59    36.27    34.50
   33.96    32.51    31.44    32.75    31.65    34.81
   45.09    48.89    32.40    34.27    31.46    32.43
   32.32    34.51    32.00    31.43    37.59    37.18
   35.17    36.36    33.09    32.20    35.31    34.91
~~~

</details>

All 60 warm edits matched. No request failed. These numbers cover one line with a single remaining hole. The first edit can be slower than the regular path and the worker retains about a GiB. Keep it opt-in. A full expression, edits elsewhere and explicit verification still take the ordinary path.

Both projects also passed the invalidation run. At the same document version, each same-release replacement retired the old session. An earlier helper, a direct dependency (`vec`) and a transitive dependency (`a` in `separate/c`) all forced fresh checks. No superseded request published a result. The [raw comparison](../../research/worker/check.py) separately matched eight complete CLI diagnostics byte for byte. A fifth, out-of-scope edit in each stream got no reply. The [headless Neovim check](../../test/held.lua) observed fresh and held diagnostics in an unsaved buffer without a theorem sign.

A second supported upstream compiler or logic revision was unavailable on December 27. The same-release replacements test invalidation only. [#37](https://github.com/Maokami/sidefang/issues/37) stays open for that comparison.

## Inside one fresh theorem process

A [per-thread experiment](worker-phases.md) separates module parsing, cache access and admission from work in the Rattle CLI. Both fixtures produced identical diagnostic bytes across the release and development controls. These single observations guide where to investigate next. Only the end-to-end samples above measure the p95 release target.

A [separate experiment](retained-worker.md) shares immutable logic and interface inputs between fresh projects. The resolver, proof selection and mutable checker state still belong to one request.

## Why a long-lived process needs upstream work

Paths below are relative to the pinned Rattle checkout.

- `rattle/compiler/cli/src/arguments.rt:37–40,434–438` accepts `--incremental` and `--watch` only for `build`, which requires `--unproved`. The retained state in `rattle/compiler/cli/rattle/src/build/incremental.rt:4–45` is for executable builds. The separate `rattle/bazel/dev.bzl:15–53` serializes access to a trial cache, drops it on changed logic hashes and invokes the CLI again.
- A loop around the CLI theorem entry would retain allocations intended to die at process exit. See `rattle/compiler/cli/rattle/src/proofs.rt:338–390` for source and MIR ownership, plus `rattle/compiler/proving/prover/src/theorem.rt:171–208,464–467` for solving, selection and proof data. This makes lifetime management part of any worker design.
- `rattle/compiler/antt-facade/src/check.rs:101,450–480,514–529` consumes a project and checks multiple roots with a custom resolver, checked logic, interfaces and host tables. Its `check_modules` entry uses `Road::Alone` in `antt/crates/antt-elab/src/session/checks.rs:944–949`. The installed toolchain's `bin` contains `rattle`, `rattle-run` and `rattle-bazel-setup`. It supplies no linkable Rust facade library.
- AnTT's Rust IDE `Held` can reuse imports for texts of one module on its own thread. The custom resolver path in `antt/crates/antt-elab/src/ide.rs:867–887,964` gives no located project to pair with that session. Independently, `session/held.rs:138–158` requires mounted interfaces, no thread placement, empty `cache_below` and empty `passes`. Rattle's settings violate these requirements. Dropping those inputs to reach the fast path would change the check.

The [private worker](../adr/0011-held-trial.md) keeps one named module and declines changes to the project around it. Supporting broader edits needs a trial-only session over the same project resolver and root set. For each revision rebuild the edited module and affected consumers with fresh generated pieces and host tables, releasing the previous request's arenas. Return the input digest, complete diagnostics and phase counters. Time Rattle parsing, dependency/interface loading, obligation generation, AnTT parsing, module reads, elaboration and reporting separately, including worker-thread work.

Key the environment by compiler and logic contents, target, flags, graph, dependency artifacts and source identities. Discard it on a mismatch, cancellation without acknowledged cleanup, resource failure or protocol error. Check the current snapshot again before publishing. Compare every supported edit class with a fresh trial before enabling the worker. Explicit verification and candidate application must continue to use fresh theorem checks.

## Reproduce

Use the installed pinned toolchain with its matching goal reader, a local Docker image and both project directories. Fixture edits occur only in temporary archives. The `--changes` probe makes an independent copy of the installed toolchain, which can require about 4 GiB of temporary space on filesystems without copy-on-write. Run the probes serially.

```sh
export RATTLE_ROOT="$HOME/projects/rattle"
export PROOFLINE_TOOLCHAIN="$HOME/.local/share/rattle-lsp/toolchains/3237c1496"
npm ci --ignore-scripts
npm run build
node dist/tools/bench-incremental.js 30
node dist/tools/bench-incremental.js --changes
bash tools/bench-check.sh --stages
```
