import { ActionError, PERSONAL_SPACE_PROJECT_ID, requireSynchronous, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, type PermissionRevokedEvent, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { assertMcpActionAuthority, captureMcpRevocationFence, clientActionScope, clientSubjectKey, mcpActionGrantKey, mcpGrantErrors, resolveMcpActionContext, type McpPermissionService, type McpRevocationFence } from "./mcp-client-calls.js";

type ActionGrantRow = Omit<ActionView, "availability">;
type BackgroundPermissionService = McpPermissionService & Partial<Pick<UnifiedPermissionService, "onRevoked">>;

/**
 * Opt-in by an actual MCP transport: keep the client's stable identity for work it started after the call returns, separated from the
 * finished transport socket via a dedicated `AbortController` wired to `UnifiedPermissionService.onRevoked` (`C-09`). Every later check
 * asks the permission service again and enforces the revocation fence captured at acceptance.
 */
export function mcpBackgroundAuthority(
  caller: ActionCallContext,
  permissions: () => BackgroundPermissionService | undefined,
  catalog: readonly ActionGrantRow[],
  inspect: (caller: ActionCallContext) => Promise<readonly ActionGrantRow[]>,
  assertHost: () => void,
  fence?: McpRevocationFence,
): NonNullable<ActionCallContext["retain_background_authority"]> {
  return (references, additionalPermissions = []) => {
    caller.signal?.throwIfAborted();
    requireSynchronous(assertHost());
    const required = Object.freeze([...new Set(additionalPermissions)]);
    if (!required.every(permission => caller.permissions.includes(permission))) {
      throw mcpGrantErrors.permission_revoked("Cannot keep a permission that is not granted now", { key: "workbench.mcp-access.error.revoked" });
    }
    const controller = new AbortController();
    const initialService = permissions();
    const activeFence = fence ?? captureMcpRevocationFence(initialService);
    // A retained call keeps the provider admitted at acceptance, even if a peer with the same capability becomes available later.
    const pinned = references.map(ref => {
      let providerId = ref.provider_id;
      if (!providerId) {
        const rows = catalog.filter(view => view.capability_id === ref.capability_id);
        const matches = resolveMcpActionContext(caller, rows, initialService, activeFence).allowed_actions ?? [];
        if (matches.length > 1) throw new ActionError("actions.provider_ambiguous", "Multiple action providers match", { text_key: "common.error.same-name-choice" });
        providerId = matches[0]?.provider_id;
        if (!providerId) throw mcpGrantErrors.action_revoked("The action this background task relies on is unavailable", { key: "workbench.mcp-access.error.revoked" });
      }
      return Object.freeze({ capability_id: ref.capability_id, provider_id: providerId });
    });
    const clientSubject = clientSubjectKey(caller.actor_id);
    const projectScope = caller.project_id ? permissionScopeKey({ kind: "partition", partitionId: caller.project_id }) : undefined;
    let currentCatalog = catalog;
    let revokedError: Error | undefined;
    let stopListening: (() => void) | undefined;

    const dispose = () => {
      stopListening?.();
      stopListening = undefined;
    };

    const abortForRevocation = (error: Error) => {
      if (controller.signal.aborted) return;
      revokedError = error;
      dispose();
      controller.abort(error);
    };

    const retained: ActionCallContext = { ...caller, signal: controller.signal };
    const checkPermissions = (views: readonly ActionGrantRow[]) => {
      const permitted = resolveMcpActionContext(retained, views, permissions(), activeFence).permissions;
      if (!required.every(permission => permitted.includes(permission))) {
        throw mcpGrantErrors.permission_revoked("The grant this background task relies on was revoked", { key: "workbench.mcp-access.error.revoked" });
      }
    };

    const matchesRevocation = (event: PermissionRevokedEvent): Error | undefined => {
      if (event.capability === capability.spaceCross) {
        return mcpGrantErrors.permission_revoked("The cross-space grant was revoked", { key: "workbench.mcp-access.error.revoked" });
      }
      if (event.capability.startsWith("space:use:")) {
        const target = event.capability.slice("space:use:".length);
        if (target === "all" || !caller.project_id || target === caller.project_id || caller.project_id === PERSONAL_SPACE_PROJECT_ID) {
          return mcpGrantErrors.permission_revoked("The grant for the target space was revoked", { key: "workbench.mcp-access.error.revoked" });
        }
      }
      if (event.subjectKey !== clientSubject) return undefined;
      if (event.capability === capability.clientUse && (event.scopeKey === "home" || event.scopeKey === projectScope)) {
        return mcpGrantErrors.permission_revoked("Client access is disabled", { key: "workbench.mcp-access.switch-off" });
      }
      const revoked = currentCatalog.find(view => {
        if (mcpActionGrantKey(view) !== event.capability) return false;
        const scope = clientActionScope(view, caller);
        return scope !== undefined && permissionScopeKey(scope) === event.scopeKey;
      });
      if (revoked) {
        if (pinned.some(reference => reference.capability_id === revoked.capability_id
          && reference.provider_id === revoked.provider.provider_id)) {
          return mcpGrantErrors.action_revoked("The action grant this background task relies on was revoked", { key: "workbench.mcp-access.error.revoked" });
        }
        if (revoked.action.permissions.some(permission => required.includes(permission))) {
          const permitted = resolveMcpActionContext(retained, currentCatalog, permissions(), activeFence).permissions;
          if (!required.every(permission => permitted.includes(permission))) {
            return mcpGrantErrors.permission_revoked("The grant this background task relies on was revoked", { key: "workbench.mcp-access.error.revoked" });
          }
        }
      }
      return undefined;
    };

    stopListening = initialService?.onRevoked?.(event => {
      const error = matchesRevocation(event);
      if (error) abortForRevocation(error);
    });

    const check = () => {
      if (controller.signal.aborted) {
        throw revokedError ?? (controller.signal.reason instanceof Error ? controller.signal.reason : mcpGrantErrors.permission_revoked("The grant this background task relies on was revoked", { key: "workbench.mcp-access.error.revoked" }));
      }
      requireSynchronous(assertHost());
      checkPermissions(currentCatalog);
      for (const reference of pinned) {
        requireSynchronous(caller.assert_authority_current?.(reference));
        assertMcpActionAuthority(retained, currentCatalog, permissions(), reference, activeFence);
      }
    };
    try {
      check();
    } catch (error) {
      dispose();
      throw error;
    }
    return Object.assign(async () => {
      check();
      currentCatalog = await inspect(retained);
      check();
      for (const reference of pinned) {
        await caller.validate_authority?.(reference);
        assertMcpActionAuthority(retained, currentCatalog, permissions(), reference, activeFence);
      }
      check();
    }, { assertCurrent: check, signal: controller.signal, dispose });
  };
}
