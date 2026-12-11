import type { IncomingMessage, ServerResponse } from "node:http";
import { dispatchNativePluginJsonHttp } from "../native-plugin-http.js";
import type { AgentDefinitions } from "./agent-definitions.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentDisplayModel, displayAgentRole } from "./display-words.js";

/** The local Web's single person, as every other local write. */
const WEB_ACTOR = LOCAL_PERSON_ACTOR_ID;

/**
 * `/api/agent-definitions/*`: the prompts a person may edit and every registered role, and their edits of prompts. A prompt
 * of class `internal` is not shown here at all (neither listed nor read), and every write to one is refused. Editing text never changes what a role may do; the Host enforces that in code, and the page says so.
 */
export async function handleAgentDefinitionsHttp(request: IncomingMessage, response: ServerResponse, url: URL, definitions: AgentDefinitions, locale?: string): Promise<boolean> {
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
      if (method === "POST" && path === "/prompt") return { status: 200, body: { prompt: prompts.save(key, String(body.body ?? ""), WEB_ACTOR, locale) } };
      if (method === "POST" && path === "/prompt/reset") return { status: 200, body: { prompt: prompts.reset(key, WEB_ACTOR, locale) } };
      return null;
    },
  });
}
