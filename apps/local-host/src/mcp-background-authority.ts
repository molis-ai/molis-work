import { requireSynchronous, type ActionCallContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { assertMcpActionAuthority, mcpGrantErrors, resolveMcpActionContext } from "./mcp-client-calls.js";

type ActionGrantRow = Omit<ActionView, "availability">;

/**
 * Opt-in by an actual MCP transport: keep the client's stable identity for work it started after the call returns, not its socket. Every
 * later check asks the permission service again, so the person turning the client's switch off or the action off stops it there (C-09).
 */
export function mcpBackgroundAuthority(caller: ActionCallContext, permissions: () => Pick<UnifiedPermissionService, "check"> | undefined,
  catalog: readonly ActionGrantRow[], inspect: (caller: ActionCallContext) => Promise<readonly ActionGrantRow[]>, assertHost: () => void): NonNullable<ActionCallContext["retain_background_authority"]> {
  return (references, additionalPermissions = []) => {
    caller.signal?.throwIfAborted(); requireSynchronous(assertHost());
    const pinned: readonly ActionReference[] = references.map(ref => Object.freeze({ ...ref }));
    const required = Object.freeze([...new Set(additionalPermissions)]);
    if (!required.every(permission => caller.permissions.includes(permission))) throw mcpGrantErrors.permission_revoked("不能保留当前未授权的权限");
    const retained = { ...caller, signal: undefined };
    const checkPermissions = (views: readonly ActionGrantRow[]) => {
      const permitted = resolveMcpActionContext(retained, views, permissions()).permissions;
      if (!required.every(permission => permitted.includes(permission))) throw mcpGrantErrors.permission_revoked("后台任务所需的原授权已撤销");
    };
    let currentCatalog = catalog;
    const check = () => {
      requireSynchronous(assertHost());
      checkPermissions(currentCatalog);
      for (const reference of pinned) {
        requireSynchronous(caller.assert_authority_current?.(reference));
        assertMcpActionAuthority(retained, currentCatalog, permissions(), reference);
      }
    };
    check();
    return Object.assign(async () => {
      check(); currentCatalog = await inspect(retained);
      checkPermissions(currentCatalog);
      for (const reference of pinned) {
        await caller.validate_authority?.(reference);
        assertMcpActionAuthority(retained, currentCatalog, permissions(), reference);
      }
      check();
    }, { assertCurrent: check });
  };
}
