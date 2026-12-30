# Startup on the saved proof path

[Issue #37](https://github.com/Maokami/sidefang/issues/37) · [Worker protocol](../../research/worker/README.md) · [Saved sessions](../adr/0018-saved-checks.md)

The optional trial worker and the ordinary checker each need local library inputs. Their AnTT kernels have different identities. A worker must build its own contracts even when an ordinary trial has already exported a bundle. The worker still rejects snapshots containing such a bundle.

## Within a private worker

For one dependency, the Rattle interface and contract commands read the same source and the outputs of **earlier** crates. Neither reads the other command's output for the current crate. The [adapter](../../tools/proof-trial.sh) starts the two commands together in one sandbox. Each reads an empty stdin. Only the theorem process reads edit frames. The dependency barrier requires both commands to finish successfully before the next crate starts.

```text
separate/c

a.interface ─┐      ┌─ b.interface ─┐
             ├──────┤               ├───── c theorem and held session
a.contracts ─┘      └─ b.contracts ─┘
```

The worker still has two CPUs, a 3 GiB memory limit and a 120 second startup watchdog. Concurrent producers can use more peak memory. An error, timeout or disagreement leaves the ordinary path responsible for diagnostics. Explicit verification always builds fresh inputs. The release checker and application observer still build each dependency sequentially.

## Reproduce

The changed script is a pinned input. Rebuild any private [worker](../../research/worker/README.md) or [application observer](../../research/application/README.md) profile against the current checkout before use. The previous manifests correctly reject an adapter change. The standard installation needs no private build.

Set `RATTLE_ROOT` to the Rattle checkout at `3237c1496`, `PROOFLINE_TOOLCHAIN` to the matching local release with its goal reader, and `SIDEFANG_WORKER_BUILD` to the matching private build. Start Docker with the local amd64 Debian bookworm-slim image available.

```sh
npm run build
node dist/test/savedEditsLive.js separate/c 20
node dist/test/savedEditsLive.js vec/app 20
```

The [replay](../../test/savedEditsLive.ts) checks three different binder spellings in three fresh ordinary sessions. It then rotates through those inputs in one saved session. Every edit changes the text and revision, rejects the old revision and must reproduce the corresponding ordinary diagnostic. Only a repeat lookup of the unchanged revision may use the cached result. The driver is disabled.

The final argument selects 1–30 warm edits per project (default 20). This fits one saved session. Run the command again in a new process for an independent startup. The warm edits within a run share one worker and three frozen inputs. They measure repeated interaction within a session. They cannot estimate cold variability across machines.

The output is JSON Lines. The environment row records the host, Node version and compiler revision. The following phases use milliseconds.

| Phase | Measurement |
| --- | --- |
| `control` | A fresh ordinary request for one of the three saved inputs with the worker disabled. |
| `first-link`, `navigation` | Resolve the AnTT cursor to a Rattle source link through the static graph, first with a new index and then on unchanged files. |
| `first-result` | The first ordinary hole diagnostic, including the claim, in a new saved session with worker startup enabled. |
| `startup` | From entry to the first `HeldTrial.run` until the worker matches the ordinary diagnostic or reports `timed-out`, `failed` or `not-started`. |
| `first-edit` | Reject the stale token and request a replacement immediately after the first result. This may use an ordinary fallback while the worker starts. |
| `warm-edit` | The same pair of requests after the original worker has become ready. Each requires a fresh numbered worker response. |
| `cached` | A repeat query against the exact same saved revision. The diagnostic must match and the trial must report reuse. |
| `summary` | Edit counts, worker peak KiB and separate sample counts, medians and nearest-rank p95 for repeated navigation, warm edits and cached queries. |

Startup overlaps the first result and can extend into the first edit. Do not add those times. Each retained edit includes the worker process's current and high-water resident memory in `rssKiB` and `peakKiB`. These exclude other processes and Docker overhead. Timings exclude editor rendering and client process startup.

A startup fallback counts toward `fallbackEdits` even if it matches the control. The first edit never enters the warm distribution. A missing ready signal, fallback after readiness, skipped check number or changed diagnostic fails the run. Partial summaries can accompany failures. Check the exit code and keep failed runs in the denominator when reporting availability.

## During startup, check the current edit

A persistent saved session, including MCP, may start a compatible worker in parallel with an ordinary diagnostic. If the next edit arrives during startup, run an ordinary trial on that edit's snapshot immediately. The same worker can still handle a later edit. Both responses must pass revision checks. A stale reply grants no verification or edit authority.

A single CLI request cannot use a later warm session, so the CLI and fixed candidate batches now skip worker startup. Live Neovim typing already used the ordinary path while starting. Explicit LSP checks can still wait for a worker. Neither the worker deadline nor the opt-in default changed.

The [two-crate test](../../test/savedQueries.test.ts) interleaves cancellation, edits and worker disposal using real child streams with controlled diagnostics. The [worker tests](../../test/heldTrial.test.ts) exercise changed dependencies, timeout and fallback. These are lifecycle checks. The following measurements run real checkers one project at a time.

## Saved session replay on 2026-12-30

Apple M4, Node 26.0.0, Linux amd64 Docker, Rattle `3237c1496`. One fresh session per crate in this run. There were three ordinary controls and 22 changed-input responses per crate, including the first result. Every diagnostic matched. Each first edit used ordinary fallback while its worker was starting. All 40 subsequent edits used the retained checker, without reusing an old response. The next 40 unchanged lookups all hit the cache.

| Crate | First source link | First diagnostic | First edit | Worker ready | Worker peak |
| --- | ---: | ---: | ---: | ---: | ---: |
| vec/app | 12.24 ms | 34.24 s | 12.05 s | 59.38 s | 1,006,088 KiB |
| separate/c | 11.60 ms | 26.67 s | 10.81 s | 60.89 s | 1,004,424 KiB |

| Phase, 20 observations each | vec/app median / p95 | separate/c median / p95 | Target |
| --- | ---: | ---: | ---: |
| Find source from a saved proof | 2.24 / 3.33 ms | 2.50 / 3.75 ms | 50 ms |
| Reopen the unchanged result | 10.48 / 14.46 ms | 8.81 / 13.39 ms | 100 ms |
| Check a warm edit | 51.73 / 79.84 ms | 43.28 / 50.42 ms | 300 ms |

Both first diagnostics missed the 10 s target. Each included the compiler's hole claim. At this host load the next edit returned before worker readiness in both projects. The [earlier measurement](https://github.com/Maokami/sidefang/issues/111) observed 35.77 s and 50.30 s for that edit. Startup costs varied too, so this comparison cannot isolate a speedup factor. The measurements exclude rendering. Each peak covers the retained worker, not both processes or the whole Docker VM. Keep the worker optional pending [#37](https://github.com/Maokami/sidefang/issues/37).

## One-shot CLI and concurrent checks

A single CLI invocation cannot reuse its worker on the next command. It now skips worker startup. With the same private profile configured, one `goals --remaining` call on a saved hole took 22.93 s on `6dfa88b` and 18.31 s after this change for `vec/app`. The corresponding `separate/c` calls took 25.42 s and 15.55 s. Both pairs returned the identical hole diagnostic and exit code 2. These are single observations in order, including process startup. Host load and caches were uncontrolled.

To check contention separately, run the two replay processes together in the same Docker VM. Each exports its own sources and starts its own checker. Check **both** exit codes before using any summary. The [issue](https://github.com/Maokami/sidefang/issues/111) tracks the concurrent run separately from the table above.

```sh
node dist/test/savedEditsLive.js vec/app 30 > vec.jsonl & vec=$!
node dist/test/savedEditsLive.js separate/c 30 > separate.jsonl & separate=$!
v=0
s=0
wait "$vec" || v=$?
wait "$separate" || s=$?
test "$v" = 0 && test "$s" = 0
```

## Earlier measurements with blocking startup

On an Apple M4 Mac running Linux amd64 Docker under translation, the private v2 worker and the release checker both used Rattle `3237c1496`. Each project had three matching ordinary diagnostics. The worker returned checks 2 and 3 after the first result. The table records one replay per project. Host load varied during the runs.

| Project | First ordinary result | Worker ready from start | First edit, including remaining startup | Next edit |
| --- | ---: | ---: | ---: | ---: |
| separate/c | 54.915 s | 101.524 s | 46.679 s | 48.9 ms |
| vec/app | 30.842 s | 53.808 s | 23.061 s | 67.2 ms |

An external timer observed the resolution of the worker's ready promise from entry to the initial `HeldTrial.run`. This overlaps the ordinary check. The other columns time saved requests, including stale-token rejection after edits. These original one-shot observations predate the separate warm distribution.

The [earlier separate/c replay](https://github.com/Maokami/sidefang/issues/37#issuecomment-8196057709) sometimes exceeded 120 seconds. Both runs above stayed under the unchanged deadline. These observations do not establish a speedup factor or guarantee that every start will complete in time. Keep the fallback and repeat the controls on a second supported compiler before enabling reuse by default.

## Independent ordinary controls on preview.4

The [official Linux x86-64 archive](https://github.com/rattle-foundation/rattle/releases/tag/v0.1.0-preview.4)
ships its own proof kit. Its compiler, checked logic and standard contracts can run ordinary
trials against **the same 3237 fixture sources**. The research command checks the pinned
version, compiler and kit manifest, verifies every kit file, and constructs a disposable
read-only layout for the adapter. No entry is added to installed profiles.

Use a fresh directory for `cases`. Set `RATTLE_ROOT` to a checkout containing commit
`3237c1496` and `archive` to the downloaded `rattle-x86_64-linux.tar.xz`. Run from Sidefang
with Docker's `debian:bookworm-slim` image already present.

```sh
cases=$(mktemp -d)
mkdir "$cases/upstream"
printf '%s  %s\n' 28c8ecdd1abdf68c17d87b962b176458b3c00cf6e19b6eb7bab692b1baa77ef8 "$archive" |
  shasum -a 256 -c - && tar -xJf "$archive" -C "$cases"
git -C "$RATTLE_ROOT" archive 3237c1496bb7566637d2bacf51c67d8c984d4e56 \
  rattle/tests/programs/separate rattle/tests/programs/vec \
  rattle/third_party/nomicon/tests/programs/vec/vec/src/lib.rt | tar -xf - -C "$cases/upstream"
python3 -B research/worker/preview4.py "$cases/rattle-x86_64-linux" --replay "$cases"
```

Omit `--replay "$cases"` for an offline kit check. The four ordinary trials each produced
one expected hole diagnostic. The Unicode edit changed the binder from `known` to `π`
and the hole from `?target` to `?wide`. The location moved from 70:33 to 70:29 in
`Nodes.antt` and from 63:34 to 63:30 in `Lib.antt`. The full diagnostic, including the
updated binder in the claim and assumptions, is compared byte for byte. These are open
goals. A retained comparison on this revision still needs a matched private worker.
