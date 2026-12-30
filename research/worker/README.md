# Retain an answer module between trial edits

This experimental checker is specific to [Rattle 3237c1496](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56).
It reports up to eight open answers in the selected trial. See [ADR 0011](../../docs/adr/0011-held-trial.md) for when to fall back to an ordinary trial.

[ADR 0017](../../docs/adr/0017-grouped-trials.md) describes startup and the admission rule. A Neovim panel waits for the first ordinary trial to confirm eligible holes before starting the worker. A later edit can run alongside startup. Other clients may overlap the first trial with worker startup. Allow memory for both. Only an exact comparison with the ordinary diagnostics can enable reuse. The editor can return the ordinary result before the worker is ready.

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
New builds use `sidefang-trial-v2`. Existing `sidefang-trial-v1` installations continue to serve single holes with the original observer.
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

- This LSP benchmark omits the panel ID, so the first open hole can start the private worker alongside the ordinary trial.
- A binder edit during startup takes the ordinary path in its own private snapshot. It can still take seconds. The two processes may overlap during startup, so budget for both containers.
- The benchmark polls the cached result every 250 ms until the worker is ready. `readyObservedMs` measures from the first ordinary diagnostic to observed readiness, including the intervening edit. It can exceed the actual bootstrap time.
- A Unicode edit takes the warm path. Parenthesizing the hole requires a fresh trial. Restoring a supported shape uses the same worker with a consecutive sequence number.

To test two holes, run `node dist/tools/bench-held.js --multi`. This compares each publication and returned issue with fresh trials for both `vec/app` and `separate/c`. It changes the first binder, then both answers, including Unicode and different byte lengths. The first worker edit is reported separately from four warm edits. To choose a project and sample count use, for example, `node dist/tools/bench-held.js --multi separate/c 30`.

For the longer single-hole comparison run `node dist/tools/bench-held.js 30` separately. That benchmark intentionally waits for startup on its first edit.

### Reproduce the editor measurements

Run from the built checkout with the [pinned compiler](../../docs/guide.md#compiler-goals), matching driver, `RATTLE_ROOT` and `SIDEFANG_WORKSPACE="$RATTLE_ROOT/rattle"`. Use a clean Neovim profile. For each of `vec/app` and `separate/c`, start a fresh editor for each command.

```sh
export SIDEFANG_LIVE_CRATE=vec/app SIDEFANG_LIVE_SAMPLES=30
# Optional. Run :RattlePrepare first and record its time in a separate row.
# export SIDEFANG_LIVE_PREPARE=1
nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/live_correction.lua'
SIDEFANG_WORKER_BUILD="$CHECKER_BUILD" nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/live_correction.lua'
SIDEFANG_LIVE_CONTROL=1 nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/live_edits.lua'
SIDEFANG_WORKER_BUILD="$CHECKER_BUILD" nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/live_edits.lua'
```

Start with the worker variables unset. The first pair introduces an invalid field, types another invalid name and immediately restores the original. The second pair changes a binder at one hole. Match the full diagnostic digests by binder name across runs. Exclude the optional `primed` request and the explicit wait for readiness from the 30 automatic edits. A reported worker peak is process memory in KiB. Timings end when the current panel text and diagnostics agree in headless Neovim. They exclude physical display rendering. See [#125](https://github.com/Maokami/sidefang/issues/125) for results and misses.

### Editor protocol

For `proofline/goals` with `remaining: true`, a numeric `panel` ID gives manual and automatic checks priority over worker startup. Without a panel, set `live: true` to use an ordinary check during startup. Omit both to wait for a starting worker on the next compatible edit. A cursor-only request with `cachedOnly: true` may join the selected owner's pending check or read its completed result. A cache miss has `cachedMiss: true` and cannot start a checker or driver. The `worker` field describes availability (`disabled`, `starting`, `ready`, `unavailable`, `unsupported`). Only `held` identifies results produced by the worker. Explicit verification and candidate checks use a separate, fresh snapshot.

A trial selected with `--only` replaces that owner's diagnostics. The server keeps up to eight owners within the same strict revision. Identical diagnostics from different owners appear once. Overlapping claims block candidate application. An input change expires all reports. The limit on owner reports is independent of the number of holes in a retained trial.

## What is retained

The [runner](../../tools/run-trial-worker.sh) starts one Linux process tree for an immutable snapshot. It rejects precomputed dependency bundles.
The ordinary trial loads the generated modules, interfaces, checked logic and dependency contracts. The facade keeps that attempt's resolver and options.
AnTT checks the selected named module with the same imports and a separate hand of the kernel for each text. The I/O thread receives reports and releases them before waiting for the next request.
Errors use the facade's own span placement and rendering. A request outside the supported scope ends the stream.

The initial ordinary trial must report one to eight holes in one authored answer module and no other issues or generated goals. Each hole must occupy its own simple assignment line such as `answer = λ known. ?goal;`. The first retained check must reproduce the entire ordered diagnostic list. Later edits may change any subset of those answer lines. The worker checks the whole module again and requires the same ordered list of lines and declaration names and statuses. A missing, repeated, moved or additional hole invalidates the entire reply. Filling a hole or changing another line takes the ordinary path.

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
holes   sequence    source    start:end:bytes,start:end:bytes,...    rss    peak
```

* Requests start at 1 and end by 64, including the initial control. Send the entire UTF-8 proof file, at most 1 MiB. The first text must match the snapshot exactly.
* `hole` carries one original UTF-8 diagnostic including notes. `holes` carries two to eight diagnostics concatenated without separators in descriptor order. Each byte count covers one message. The combined payload limit is 256 KiB. The source field is the lowercase hexadecimal SHA-256 of the eight-byte little-endian byte length followed by the file bytes, as in the AnTT envelope.
* Each range is a half-open pair of UTF-8 byte offsets in that file. Memory samples are the Linux process's current and high-water resident sizes in KiB.
* EOF, an invalid frame or a mismatched source requires a new trial. A reply never establishes theorem success. The initial ordinary command still prints its diagnostic to stderr when the worker exits.

For the editor's measurement boundary, see [edit to diagnostic](../../docs/research/incremental-checking.md).
