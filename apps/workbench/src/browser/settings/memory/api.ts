import type { SettingLayer } from "@molis-ai/molis-work-contracts/platform/settings";
import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  MemoryExportPackage,
  MemoryHistoryResponse,
  MemoryOperationsPage,
  MemoryPageRequest,
  MemoryPair,
  MemoryPrefs,
  MemoryPrefsChange,
  MemorySessionTarget,
} from "@molis-ai/molis-work-contracts/services/memory";
import type { Command, MemoryData, PreferenceSetting } from "./state.js";

/** No selector means ordinary settings. A partial or ambiguous selector must never read those settings. */
export function sessionTarget(search: string, project: string): MemorySessionTarget | null | undefined {
  const params = new URLSearchParams(search);
  const kind = params.get("memory_session_kind"),
    id = params.get("memory_session_id");
  const plugin = params.get("memory_session_plugin"),
    provider = params.get("memory_session_provider");
  if (kind === null && id === null && plugin === null && provider === null) return undefined;
  const single = (name: string, value: string | null): value is string =>
    Boolean(value && value.trim() && value.length <= 200 && params.getAll(name).length === 1);
  if (!single("memory_session_id", id) || !kind || params.getAll("memory_session_kind").length !== 1) return null;
  if (kind === "assistant")
    return plugin === null && provider === null ? { kind, id, project_id: project || null } : null;
  // A plugin scene is a Manifest identifier, never an inference from the person's text.
  if (
    !/^[a-z][a-z0-9-]{0,39}$/.test(kind) ||
    ["common", "agent", "both"].includes(kind) ||
    !project ||
    !single("memory_session_plugin", plugin) ||
    (provider !== null && !single("memory_session_provider", provider))
  )
    return null;
  return { kind, id, project_id: project, plugin_id: plugin, ...(provider ? { provider_id: provider } : {}) };
}

const projectPath = (project: string) => "/projects/" + encodeURIComponent(project);
export const memoryBase = (project: string | null) => (project ? projectPath(project) : "") + "/api/memory";
export function targetBase(target: MemorySessionTarget) {
  return (
    memoryBase(target.project_id) +
    "/sessions/" +
    (target.kind === "assistant"
      ? "assistant/"
      : encodeURIComponent(target.kind) + "/" + encodeURIComponent(target.plugin_id!) + "/") +
    encodeURIComponent(target.id)
  );
}

export function createMemoryApi(
  request: <T>(url: string, init?: UiRequestInit) => Promise<T>,
  project: string,
  session?: MemorySessionTarget,
) {
  const base = session ? targetBase(session) : memoryBase(project);
  const url = (path: string, provider: string | null | undefined = session?.provider_id) =>
    provider
      ? path + (path.includes("?") ? "&" : "?") + "memory_session_provider=" + encodeURIComponent(provider)
      : path;
  const get = <T>(path: string, signal?: AbortSignal) => request<T>(url(base + path), { signal });
  const post = <T>(path: string, body: unknown) => request<T>(url(base + path), { body });
  return {
    base,
    overview: (scope: SettingLayer, signal: AbortSignal) => get<MemoryData>("/overview?scope=" + scope, signal),
    page: (input: MemoryPageRequest, signal: AbortSignal) =>
      get<MemoryData>("/page?input=" + encodeURIComponent(JSON.stringify(input)), signal),
    operations(scope: SettingLayer, cursor?: string, signal?: AbortSignal) {
      const query = new URLSearchParams();
      if (!session) query.set("scope", scope);
      if (cursor) query.set("cursor", cursor);
      return get<MemoryOperationsPage>("/operations" + (query.size ? "?" + query : ""), signal);
    },
    pairs: (scope: SettingLayer) => get<{ pairs: MemoryPair[] }>("/pairs?scope=" + scope),
    history: (id: string) => get<MemoryHistoryResponse>("/items/" + encodeURIComponent(id) + "/history"),
    resolvePair: (id: string, keep: "a" | "b" | "both") =>
      post<void>("/pairs/" + encodeURIComponent(id) + "/resolve", { keep }),
    upkeep: () => post<void>("/upkeep", {}),
    exportPackage: (scope: SettingLayer) => post<{ package: MemoryExportPackage }>("/export", { scope }),
    savePreference(setting: PreferenceSetting, layer: SettingLayer, patch: MemoryPrefsChange | null) {
      const current = setting.layers[layer] ?? { ...setting.value, plugins: [] };
      const change = patch
        ? { set: { ...current, ...patch, consumers: { ...current.consumers, ...patch.consumers } } }
        : { inherit: true };
      return post<{ preference_setting: PreferenceSetting; prefs: MemoryPrefs }>("/prefs", {
        key: setting.key,
        layer,
        expected_revision: setting.revision,
        request_id: crypto.randomUUID(),
        change,
      });
    },
    async guidanceUrl(id: string, version: number) {
      const prefix = projectPath(project);
      const draft = await request<{ reference: string }>(prefix + "/api/contextual/draft-reference/issue", {
        body: { purpose: "project-guidance", text: JSON.stringify([id, version]) },
      });
      return prefix + "/settings/guidance?draft_ref=" + encodeURIComponent(draft.reference);
    },
    send<T>(command: Command) {
      const path = (command.base || base) + command.path;
      return request<T>(url(path, command.provider), { body: JSON.parse(command.body) });
    },
  };
}
export type MemoryApi = ReturnType<typeof createMemoryApi>;
