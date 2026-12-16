import { ActionError, actionErrorFromAvailability, bindActionHandler, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, permissionScopeKey, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { OVERVIEW_KINDS, OVERVIEW_PROVIDER_ID, OVERVIEW_SUMMARY_FIELDS, overviewReadAction, type OverviewKind, type OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { overviewReaderKind, type OverviewGrant } from "@molis-ai/molis-work-service-search";
import { overviewRowsFor, type HomeOverviewPartition, type HomeOverviewSource } from "./home-overview.js";
import { activePermissionService } from "./permission-host.js";

/** Where the overview read looks: the Home and its partitions now, with Personal Space cross-space permissions read live on every call. */
export interface OverviewReadPorts {
  source(): HomeOverviewSource | undefined;
  partitions(): Promise<readonly HomeOverviewPartition[]>;
  /** Optional fallback when no Home `UnifiedPermissionService` is registered (unit tests). */
  grants?(): readonly OverviewGrant[];
}

const privateOverview = {
  available: false, code: "actions.forbidden", reason: "Overview requires the person or their authorized assistant",
  text_key: "workbench.overview.error.private",
} as const;
const PERSONAL_SCOPE_KEY = permissionScopeKey({ kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID });
const PERSONAL_SUBJECT_KEY = `space:${PERSONAL_SPACE_PROJECT_ID}`;

/** Who may read: the person, or the assistant acting for them; a project Agent, MCP client, workflow, plugin or delegated call may not. */
function availability(caller: ActionCallContext) {
  if (overviewReaderKind(caller) !== null) return { available: true } as const;
  return privateOverview;
}

/**
 * Computes the partitions the personal assistant may read right now from `UnifiedPermissionService` (D-13, C-11):
 * - Personal space's own partition is same-space.
 * - Any other project requires `space:cross` AND (`space:use:<projectId>` OR `space:use:all`) on `partition:personal`.
 * - Tick grants all summary fields permanently until the person revokes it (`C-09`).
 */
function assistantCrossSpaceGrants(
  permissions: UnifiedPermissionService,
  caller: ActionCallContext,
  partitions: readonly HomeOverviewPartition[],
): readonly OverviewGrant[] {
  const grants: OverviewGrant[] = [];
  for (const partition of partitions) {
    const decision = permissions.check({
      scope: { kind: "partition", partitionId: partition.project_id },
      subject: { kind: "assistant" },
      caller: { principal: { kind: "assistant" }, project_id: PERSONAL_SPACE_PROJECT_ID, call_id: caller.call_id },
      capability: capability.action(overviewReadAction.capability_id),
      effect: "read",
    });
    if (decision.verdict === "allow") grants.push({ partition_id: partition.project_id, fields: OVERVIEW_SUMMARY_FIELDS });
  }
  return grants;
}

/**
 * `overview.read@1` (specs/unified-partition-plugins §6.1, D-13): the person reads every partition's overview; the personal
 * assistant only what the person ticked under Personal Space › Space Settings (`space:cross` + `space:use:<id|all>` in
 * `UnifiedPermissionService`), intersected with the partitions readable now. Checked before the read and again before delivery,
 * and turning off the cross-space switch aborts an in-flight read immediately (C-09). Dormant partitions stay closed.
 */
export function overviewReadProvider(ports: OverviewReadPorts): ActionProviderRegistration {
  return {
    provider: { provider_id: OVERVIEW_PROVIDER_ID, kind: "system", title: "跨项目总览", title_text: { owner: "workbench", key: "workbench.provider.overview" } },
    definitions: [overviewReadAction],
    handlers: [{ ...bindActionHandler(overviewReadAction, async (input, caller): Promise<OverviewReadResult> => {
      const reader = overviewReaderKind(caller);
      if (reader === null) throw actionErrorFromAvailability(privateOverview);
      const source = ports.source();
      if (!source) return { items: [], next_cursor: null };
      const kinds = (input.kinds?.length ? input.kinds : [...OVERVIEW_KINDS]).filter((kind): kind is OverviewKind => (OVERVIEW_KINDS as readonly string[]).includes(kind));
      const permissions = activePermissionService(source.home);
      const revocation = reader === "assistant" && permissions ? new AbortController() : undefined;
      const stopRevoked = reader === "assistant" && permissions
        ? permissions.onRevoked(event => {
          if (event.scopeKey === PERSONAL_SCOPE_KEY && event.subjectKey === PERSONAL_SUBJECT_KEY && event.capability === capability.spaceCross) {
            revocation?.abort(new ActionError("actions.forbidden", "Personal cross-space access disabled", { text_key: "workbench.overview.error.cross-space" }));
          }
        })
        : undefined;
      const effectiveSignal = revocation
        ? (caller.signal ? AbortSignal.any([caller.signal, revocation.signal]) : revocation.signal)
        : caller.signal;
      const effectiveCaller: ActionCallContext = effectiveSignal ? { ...caller, signal: effectiveSignal } : caller;
      try {
        effectiveCaller.signal?.throwIfAborted();
        const partitions = await ports.partitions();
        effectiveCaller.signal?.throwIfAborted();
        const read = await overviewRowsFor(
          source,
          effectiveCaller,
          partitions,
          () => reader === "assistant"
            ? (permissions ? assistantCrossSpaceGrants(permissions, effectiveCaller, partitions) : (ports.grants?.() ?? []))
            : [],
          { cursor: input.cursor, page_size: input.page_size, kinds },
          { recheckPartitions: () => ports.partitions() },
        );
        effectiveCaller.signal?.throwIfAborted();
        const items = read?.items ?? [];
        return { items, next_cursor: read?.next_cursor ?? null, ...(read?.updating && { updating: true }), ...(read?.unavailable?.length && { incomplete: true }) };
      } finally {
        stopRevoked?.();
      }
    }), availability }],
  };
}
