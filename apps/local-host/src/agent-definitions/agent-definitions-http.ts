import type { IncomingMessage, ServerResponse } from "node:http";
import { dispatchNativePluginJsonHttp } from "../native-plugin-http.js";
import type { AgentDefinitions } from "./agent-definitions.js";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { localPersonCaller } from "../local-web-actions.js";
import { agentDisplayModel, displayAgentRole } from "./display-words.js";
import { promptEditor } from "./instructions.js";

/**
 * `/api/agent-definitions/*`: the prompts a person may edit and every registered role, and their edits of prompts. A prompt
 * of class `internal` is not shown here at all (neither listed nor read), and every write to one is refused. Who may save or reset is the Home's permission service's answer for the person at this page. Editing text never changes what a role may do; the Host enforces that in code, and the page says so.
 */
export async function handleAgentDefinitionsHttp(request: IncomingMessage, response: ServerResponse, url: URL, definitions: AgentDefinitions,
  permissions: UnifiedPermissionService | undefined, locale?: string): Promise<boolean> {
  return dispatchNativePluginJsonHttp(request, response, url, { prefix: "/api/agent-definitions", maxBodyBytes: 200_000,
    async handle({ method, pathname, body }) {
      const path = pathname.slice("/api/agent-definitions".length);
      const key = url.searchParams.get("key") ?? (typeof body.key === "string" ? body.key : "");
      const { prompts } = definitions;
      if (method === "GET" && path === "/prompts") return { status: 200, body: { prompts: prompts.views(locale) } };
      if (method === "GET" && path === "/roles") {
        const words = agentDisplayModel(definitions.registrations(), locale, "role");
        return { status: 200, body: { roles: definitions.roles().map(role => displayAgentRole(role, words)) } };
      }
      if (method === "GET" && path === "/diagnostics") return { status: 200, body: definitions.diagnostics() };
      if (method === "GET" && path === "/prompt") return { status: 200, body: { prompt: prompts.view(key, locale) } };
      if (method !== "POST" || (path !== "/prompt" && path !== "/prompt/reset")) return null;
      const by = promptEditor(localPersonCaller(undefined, []), permissions);
      if (path === "/prompt") return { status: 200, body: { prompt: prompts.save(key, String(body.body ?? ""), by, locale) } };
      return { status: 200, body: { prompt: prompts.reset(key, by, locale) } };
    },
  });
}
