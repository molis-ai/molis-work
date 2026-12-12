> 归档（2026-12-08）：本专项已完成或已由第 113／113.1 批吸收替代，仅作历史设计参考，不再作为现行开发依据。

# 113 wave 4 · Dataset, Risk, Cognia and Lingguang

状态：待联调验收（2026-12-05）。端口与浏览器用例交统筹复跑。

This slice implements the four plugins' part of 113-6 on the X1 host refresh contract.

## 验收标准

1. **BCDR-01** Delivery. Register each participating view and search source. Dataset and Cognia reread local state on manual refresh or a scoped write notification. Risk also revalidates on visibility to pick up Schedule review changes. Lingguang revalidates its stage, island and side views when shown. Use the host's settled-command invalidation for declared topics, including search when indexed data changes. Preview-only operations and nested delegates must avoid duplicate notifications. Preserve the existing model-availability signals.
2. **BCDR-02** Reads. Publish `PageRequest` / `Page` for table summaries and snapshots, filtered risks and link candidates, knowledge materials and search, and kept sparks. Use stable cursors and return a null cursor at exhaustion. Keep service-owned search, file and workflow contracts intact. HTTP, MCP and page callers consume the same action. Pages must reach later records, preserve filters and handle an overtaken read.
3. **BCDR-03** Editing. A refresh updates the visible directory and relevant detail without replacing local edits, switching fixed revisions or resetting a person's current selection. Dispose subscriptions with the view. Retain input debounces, autosave and progressive table rendering.

Changes belong to the four plugin packages, their existing tests and affected contract consumers. Apart from the two host changes below, the host, other plugins, import safety boundaries and storage formats are outside this slice. Verify with `pnpm build`, `pnpm api:update`, `pnpm health:check`, `pnpm typecheck:tests:check` and individual test files using Node 24.15. Record any browser, port or security-invariant exceptions in the handoff.

Host changes, made because these four plugins now announce their search changes and search stops re-listing them on each query: search hears the `search` topic as the owner raises it (`ShellEvents.raised`), before batching and the subject proof, so the next search after a command sees the change; and a sync round that applies rows for an installation declaring a search source also notifies `search`, decided from the installation's declared actions, so the next search after sync sees the change too. This holds for every installation with a search source, not only these four. The unused `ShellEvents.listen()` local delivery went with it.
