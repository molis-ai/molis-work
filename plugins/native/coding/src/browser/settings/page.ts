import { errorMessage } from "../dom.js";

/** A directory the project has granted. */
export interface Workspace { readonly workspace_id: string; readonly canonical_path: string }

/** One request to Coding's own routes through the plugin frame's scoped route builder. */
export function codingRequest<Answer>(pluginRoute: (path: string) => string, path: string, body?: unknown, fallback?: string): Promise<Answer> {
  return molisWorkRequest<Answer>(pluginRoute(path), body === undefined ? { fallback } : { body, fallback });
}

export { errorMessage };
