import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  PLUGIN_PROJECTS_EXIST_LIMITS,
  PLUGIN_PROJECTS_EXIST_PERMISSION,
  type PluginProjectsClient,
} from "@molis-ai/molis-work-contracts/platform/plugin";

const errors = defineErrorCodes("plugin", { projects_input_invalid: "invalid" });

/** What the Host answers with: which of these ids are projects of the Home right now. It is asked nothing else. */
export interface PluginProjectsPort {
  existing(ids: readonly string[], options: { readonly signal?: AbortSignal }): Promise<ReadonlySet<string>>;
}
export interface PluginProjectsGate {
  assertActive(): void;
  requireGrant(permission: string): void;
}

/**
 * `services.projects` (BL-680, S-96): whether project ids the plugin already holds still exist. Every call checks that the instance is
 * still the one running and that the permission service still lets it use `projects:exist`, before it asks and again before
 * it answers. The answer is built here from the ids that were passed in, one boolean each: what the Host's port returns beyond
 * membership of those ids never reaches the plugin.
 */
export function createPluginProjectsClient(port: PluginProjectsPort, gate: PluginProjectsGate): PluginProjectsClient {
  const permit = () => {
    gate.assertActive();
    gate.requireGrant(PLUGIN_PROJECTS_EXIST_PERMISSION);
  };
  return Object.freeze({
    async exist(ids: readonly string[], options: { readonly signal?: AbortSignal } = {}) {
      permit();
      const asked = projectIdsAsked(ids);
      options.signal?.throwIfAborted();
      const entries: [string, boolean][] = [];
      const size = PLUGIN_PROJECTS_EXIST_LIMITS.ids;
      for (let offset = 0; offset < asked.length; offset += size) {
        const page = asked.slice(offset, offset + size);
        const found = await port.existing(page, options.signal ? { signal: options.signal } : {});
        permit();
        options.signal?.throwIfAborted();
        for (const id of page) entries.push([id, found.has(id)]);
      }
      return Object.freeze(Object.fromEntries(entries));
    },
  });
}

function projectIdsAsked(ids: readonly string[]): readonly string[] {
  if (!Array.isArray(ids)) throw errors.projects_input_invalid("Expected an array of project IDs", { key: "common.error.invalid" });
  const unique = new Set<string>();
  for (const id of ids) {
    if (typeof id !== "string" || id.length === 0 || id.includes("\0")) throw errors.projects_input_invalid("Project ID must be a nonempty string without NUL", { key: "common.error.invalid" });
    unique.add(id);
  }
  return [...unique];
}
