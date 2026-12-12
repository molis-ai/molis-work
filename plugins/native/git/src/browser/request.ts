import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { GitFactoryHost, GitHost } from "./types.js";

const uiText = globalThis.t;

const PAGE_ACTIONS = "/api/host/plugin-page-actions";

/** One page action of the Host: the way a page asks a plugin that is not its own for something (the page names no route). */
const action = (host: GitFactoryHost, capability: string, input: unknown, signal?: AbortSignal): Promise<unknown> =>
  molisWorkRequest(host.route(PAGE_ACTIONS), { body: { reference: { capability_id: capability }, input }, signal });

/** The requests Git makes on its own isolated page: Git's routes for itself, and `diff.state` via page actions. */
export function gitRequests(host: GitFactoryHost): Pick<GitHost, "request" | "diffState"> {
  const request: GitHost["request"] = (path, method = "GET", body, signal) =>
    molisWorkRequest(host.pluginRoute(path), { method, body: method === "GET" ? undefined : body ?? {}, signal, fallback: uiText.text("git.error.workspace-unreadable") });
  return { request, diffState: (reference, signal) => action(host, "diff.state", { reference }, signal) };
}
