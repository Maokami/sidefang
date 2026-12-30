# Sidefang for VS Code

Inspect the proof obligations for a Rattle operation. Read the assumptions, open the AnTT answer, and jump back to the operation. The proof view uses the local Sidefang language server and includes unsaved edits in the current crate.

## Get started

1. [Build Sidefang](https://github.com/Maokami/sidefang/blob/main/docs/vscode.md). The extension contains the client. You supply the language server and optional compiler tools.
2. Open **User Settings** and set `sidefang.serverPath` to the absolute path of your trusted checkout's `dist/server.js`. Open a single trusted Rattle crate folder and reload the window.
3. Select an operation in a `.rt` file or an answer in a `.antt` file. Right-click and choose **Sidefang: Show Proof Goals**. To include written answers in the trial choose **Sidefang: Check Remaining Goals**. Both need [compiler tools](https://github.com/Maokami/sidefang/blob/main/docs/design.md#compiler-session).

Use **Sidefang: Go to Proof or Source** for a precise link between an operation and its answer. After editing, request goals again. A trial gives no final verification verdict.

At a reported AnTT hole run **Sidefang: Review a Proof Candidate** and enter one expression. The read-only view shows the selected replacement and the local checker response. For a saved verdict, verify the crate separately.

[Setup, limitations and tests](https://github.com/Maokami/sidefang/blob/main/docs/vscode.md) · [Connect an AI agent](https://github.com/Maokami/sidefang/blob/main/docs/agent-hosts.md)
