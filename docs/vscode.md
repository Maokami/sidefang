# Sidefang in VS Code

Open a Rattle crate in one trusted window. Sidefang provides completion, hover, definitions, references, symbols and diagnostics for Rattle and AnTT. The read-only proof pane queries the same language server as Neovim. The [MCP setup for AI agents](agent-hosts.md) is independent. It reads saved files only.

## Install the local preview

Download [the VSIX and SHA256SUMS](https://github.com/Maokami/sidefang/releases/tag/v0.8.0-beta.9) or build the extension below. Check the file with `grep '  sidefang-vscode-0.1.0.vsix$' SHA256SUMS | shasum -a 256 -c -`. If using the download, build only the server with the first two commands and install the downloaded VSIX instead.

Use VS Code 1.110 or later on a desktop with a local Sidefang checkout. The VSIX contains the language client. Build the server separately. From the root of a checkout you trust, use Node 22 or 24 and npm.

```sh
npm ci --ignore-scripts
npm run build
npm ci --prefix editors/vscode --ignore-scripts
npm run package --prefix editors/vscode
```

Packaging uses Bash and fetches the pinned VS Code packaging tool through npm. In VS Code run **Extensions: Install from VSIX...** and choose `editors/vscode/dist/sidefang.vsix`.

In **User Settings (JSON)** add the following entry, replacing the example path with the absolute path to your built server. A trusted executable that starts the Sidefang LSP on standard input and output is also supported. The `sidefang` and `sidefang-mcp` commands use different protocols.

```json
{
  "sidefang.serverPath": "/absolute/path/to/sidefang/dist/server.js"
}
```

One window supports one local crate folder. Open the folder containing the crate's `BUILD` or `BUILD.bazel`, then run **Developer: Reload Window**. The extension ignores workspace settings for the server path and is disabled in Restricted Mode. Only trust folders you have reviewed. Changing the configured server requires a reload.

## Follow a goal

1. To try navigation without a compiler, open Sidefang's `engine` folder. In `src/main.rt`, use **Go to Definition** on `merge` in the first `ensures` clause. VS Code opens the AnTT specification.
2. For proof inspection, [configure the compiler driver](design.md#compiler-session) and [goal reader](guide.md#compiler-goals). Let VS Code inherit the same `SIDEFANG_*` environment as the [CLI](cli.md). A running VS Code instance may have an older environment. On macOS, start Docker and use the configured Linux driver wrapper.
3. Open the pinned Rattle example's `rattle/tests/programs/vec/app` folder. In `src/main.rt` place the cursor on the addition at line 47 and run **Sidefang: Show Proof Goals** from the Command Palette or right-click menu. Cold startup can take minutes. The pane lists focused goals first, followed by other reported obligations. It separates givens from assumptions.
4. From the source editor, run **Sidefang: Go to Proof or Source**. Select a goal if prompted. The addition links to the answer in `proofs/Nodes.antt`. Run the same command on that answer to return. Jumps require a precise operation anchor and an existing answer in the same crate.
5. Edit the answer without saving. Run **Sidefang: Check Remaining Goals** to include the edited answers in the trial. This can show diagnostics even when the selected function has no reported goals.
6. With a reported hole selected in AnTT, run **Sidefang: Review a Proof Candidate** and enter a single-line term. Sidefang shows the owner, binding context, proposed replacement, elapsed time and a temporary result. This client reads the [shared review](adr/0021-review-evidence.md) and requests no edit. Multi-proposal selection, application and receipt replay in an editor currently require Neovim. You can also use the [CLI](cli.md) to verify a saved change.

The pane is a snapshot of the requested file and position. Moving the cursor cancels an outstanding request. Edits to an open crate source or a detected file change invalidate displayed results. Refresh after changing dependencies outside the crate, the environment or the compiler. A cancelled request can still finish inside the server. No command here applies an edit or issues a crate verification verdict. To check saved work under dependency contracts use [`sidefang verify`](cli.md).

## Test the client

Run `npm test --prefix editors/vscode` for compilation and focused tests. With the server built and VS Code installed, run `bash editors/vscode/test/host.sh` for an isolated Extension Development Host test. It uses a temporary settings profile and a disposable copy of `engine`. It exercises navigation, unsaved position changes, a real goal request and invalidation without invoking Docker.
