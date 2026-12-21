import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { LOCAL_JSON_CONTROL_BYTES } from "./native-plugin-http.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import { charactersActions } from "@molis-ai/molis-work-module-characters";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { invokePersonPageAction } from "./person-action-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { matchesNativePluginPrefix, readNativePluginJsonBody, writeNativePluginJsonResponse } from "./native-plugin-http.js";

const PREFIX = "/api/platform/characters";

type Body = Record<string, unknown>;
interface CharacterRoute {
  readonly method: "GET" | "POST" | "PUT";
  /** The path under the prefix; `([^/]+)` is the draft's id. */
  readonly path: RegExp;
  readonly action: ActionDefinition;
  input(body: () => Body, id: string): unknown;
}

const a = charactersActions;
const editable = (body: Body) => ({ title: body.title, instructions: body.instructions,
  host_tools: body.host_tools, ...(body.action_tools === undefined ? {} : { action_tools: body.action_tools }) });
/** The page's addresses, each the person's own Characters action; the action checks what it is given. */
const ROUTES: readonly CharacterRoute[] = [
  { method: "GET", path: /^\/actions$/u, action: a.actions, input: () => ({}) },
  { method: "POST", path: /^\/imports\/discover$/u, action: a.discover, input: body => body() },
  { method: "POST", path: /^\/imports$/u, action: a.import, input: body => body() },
  { method: "POST", path: /^\/imports\/file$/u, action: a.importFile, input: body => body() },
  { method: "POST", path: /^\/originals\/([^/]+)\/file$/u, action: a.sourceFile, input: (body, id) => ({ ...body(), id }) },
  { method: "POST", path: /^\/execution$/u, action: a.execution, input: body => ({ character_id: body().character_id }) },
  { method: "POST", path: /^\/execution\/native$/u, action: a.launch, input: body => body() },
  { method: "GET", path: /^\/originals\/([^/]+)\/runs$/u, action: a.runs, input: (_body, id) => ({ id }) },
  { method: "POST", path: /^\/originals$/u, action: a.create, input: body => ({ title: body().title, instructions: body().instructions, host_tools: body().host_tools,
    ...(body().action_tools === undefined ? {} : { action_tools: body().action_tools }) }) },
  { method: "GET", path: /^\/roles\/templates$/u, action: a.pluginTemplates, input: () => ({}) },
  { method: "POST", path: /^\/roles\/templates\/adopt$/u, action: a.adoptPluginTemplate, input: body => body() },
  // The roles (role-service-design §3, §6): the current originals, this project's members, and their defaults.
  { method: "GET", path: /^\/roles$/u, action: a.rolesList, input: () => ({}) },
  { method: "POST", path: /^\/roles\/content$/u, action: a.content, input: body => ({ role: body().role }) },
  { method: "POST", path: /^\/roles\/defaults$/u, action: a.defaults, input: body => body() },
  { method: "POST", path: /^\/members$/u, action: a.memberAdd, input: body => ({ character_id: body().character_id }) },
  { method: "PUT", path: /^\/members\/([^/]+)$/u, action: a.memberSave, input: (body, id) => ({ ...body(), member_id: id }) },
  { method: "POST", path: /^\/members\/([^/]+)\/section$/u, action: a.memberSection, input: (body, id) => ({ ...body(), member_id: id }) },
  { method: "POST", path: /^\/members\/([^/]+)\/state$/u, action: a.memberState, input: (body, id) => ({ ...body(), member_id: id }) },
  { method: "PUT", path: /^\/originals\/([^/]+)$/u, action: a.update, input: (body, id) => ({ id, ...editable(body()) }) },
  { method: "POST", path: /^\/originals\/([^/]+)\/state$/u, action: a.state, input: (body, id) => ({ id, state: body().state }) },
];

function matchRoute(method: string | undefined, path: string): { route: CharacterRoute; id: string } | undefined {
  for (const route of ROUTES) {
    const match = route.method === method ? route.path.exec(path) : null;
    if (match) return { route, id: match[1] ?? "" };
  }
  return undefined;
}

/** How the door calls an action: as the person, in one project, until `signal` ends. */
export type CharactersInvoke = (signal: AbortSignal, definition: ActionDefinition, input: unknown) => Promise<unknown>;

/** The person's own call through the project's shared directory, where the Host's provider registered Characters. */
export function hostCharactersInvoke(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, projectRef: LocalHostProjectReference): CharactersInvoke {
  return (signal, definition, input) => invokePersonPageAction(localHost, projectRef, definition, input, signal);
}

/**
 * The Characters page's door (CHR-1): each address invokes the person's own Characters action in this project. A request that
 * ends early cancels its call.
 */
export async function handleCharactersHttp(request: IncomingMessage, response: ServerResponse, url: URL, invoke: CharactersInvoke): Promise<boolean> {
  if (!matchesNativePluginPrefix(url.pathname, PREFIX)) return false;
  const matched = matchRoute(request.method, url.pathname.slice(PREFIX.length));
  if (!matched) return false;
  const abort = new AbortController();
  const stop = () => abort.abort(new ActionError("actions.cancelled", "Request cancelled", { text_key: "common.error.cancelled" }));
  request.once("aborted", stop); response.once("close", stop);
  try {
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Character management requires the person", { text_key: "workbench.characters.error.personal" });
    const raw = matched.route.method === "GET" ? {} : await readNativePluginJsonBody(request, LOCAL_JSON_CONTROL_BYTES);
    const body = (): Body => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ActionError("actions.input_invalid", "Invalid character request", { text_key: "common.error.invalid" });
      return raw;
    };
    const input = matched.route.input(body, decodeURIComponent(matched.id));
    const result = await invoke(abort.signal, { ...matched.route.action, provider_id: CHARACTER_PLUGIN_ID }, input);
    writeNativePluginJsonResponse(response, { status: 200, body: result });
  } catch (error) {
    // The person reads the refusal in the page's language (decision 97), as every sibling native plugin route answers.
    writeNativePluginJsonResponse(response, localizeActionErrorResponse(error));
  } finally {
    request.off("aborted", stop); response.off("close", stop);
  }
  return true;
}
