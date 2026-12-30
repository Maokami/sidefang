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
node dist/test/savedEditsLive.js separate/c
node dist/test/savedEditsLive.js vec/app
```

The [replay](../../test/savedEditsLive.ts) compares each diagnostic with an ordinary control on the same saved inputs. It also checks that the old token is rejected after an edit and that a query leaves the proof file unchanged. The first edit can wait for startup. The second measures reuse. A fallback that matches the control still fails the strict reuse assertion.

## Observations on 2026-12-30

On an Apple M4 Mac running Linux amd64 Docker under translation, the private v2 worker and the release checker both used Rattle `3237c1496`. Each project had three matching ordinary diagnostics. The worker returned checks 2 and 3 after the first result. The table records one replay per project. Host load varied during the runs.

| Project | First ordinary result | Worker ready from start | First edit, including remaining startup | Next edit |
| --- | ---: | ---: | ---: | ---: |
| separate/c | 54.915 s | 101.524 s | 46.679 s | 48.9 ms |
| vec/app | 30.842 s | 53.808 s | 23.061 s | 67.2 ms |

An external timer observed the resolution of the worker's ready promise from entry to the initial `HeldTrial.run`. This overlaps the ordinary check. The other columns time saved requests, including stale-token rejection after edits. The replay itself reports those request times and checks the expected sequence.

The [earlier separate/c replay](https://github.com/Maokami/sidefang/issues/37#issuecomment-8196057709) sometimes exceeded 120 seconds. Both runs above stayed under the unchanged deadline. These observations do not establish a speedup factor or guarantee that every start will complete in time. Keep the fallback and repeat the controls on a second supported compiler before enabling reuse by default.
