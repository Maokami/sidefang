# ![Sidefang — A proof workbench for humans and AI agents.](docs/brand/banner.png)

**Sidefang — A proof workbench for humans and AI agents.**

Follow a [Rattle](https://github.com/rattle-foundation/rattle) operation to the condition it must satisfy and the AnTT proof that explains why it holds. Ask an agent to try another proof, inspect what changed, then check the saved program yourself.

[**Try the browser demo**](https://maokami.github.io/sidefang/) · [Try locally](#try-it-locally) · [한국어 안내](docs/start.ko.md) · [Upgrade from Proofline](docs/migration.md)

**[Can Sidefang help build itself?](docs/self-development.md)** We used Sidefang to catch a conflicting result in its own Rattle rule for reviewing proof candidates. On main, [review two proposed proofs in Neovim](docs/self-development.md#review-proposals-in-neovim) and recheck the one you choose. [Hand a hole to an agent](docs/agent-tasks.md), [find a helper](docs/research/lemma-search.md) or [read a PR summary](docs/pr-review.md).

| Where you work | Start here |
| --- | --- |
| [Neovim](docs/guide.md) | [Install](docs/guide.md#install) and edit a proof alongside the source with live goals, a timeline and a diff. |
| [VS Code](docs/vscode.md) | Install the preview VSIX and point it at the local server. Inspect goals on demand and jump to an answer. |
| [Terminal or CI](docs/cli.md) | [Compare two saved revisions](docs/proof-review.md), check competing answers, or replay a verification. |
| [AI agent](docs/mcp.md) | [Connect a local MCP client](docs/agent-hosts.md) to one crate. Let it read goals and optionally try a term without editing your files. |

The editors can see unsaved text. CLI and MCP read saved files. **A candidate can pass while the saved program still contains a hole.** Review the edit, save it, then run `sidefang verify` or `:RattleVerify`. A successful check covers the selected crate under its dependencies’ contracts.

## One line, four proof obligations

```rust
total += self.children.at(index).sum();
```

[Select `+=`, `at` or `sum()` in the interactive example](https://maokami.github.io/sidefang/#overflow_add-total). It runs Sidefang’s Rattle resolver on a recorded compiler trial, with no installation.

In [`Node::sum`](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/vec/app/src/main.rt#L47), `total` is a `u8`. What keeps the addition from overflowing?

With the [compiler tools](docs/guide.md#compiler-goals) and [driver](docs/design.md#compiler-session) installed, place the cursor on `+=` and press `\w`. Sidefang opens the [AnTT proof at line 70](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/vec/app/proofs/Nodes.antt#L70) and shows the goal alongside it. Move to `sum()` to see the two obligations for the recursive call.

![Actual Neovim session with the addition in main.rt, its proof in Nodes.antt and the overflow goal in the Infoview](docs/workbench.png)

Change a precondition and use [`\R` to find proofs to revisit](docs/guide.md#revisit-proofs-after-an-edit). In the panel, [`E` compares written names with the printed AnTT term](docs/guide.md#trace-one-answer).

The Infoview shows a **compiler trial**. Run `:RattleVerify` for a fresh crate theorem under dependency contracts. [What the results mean](docs/design.md#compiler-evidence)

## Try it locally

Explore Sidefang’s own [Rattle resolver](engine/src/main.rt#L5) and [AnTT specification](engine/specs/Lib.antt#L110). You need **Node.js 20+** and **Neovim 0.11+**. The demo runs in a separate Neovim session with the bundled WebAssembly resolver. It needs no Docker or Rattle installation.

```sh
git clone https://github.com/Maokami/sidefang.git
cd sidefang
npm ci --ignore-scripts --include=dev
npm run demo
```

1. The cursor starts on `merge` in a Rattle contract. Press `gd` to open its AnTT definition.
2. Press `Ctrl-O` to return. Use `\?` for shortcuts or `\` then Space for actions.
3. Quit with `:qa`. To use Sidefang in your own setup, follow the [installation guide](docs/guide.md#install).

To check Sidefang’s own engine from a terminal, follow [your first saved verification](docs/first-check.md) or [한국어 안내](docs/first-check.ko.md). On main, `bin/sidefang doctor --crate engine` checks the saved inputs and local setup without starting a compiler.

## Review a proof with an agent

Suppose an agent changes a proof and verification passes. Did the proof improve, or did the contract get weaker? [Configure the CLI](docs/cli.md), then compare two saved crate directories and inspect the changed assumptions and answer fields. The comparison can report gaps in coverage. Read the source diff as well.

```sh
sidefang review --base "$BASE" --crate "$HEAD" --verify
sidefang verify --crate "$HEAD" --receipt > check.json
sidefang replay check.json --crate "$HEAD"
```

The last command checks that the recorded inputs still match and runs the checker again. A JSON file alone cannot establish success. [How replay works](docs/cli.md#record-and-replay-a-saved-check)

## Choose what to install

| I want to… | Set up |
| --- | --- |
| Follow contracts, specifications and proof references | [Source navigation](docs/guide.md#install) with Node and the included Wasm resolver |
| See generated goals, search helpers and try a term in a proof hole | [Goal toolchain](docs/guide.md#compiler-goals) for trusted projects |
| Match individual operations where possible and inspect typed calls | [Compiler driver](docs/design.md#compiler-session) alongside the goal toolchain |
| Query saved goals or try a proof from a terminal or agent | [CLI preview](docs/cli.md), [JSON schema](schema/cli-v1.json) and [MCP proof workflow](docs/mcp.md) · [VS Code and Claude Code setup](docs/agent-hosts.md) |
| Check standalone AnTT projects | [Upstream AnTT language server](docs/guide.md#optional-antt-checker) |

**Development preview.** Source links are inferred. A compiler can report only a line for some operations. Fresh checks after proof edits can take seconds. [Limits](docs/guide.md#limits) · [Roadmap](docs/roadmap.md)

## Inside Sidefang

The resolver and [goal reader](goal-reader/src/main.rt) are written in Rattle, with specifications and proofs in AnTT. A TypeScript server handles LSP requests and a Lua plugin manages the Neovim views. [Design and proof coverage](docs/design.md) · [Decisions](docs/adr/README.md)

[Architecture review](docs/research/tooling-architecture.md) · [Contribute](CONTRIBUTING.md) · [Releases](https://github.com/Maokami/sidefang/releases) · [CI](https://github.com/Maokami/sidefang/actions/workflows/ci.yml) · [Engine checks](https://github.com/Maokami/sidefang/actions/workflows/engine.yml) · [Apache 2.0](LICENSE) · [Notices](NOTICE)
