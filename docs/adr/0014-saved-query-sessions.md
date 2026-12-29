# 0014 · Reuse saved proof queries in one local client

**Status** Accepted. The query-only restriction is superseded by [0018](0018-saved-checks.md).

**Date** 2026-12-29

**Tracking** [#65](https://github.com/Maokami/sidefang/issues/65) · [Shared proof clients](0012-proof-clients.md)

## Context

An agent may ask for the bounds on an addition, jump to the indexing answer, then inspect two recursive-call obligations on the same line. Each one-shot command starts its own compiler. We measured that sequence on the saved `vec/app` fixture with Rattle `3237c1496`, Node 26, Neovim 0.11.6 and the amd64 Docker tools on an arm64 Mac. Attaching the LSP took 130 ms.

| Query on line 47 | New CLI process | Attached LSP |
| --- | ---: | ---: |
| Addition context | 16,959 ms | 11,763 ms |
| Indexing answer | 23,838 ms | 15.77 ms |
| Recursive call context | 24,961 ms | 23.19 ms |

This was one replay with other compiler jobs running. It isolates neither process startup nor Docker scheduling. The large difference on later requests justifies testing session reuse. The first query is still expensive. The [replay](../../tools/bench-agent.lua) compares the same owner, claims, step, answer and source locations, focus, trial evidence and available facts. It checks the saved fixture only. An LSP with unsaved overlays may legitimately disagree.

A separate live run of the local MCP adapter took 130 ms to connect, then 9,767 ms, 14 ms and 18 ms for the same three queries. This is one sequence, not a percentile. The [live test](../../test/mcpLive.ts) checks selection and revision reuse, independent of latency.

## Decision

Keep the one-shot CLI for scripts. Offer a separate [stdio MCP process](../mcp.md) for repeated reads. Use the official [TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) for transport and cancellation. Launch it explicitly with one absolute crate root. No listener, model keys, network service, edit operation or workspace selection tool. Do not load the SDK on the LSP or CLI entry path.

- One request at a time per process. Concurrent work is refused. Cancelled work loses the right to publish and retires the session. Close checker and driver on shutdown. No background daemon.
- Bind a random revision token to one retained graph. Revalidate the saved inputs before reuse and publication. Never automatically replay a pinned query after a mismatch. The next unpinned request may rebuild. Tokens expire after 60 idle seconds or 64 attempts. An old token is useless in another process.
- Retain one graph and the existing bounded compiler and trial caches. Limit incoming stdio frames to 64 KiB and the unencoded JSON result to 1 MiB. These bounds do not cap peak process memory. The host controls the compiler's resource limits. Do not keep an idle pool per project.
- The agent reads trial evidence. A person can review the exact proposed expression in Neovim, explicitly apply a successful fresh check, then verify the changed crate separately. External reports, previews and theorems keep distinct meanings.

## Alternatives and limits

Parsing Infoview text loses location precision and stale state. Reusing a user's running editor would expose unsaved work to other processes. A cross-project daemon needs separate authorization, overlay ownership and eviction policies. Keep those out of scope.

The client trusts the configured local tools and the workspace they inspect. A revision is scoped to the saved inputs observed by the server. It cannot establish a compiler's correctness or prevent the file system changing immediately after a reply. Treat proof text as untrusted project content.

## Validation

Run `npm test` for one-shot compatibility, revision expiry, changes to dependencies, cancellation, shutdown, overlap and stdio tests. With the pinned suite environment, run `nvim --headless -n -i NONE -u nvim.lua -c 'luafile tools/bench-agent.lua'` and `node dist/test/mcpLive.js`. Keep compiler and SDK startup visible. Never use a shared runner's wall time as a correctness assertion.
