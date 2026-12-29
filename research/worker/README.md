# Retain an answer module between trial edits

This experimental checker is specific to [Rattle 3237c1496](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56).
It only reports the current hole in a selected proof. See [ADR 0011](../../docs/adr/0011-held-trial.md) for when to fall back to an ordinary trial.

## Build and compare

Start from a trusted, matching [release toolchain](../../docs/adr/0003-build-inputs.md) and an exported AnTT executable from the same sources.
The build uses the upstream repository's Git objects, an existing Linux amd64 `debian:bookworm-slim` Docker image, Bash, Python 3 and Rust nightly 2026-08-15 with the `x86_64-unknown-linux-musl` target.
Cargo must already have the upstream dependencies cached for offline use. The build uses one Cargo job and two Docker CPUs.
Use an empty absolute directory outside the Rattle checkout. Keep the installation and the resulting profile read-only while a consumer is running.

```sh
export RATTLE_ROOT="$HOME/projects/rattle"
export PROOFLINE_TOOLCHAIN="$HOME/.local/share/rattle-lsp/toolchains/3237c1496"
export ANTT_BIN="$HOME/.local/share/rattle-lsp/target/debug/antt"
export CHECKER_BUILD="$(mktemp -d)"
bash research/checker/build.sh --worker
python3 -B research/worker/check.py
```

If a worker stops before its first reply, run the same check with
`SIDEFANG_TRIAL_DEBUG=1` to trace startup, the report checks and the first
reply on stderr. The trace never goes on the diagnostic stream.

The build archives the pin, generates the Rattle objects with the matching release, applies [the session patch](trial.patch) and [facade observer](serve.rs) to the private export, then links a separate compiler.
The AnTT kernel identity depends on that image. Build its checked logic and standard contracts together. Never copy another compiler's checked cache into this profile.
The [manifest](manifest.py) binds the worker binary to these inputs, the observer, the adapter and the release. Rebuild in a new directory after any of them change.
The manifest checks a local installation for accidental changes. It is neither a signature nor a way to authenticate arbitrary binaries.

[The comparison](check.py) constructs isolated snapshots of `vec/app` and `separate/c` from that archive.
For each fixture it runs four ordinary, uncached release trials. It then replays the same texts through a single worker and requires byte-for-byte agreement with the reconstructed CLI diagnostics.
An extra edit before the answer must produce no frame. Run `python3 -B research/worker/test_worker.py` for the portable decoder and input checks.

To check a real Neovim session, build the server with `npm run build`, set
`SIDEFANG_WORKER_BUILD="$CHECKER_BUILD"` in its environment and run
`nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/held.lua'`.
The test changes the binder twice in an unsaved buffer, checks the updated
goals and diagnostics, and verifies the absence of a theorem sign.

## Live edit feedback

With a configured worker and the pinned suite environment, run `node dist/tools/bench-held.js --live`. Add `vec/app` or `separate/c` to select one project. The benchmark sends five distinct texts through ordinary trials and repeats them in one editor session. It compares the complete published diagnostics and returned issues for each text. These are LSP timings and exclude editor debounce and rendering.

- The first open hole starts the private worker after an ordinary trial.
- A binder edit during startup takes the ordinary path in its own private snapshot. It can still take seconds. The two processes may overlap during startup, so budget for both containers.
- The benchmark polls the cached result every 250 ms until the worker is ready. `readyObservedMs` measures from the first ordinary diagnostic to observed readiness, including the intervening edit. It can exceed the actual bootstrap time.
- A Unicode edit takes the warm path. Parenthesizing the hole requires a fresh trial. Restoring a supported shape uses the same worker with a consecutive sequence number.

For the longer warm comparison run `node dist/tools/bench-held.js 30` separately. That benchmark intentionally waits for startup on its first edit.

### Editor protocol

In a `proofline/goals` request with `remaining: true`, use `live: true` for an automatic proof edit. A cursor-only request with `cachedOnly: true` may join the selected owner's pending check or read its completed result. A cache miss has `cachedMiss: true` and cannot start a checker or driver. The `worker` field describes availability (`disabled`, `starting`, `ready`, `unavailable`, `unsupported`). Only `held` identifies results produced by the worker. Explicit verification and candidate checks use a separate, fresh snapshot.

A trial selected with `--only` replaces that owner's diagnostics. The server keeps up to eight owners within the same strict revision. Identical diagnostics from different owners appear once. Overlapping claims block candidate application. An input change expires all reports. A file with several holes can use ordinary trials and cached navigation. The retained worker still requires a single supported hole.

## What is retained

The [runner](../../tools/run-trial-worker.sh) starts one Linux process tree for an immutable snapshot. It rejects precomputed dependency bundles.
The ordinary trial loads the generated modules, interfaces, checked logic and dependency contracts. The facade keeps that attempt's resolver and options.
AnTT checks the selected named module with the same imports and a separate hand of the kernel for each text. The I/O thread receives reports and releases them before waiting for the next request.
Errors use the facade's own span placement and rendering. A request outside the supported scope ends the stream.

Only a simple assignment such as `answer = λ known. ?goal;` is eligible.
The field name, indentation and final semicolon must stay fixed. The expression
can contain letters, numbers, spaces, tabs, apostrophes, underscores and dots,
and must end with one hole. Brackets, comments and new hyphenated names use
a fresh process because they can affect other modules or the compiler's
[selection of generated names](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/compiler/proving/prover/src/theorem/words.rt).

## Transport

One request may be outstanding. Lines below use literal tabs, ASCII decimal fields and a single LF. The payload immediately follows the header without a terminator.

```text
edit    sequence    bytes
hole    sequence    source    start    end    bytes    rss    peak
```

* Requests start at 1. Send the entire UTF-8 proof file, at most 1 MiB. The first text must match the snapshot exactly.
* A reply contains the original UTF-8 diagnostic including notes, at most 256 KiB. The source field is the lowercase hexadecimal SHA-256 of the eight-byte little-endian byte length followed by the file bytes, as in the AnTT envelope.
* The range is a half-open pair of UTF-8 byte offsets in that file. Memory samples are the Linux process's current and high-water resident sizes in KiB.
* EOF, an invalid frame or a mismatched source requires a new trial. A reply never establishes theorem success. The initial ordinary command still prints its diagnostic to stderr when the worker exits.

For the editor's measurement boundary, see [edit to diagnostic](../../docs/research/incremental-checking.md).
