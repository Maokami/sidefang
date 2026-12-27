# Report one proof term from the checker

This private checker is specific to [Rattle 3237c1496](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56). It writes what AnTT concluded about one probed term before Rattle's facade turns the module report into diagnostics. [ADR 0010](../../docs/adr/0010-application-evidence.md) says what the editor may conclude from it.

## Parts

* [`application.patch`](application.patch) adds the hooks. Scoping a watched term records how each name in it was read and which declaration holds it. The facade starts a watch with each attempt and writes only the last attempt's report.
* [`observer.rs`](observer.rs) and [`facade.rs`](facade.rs) are the two new modules. Nothing they compute returns to the checker.
* [`prepare.sh`](prepare.sh) applies all three to a private export. [`build.sh`](build.sh) then links the compiler, regenerates its standard contracts and writes the [manifest](manifest.py).
* [`native.rs`](native.rs) runs the same observer over a plain AnTT project, without Rattle.

## Build

Use an empty absolute build directory, a checkout of the pin, a matching
[toolchain](../../docs/adr/0003-build-inputs.md) and the AnTT binary built from it.
The build needs a local Linux amd64 `debian:bookworm-slim` image, Python 3,
Rust nightly 2026-08-15 with the `x86_64-unknown-linux-musl` target and an
offline Cargo cache of the upstream dependencies.

```sh
export RATTLE_ROOT=/absolute/rattle-checkout ANTT_BIN=/absolute/bin/antt
export PROOFLINE_TOOLCHAIN=/absolute/toolchain CHECKER_BUILD="$(mktemp -d)"
bash research/checker/build.sh --application
export SIDEFANG_APPLICATION_BUILD="$CHECKER_BUILD"
```

Rebuild in a new directory after a change to the patch, the observer, `tools/proof-trial.sh` or the release. [The runner](../../tools/run-application.sh) checks the manifest before and after each trial.

## Compare search and checker

```sh
npm run build
bash research/application/check.sh --rattle
RATTLE_ROOT=/absolute/rattle-checkout bash research/application/check.sh
nvim --headless -n -i NONE -u nvim.lua -c 'luafile test/unfinished.lua'
```

The Rattle check creates a private snapshot of `vec/app` from the compiler build
and selects `impl-Node-sum`. The standalone check exports the pinned sources and builds an AnTT observer
in a temporary directory and checks the same terms outside Rattle. It parses
the Rattle facade patch but does not build or exercise that facade. The last
command exercises the editor with two unfinished proofs and the opt-in checker.

Each row gives the checker's answer, the resolved names, the goals inside the term and whether a search for the hole's exact conclusion finds the declaration. The command fails on any difference from the expected answers.

## Report

The environment variable `SIDEFANG_APPLICATION` holds a module name and two UTF-8 byte offsets, separated by tabs. They must delimit one `{! term !}`. `SIDEFANG_APPLICATION_REPORT` names the file to write, at most 1 MiB of JSON with schema `sidefang.application.v1`.

* `source` is AnTT's `sha256:` digest, taken over the text's length as eight little-endian bytes followed by the text.
* `decls` holds the declaration around the term, its status, the goals inside the range as AnTT's `goal_json` prints them, and the places of errors and of probes that were not judged. `strays` counts other declarations with a goal in that range.
* `counted` marks a goal without its text, and `cut` one met before a limit stopped the run.
* `names` lists each name with the items it can still mean. `local`, `projection` and similar kinds have no item. `refused` marks text that the scope checker could not read.

A missing file means no answer. Two attempts with different reports leave an empty file.
