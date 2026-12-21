import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts } from "../project-host-ports.js";
import { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { workPartition } from "./assistant-service-shared.js";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { ActionError, exactBoundActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { connectorSetupChecker, type ConnectorSetupCheckScope } from "../connectors/directory.js";
import { connectorManagementActions, type ManagedConnectorView } from "../connectors/actions.js";
import { assistantRoundActions } from "./assistant-round-actions.js";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { connectorReadyChecker } from "../connectors/access.js";
import { activePermissionService } from "../permission-host.js";
import { ASSISTANT_STORE_NAME, AssistantStore, type StoredWork } from "./assistant-store.js";

/** Restores only permission to read this session's own setup state, never an old round's general action grant. */
async function withConnectionActions<T>(home: string, localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts, scope: ConnectorSetupCheckScope, required: typeof connectorManagementActions.authorization | typeof connectorManagementActions.list, read: (actions: AgentActionClient, work: StoredWork) => Promise<T>): Promise<T> {
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  try {
    const store = new AssistantStore(db, undefined, () => activePermissionService(home));
    const work = store.list(scope.actor_id, { limit: Number.MAX_SAFE_INTEGER }).find(row => row.session_id === scope.session_id);
    if (scope.plugin_id !== ASSISTANT_PLUGIN_ID || !work || work.archived || work.continuation_hold === "stopped" || work.executor.kind !== "assistant" || work.reply_target
      || workPartition(work) !== scope.project_id) throw new ActionError("actions.forbidden", "Original assistant work unavailable", { text_key: "workbench.assistant.error.work-unavailable" });
    const grants = () => JSON.stringify([...store.disabledActions(scope.actor_id)].sort()), expectedGrants = grants();
    const current = () => {
      if (store.get(scope.actor_id, work.work_id).revision !== work.revision || grants() !== expectedGrants) throw new ActionError("actions.forbidden", "Work or grants changed during wait", { text_key: "workbench.assistant.error.work-permissions-changed" });
    };
    // The role this work carries is the round's own: its pinned version is checked by the round's guards, not again here.
    const authority = assistantRoundActions(localHost, work, () => store.disabledActions(scope.actor_id));
    const actions = await authority.actions!("prologue", { validate: current });
    const expected = required;
    const available = !!(await exactBoundActionView(actions, { ...expected, provider_id: "system.connectors" }))?.availability.available;
    if (!available) throw new ActionError("actions.forbidden", "Assistant cannot read connection status", { text_key: "workbench.assistant.error.connection-forbidden" });
    current(); const result = await read(actions, work); current(); return result;
  } finally { db.close(); }
}

/** The factory is shared by the composition root and isolated integration verification. */
export function assistantConnectionCheckers(home: string, localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts): NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["owned"]> {
  return [connectorSetupChecker(home, scope => withConnectionActions(home, localHost, scope, connectorManagementActions.authorization, async () => undefined)),
    connectorReadyChecker((scope, signal) => withConnectionActions(home, localHost, scope, connectorManagementActions.list, async (actions, work) => {
      const result = await actions.invoke({ capability_id: connectorManagementActions.list.capability_id, provider_id: "system.connectors" }, {}, signal) as { connections: ManagedConnectorView[] };
      return { connections: result.connections, paused: work.continuation_hold === "paused" || work.continuation_hold === "input" };
    }))];
}
