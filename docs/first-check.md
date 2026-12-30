# Verify a saved proof for the first time

[한국어](first-check.ko.md) · [CLI reference](cli.md) · [What the checker proves](design.md#compiler-evidence)

Start with Sidefang's own [engine](../engine/src/main.rt). Its Rattle crate is named `proofline` in [BUILD.bazel](../engine/BUILD.bazel) so that its existing AnTT imports resolve. You can check the engine with just the CLI. You do not need an editor, a driver or an AI account.

## 1. Explore with no Rattle compiler

For a zero-install example, [open the recorded proof](https://maokami.github.io/sidefang/#overflow_add-total). To inspect the saved proof sources locally, use Node.js 20+ and npm in a fresh, trusted Sidefang checkout on main. Run the following from its root. The npm install can fetch packages and replaces this checkout's `node_modules`.

```sh
npm ci --ignore-scripts --include=dev
npm run build
bin/sidefang dashboard --crate engine
```

An inventory lists what Sidefang can read in `proofs/`. The engine uses helper lemmas and a default tactic, so an empty list of answer fields is possible even for a verified program.

## 2. Inspect your local inputs

Run in a new shell at the checkout root. If you already have a trusted matching installation, set `SIDEFANG_TOOLCHAIN` to its absolute directory.

```sh
export SIDEFANG_WORKSPACE="$PWD"
bin/sidefang doctor --crate engine
```

Expect exit 2 and `incomplete` on a fresh machine. Read `blockers[].action`. With no `--crate`, `doctor` only checks for local tool files. With a crate it also reads the saved target, literal BUILD graph, and the compiler and theorem inputs used for receipts. It compares their toolchain digest with the [pinned Linux distribution](adr/0003-build-inputs.md). Hashing can take a few seconds. Neither command runs a tool, installs packages or probes the Docker daemon.

| Blocker | What to check |
| --- | --- |
| `crate`, `build` | Select the directory containing the target's BUILD file. |
| `workspace`, `detached` | Set the absolute trusted workspace containing the crate and its dependencies. |
| `inputs` | Read the reported cause and check [supported source paths and BUILD rules](trial-dependencies.md#supported-build-inputs). |
| `reserved` | Rename the local target or dependency that conflicts with a pinned standard library. You can still import `@rattle//library/std`. |
| `adapter` | Restore the bundled engine and both checker scripts from the same checkout. Check execute permission on `tools/run-proof-trial.sh`. |
| `toolchain`, `reader`, `theorem-inputs`, `mismatch` | Keep your current installation intact. Try the separate installation below and select only one complete build. |
| `docker` | Check that a trusted Docker executable is on PATH. |

## 3. Choose a trusted installation

Skip the installer if preflight already reports `configured`. The saved checker runs Linux x86-64 tools in Docker, including on Apple Silicon. Check that Docker can run `linux/amd64` containers and has the local `debian:bookworm-slim` image. Driver settings are optional for this check.

**Explicit installation.** The following commands pull the Docker image, download about 1 GB, verify the pinned archive, manifest and files, and build the readers. They require Docker, Bash, curl, zstd, tar, sha256sum or shasum and several GB of free space. Keep the printed temporary directory if you need to revisit this trial.

```sh
kit=$(mktemp -d) &&
  printf '%s\n' "$kit" &&
  docker pull --platform linux/amd64 debian:bookworm-slim &&
  bash tools/install-goals.sh "$kit/release" &&
  export SIDEFANG_TOOLCHAIN="$kit/release"
```

If any step fails, stop here. The temporary path keeps the previous installation and shell startup files intact. For a persistent install, see [Compiler goals](guide.md#compiler-goals). To roll back, close this shell and remove only the temporary directory you created when it is no longer in use.

## 4. Check and replay

Run this block only when you trust the checkout, tools and local image. A successful preflight indicates compatible files. Docker availability, reader protocol and proof correctness still need independent checks. The block runs two fresh theorem checks and stores the first result outside the repository.

```sh
(
  set -e
  out=$(mktemp -d)
  printf 'Results in %s\n' "$out"
  bin/sidefang doctor --crate engine
  bin/sidefang verify --crate engine --receipt > "$out/check.json"
  cat "$out/check.json"
  bin/sidefang replay "$out/check.json" --crate engine
)
```

Look for `status: "verified"`, `proofState: "crate"` and `verified: true` in the first response, then `replayed: true` in the second. Both assume dependency contracts. If verification exits early, inspect the JSON in the printed directory. A changed source or checker can cause `stale`. Review the change and start a new check.

To measure time to first proof, use a fresh machine or disposable profile. Record OS, architecture, Sidefang commit, Node version, pre-existing caches, image and toolchain. Time steps 1–4 from dependency installation through the first successful saved verification. Record installation, preflight, verification and replay separately, including failures. Replaying the check is outside the first-proof time. A warm machine with an installed kit measures only part of this process.

## Repeat the installation test

From a trusted macOS or Linux Git checkout with the prerequisites in steps 1 and 3, run the [same test](../test/first-check.sh) as the [Linux CI job](../.github/workflows/first-check.yml).

```sh
bash test/first-check.sh
```

The test exports the current commit without local edits, uses an empty npm cache and downloads the pinned toolchain into a temporary directory. It reuses a local Linux amd64 Debian image when available. A missing image is pulled and stays in Docker. The temporary checkout, npm cache, toolchain and proof reports are removed at exit. Existing Sidefang installations and shell settings stay intact.

The log records the host, commit, Node and npm versions and prior image availability. Each stage reports its duration and cumulative seconds. Read the `verified` total for time to first proof. A successful run also matches the preflight inputs to the saved receipt, repeats the check in a second CLI process and compares both receipts. The test covers the engine under dependency contracts. It excludes getting the repository, installing system tools and starting Docker.
