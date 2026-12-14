> 归档（2026-12-13）：判定为**已实现**。一次性批次或审查修复工作单已完成并合入主干。

# Batch 113 permission identity fixes

Close the confirmed Agent, MCP grant, and delegation gaps from the batch 113 review. The target is working behavior in the existing Host and settings paths, with the unified permission service continuing to make live decisions under C-08, C-09, and C-11.

- A plugin-started round keeps its Agent audience and its originating plugin's authority. Feed content requires the plugin's own live `feed:read` permission. Discovery, dispatch, and effect checks use both the Agent and plugin decisions. Cover a real Feed content read through a plugin-started round, including loss of authority while a call is pending.
- MCP action settings, authorization, and revocation use the exact provider plus capability in the existing scope and client grant. The provider ID is the stable plugin UUID or system provider ID. A grant for one provider cannot affect a same-named action from another. Pre-1.0 bare MCP keys have no compatibility path.
- Delegation preserves the trusted person entry verified by the Host. Every other call must also pass the live permission checks of its intermediary plugins. Cover trusted and nonhuman caller paths, including nested delegation and a revoked grant before a write.
- Revoking a stored MCP action allow is the same operation as turning that action off. D-13 specifies both explicit project ticks and automatic coverage but gives no precedence rule for an individual untick while automatic coverage is on. Report the effective access in settings and leave precedence to a product decision.

Verify each change with a behavioral regression, link security coverage to S-08, S-15, or S-partition-isolation, and run the related tests with the isolated runner after `MOLIS_WORK_SLOT=off pnpm build`. Run the security files twice and check health, package boundaries, CI lint, and secrets. No action or plugin payload changes are required.

## Verification

All seven targeted regression cases passed. The full build and the health, package boundary, lint, and secrets gates passed. Of 35 related test files, 17 passed in full. The nine security-invariants files and the Agent composition suite ran twice. Broader integration cases remain unverified on this host because macOS refused the nested plugin sandbox and denied process inspection for the local MCP process cleanup test.
