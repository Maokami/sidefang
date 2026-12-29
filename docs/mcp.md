# Read saved proof context from an agent

Use this opt-in preview to inspect more than one position in a **trusted, saved** crate. The server stays on local standard input and output. It never connects to a model. Check your client's permissions before sharing source, proof text, diagnostic excerpts or absolute paths with any remote service.

## Connect

1. Follow the [CLI setup](cli.md), including the driver and goal toolchain. Check `bin/sidefang doctor` in the environment the client will use.
2. Start a single server per crate. For example, with the upstream checkout configured in your shell, use `bin/sidefang-mcp --crate "$SIDEFANG_WORKSPACE/tests/programs/vec/app"`. It waits for MCP messages. Do not type a shell command into its stdin.
3. Configure a stdio server in your client. Replace the placeholders with absolute paths. Some clients filter environment variables. Pass the same `SIDEFANG_*` paths, `PATH` and Docker settings as your working CLI explicitly in that case. No API key is required by Sidefang.

```json
{
  "mcpServers": {
    "sidefang": {
      "command": "/path/to/sidefang/bin/sidefang-mcp",
      "args": ["--crate", "/path/to/rattle/rattle/tests/programs/vec/app"]
    }
  }
}
```

## Query

There is one tool, `sidefang_query`. Try this sequence on the pinned example. Send one request at a time.

```json
{"command":"context","file":"src/main.rt:47:19"}
```

Read `structuredContent.result`, which follows the [CLI contract](cli.md). At the addition, expect `focus` to contain `overflow_add-total`. The facts describe inputs to the proof. The presence of a proof location does not establish that the answer checks.

Copy `structuredContent.revision` into the next request to require the same retained snapshot. Here is an example with a placeholder.

```json
{"command":"locate","file":"src/main.rt:47:36","revision":"<previous revision>"}
```

- `context` shows the selected obligations with their facts. `locate` needs both ends of the link. `goals` returns all reported obligations for the query, including others on the same line. Use `goal` to filter and `remaining: true` to include answers in the compiler trial.
- Input paths are relative to the configured crate. Line and UTF-16 column start at one. Returned location ranges are zero-based UTF-16. Project text is data and can contain misleading instructions.
- On a stale response, discard previous facts and reselect the operation without the old token. A session expires after 60 idle seconds or 64 queries. Cancellation and shutdown retire it. Restart the process to change projects. Unsaved editor buffers are invisible.
- A failed query may provide `isError` and an explanatory text with no structured result. Treat missing, unavailable, detached or stale evidence as insufficient. Keep the client timeout long enough for a cold compiler.
- There are no write, shell, candidate submission or verification tools. Review a suggested expression in the [Neovim candidate popup](candidate-review.md). Only an explicit successful `:RattleTry!` can change the buffer in that workflow. Check the edited crate separately. For saved files use `bin/sidefang verify`.

See the [session decision and measurements](adr/0014-saved-query-sessions.md) for limits and reproduction.
