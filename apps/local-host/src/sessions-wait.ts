import { SESSIONS_HISTORY_PERMISSION, sessionsErrors } from "@molis-ai/molis-work-contracts/services/sessions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { externalSessionChecker, type OwnedConditionChecker } from "@molis-ai/molis-work-service-agent-host";
import { declaredAndHeld } from "@molis-ai/molis-work-service-permissions";
import type { MolisWorkLocalHost } from "./project-host.js";

/**
 * What a step waits for when it waits for a session of another tool (115-12). The rounds that follow the project's sessions find what is new;
 * a look asks them, so waiting starts no tool and calls no model. The wait names a session and nothing else, so its right to look is proven
 * anew each time, after a restart too: the plugin still holds the person's word on conversations (the Assistant needs none), and the project's
 * sessions are still open to its AI.
 */
export function externalSessionWait(localHost: Pick<MolisWorkLocalHost, "permissions" | "sessions">): OwnedConditionChecker {
  const follows = () => {
    const { sessions } = localHost;
    if (!sessions) throw sessionsErrors.source_unsupported("Sessions service is not running", { key: "common.error.unavailable" });
    return sessions.service.follows;
  };
  return externalSessionChecker({
    async authorize({ plugin_id, project_id }, session_key) {
      const service = localHost.permissions?.service;
      if (plugin_id !== ASSISTANT_PLUGIN_ID && !(service && declaredAndHeld(service, plugin_id, project_id, [SESSIONS_HISTORY_PERMISSION]))) throw sessionsErrors.not_allowed("The plugin may not read external sessions", { key: "common.error.forbidden" });
      await follows().assertAwaitable(session_key, project_id);
    },
    look: async (_scope, session_key, seen) => follows().awaited(session_key, seen),
  });
}
