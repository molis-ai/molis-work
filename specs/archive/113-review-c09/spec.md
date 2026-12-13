> 归档（2026-12-13）：判定为**已实现**。一次性批次或审查修复工作单已完成并合入主干。

# Batch 113 review · cancellation at the owner

The reviewed Agent and MCP paths at `391135e54a` still have the reported behavior in this worktree and at the remote main tip `68a9fbd31d`. This repair follows decisions 88 (C-09, D6, A7), 90 and 91, and §5.4 A-63 of the slimming specification.

- **Delegations.** Pass the original final caller/work check into the permission owner's synchronous grant transaction. Compare the stored revision, including a missing row, before replacing either an allow or a deny. A stopped caller, an ending work item or a competing grant must leave the winning record intact.
- **Project MCP.** Carry the action's signal, async recheck and final synchronous check through management and into credential, transport and configuration effects. Serialize saves for the same server, read its current configuration when a queued save begins, and keep the exact version requirement when binding credentials. Resource cleanup must release provisional credentials and transports on failure.
- **Plugin Agent and Schedule.** Hand the intact task to the runtime's original-text delivery path. Return the session, run and phase when interaction is needed. Only a completed round provides answer text. A waiting round keeps its original cancellation and installation authority until it ends. Schedule handles a wait separately from a completed reply or a failure. The existing Agent control and review owners handle subsequent interaction.
- **Partition revocation.** Item 5 is held. S-18 explicitly requires the current cross-project and Home abort. Narrowing that rule requires an explicit revision of the invariant.

Verify with controlled interleavings at the real permission and MCP owners, persisted state and transport observations, a real plugin round and its original material, and Schedule's wakeup path. Run the workspace and bundled-plugin builds, related test files (security files twice), health, package boundaries, CI lint and secret checks in the isolated worktree. No Git writes or live Home operations.
