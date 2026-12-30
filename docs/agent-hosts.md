# Use Sidefang from VS Code or Claude Code

Connect an agent to **one trusted, saved Rattle crate** over MCP. This gives the agent access to proof queries. Editor selections, unsaved buffers and the Neovim panel stay local to the editor.

For goals at the cursor and unsaved editor text, install the [VS Code extension](vscode.md) separately. The extension and this MCP server can run independently.

## Generate a server entry

Build Sidefang and [configure the compiler tools](cli.md) on the machine running the agent. From the Sidefang checkout, choose a crate and print its configuration.

```sh
crate="$SIDEFANG_WORKSPACE/tests/programs/vec/app"
bin/sidefang mcp-config --client copilot --crate "$crate"
```

Inspect the JSON and merge just the `sidefang` entry into the relevant section of your existing configuration. The command writes only to stdout. Keep the absolute paths private to this machine. Check the launch command before approving a server, especially in a checkout you received from someone else.

| Client argument | Destination | Section |
| --- | --- | --- |
| `copilot` (recommended for VS Code's Copilot harness) | Workspace-root `.mcp.json` or the user's `~/.copilot/mcp-config.json` | `mcpServers` with an explicit tool list |
| `claude` | Project-root `.mcp.json` for Claude Code | `mcpServers` |
| `vscode` | Existing editor-managed `.vscode/mcp.json` | `servers` |

Use the [Copilot format](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) for new VS Code configurations. The editor-managed format supports the deprecated Local harness. [Claude Code](https://code.claude.com/docs/en/mcp) also reads a project-root file. If both clients use that file, keep a single server definition and confirm the tools available in each client. Choosing a tool list still leaves execution subject to client approvals.

## Check the connection

1. Let the host inherit your local `SIDEFANG_*` tool paths and `PATH`, or configure the required paths explicitly on that host. The exporter copies no environment variables, credentials or permission settings. For a remote workspace, generate the entry inside the remote host or container.
2. Reload the server and request `sidefang_inventory` on the saved crate. Compare a returned proof file with your checkout before proceeding. This first request needs no compiler. The source inventory can include possible holes. Only a compiler trial can confirm one.
3. Use [the MCP workflow](mcp.md) to query a goal. To enable temporary proof checks and explicit crate verification, generate the entry again with `--checks`, review the new arguments and tool list, and restart the server. Neither tool applies edits.

Use one server process per worktree. Recreate its configuration after moving the crate or Sidefang checkout. A symlink to a crate resolves to its current target when exporting. Paths containing `${` are rejected because hosts can expand them as variables. A token from a different process or an earlier saved revision cannot authorize a check.
