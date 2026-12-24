import type { SettingLayer, SettingSource } from "@molis-ai/molis-work-contracts/platform/settings";
import type { UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  MemoryActor,
  MemoryApplies,
  MemoryCandidate,
  MemoryChange,
  MemoryChangeRequest,
  MemoryExportPackage,
  MemoryHistoryResponse,
  MemoryManagementItem,
  MemoryOperationsPage,
  MemoryPageRequest,
  MemoryPageResponse,
  MemoryPair,
  MemoryPrefs,
  MemoryPrefsChange,
  MemoryReader,
  MemoryReadersView,
  MemorySessionTarget,
  MemoryUpkeepReport,
  MemoryWriteRequest,
} from "@molis-ai/molis-work-contracts/services/memory";
import { MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { actionButton, element as el } from "../elements.js";
import type { SpaceProject } from "./spaces.js";

export { el };
export const button = (text: string, variant = "mw-btn--ghost", label?: string) =>
  actionButton(text, variant.replace(/^mw-btn--/, ""), "sm", label);
export const toast = (text: string) => window.molisToast?.(text);
export function showFailure(error: HTMLElement, failure: unknown) {
  molisWorkRequest.show(error, failure);
  error.hidden = false;
  window.molisToast?.(molisWorkRequest.text(failure), { tone: "error" });
}

export interface PreferenceSetting {
  key: string;
  revision: string;
  source: SettingSource;
  value: MemoryPrefs;
  layers: Partial<Record<SettingSource, MemoryPrefs>>;
}
export interface MemoryData extends MemoryPageResponse {
  labels: { objects: Record<string, { owner: string; title: string }> };
  scenes?: { scene: string; name: string }[];
  session_owner?: { kind: string; plugin_id: string | null; provider_id: string | null; title: string | null };
  plugin_titles?: Record<string, string>;
  /** `null`: they could not be read, which is not the same as none. */
  candidates?: MemoryCandidate[] | null;
  changes?: MemoryChange[];
  pairs?: MemoryPair[] | null;
  last_upkeep?: MemoryUpkeepReport | null;
  preference_setting?: PreferenceSetting;
  prefs?: MemoryPrefs;
  readers?: MemoryReadersView;
}
export type CommandPath =
  | "/items"
  | "/change"
  | "/batch"
  | "/clear"
  | "/import"
  | `/candidates/${string}/${"accept" | "discard"}`
  | `/changes/${string}/undo`;
export interface Command {
  readonly id: string;
  readonly path: CommandPath;
  readonly base?: string;
  readonly provider?: string | null;
  readonly body: string;
  readonly removal: boolean;
  readonly title: string;
  readonly shortTitle?: string;
  /** The editor this decision came from: whether these words landed, from its own Save or from the retry list. */
  readonly settled?: (saved: boolean) => void;
}
export type Cursor = string | undefined;

export function createState(scope: SettingLayer, project: string, projects: readonly SpaceProject[], session?: MemorySessionTarget) {
  return {
    scope,
    project,
    /** The projects a memory can be used in, for the person to choose from. */
    projects,
    session,
    data: undefined as MemoryData | undefined,
    busy: false,
    removing: false,
    reading: false,
    readFailed: false,
    reader: undefined as AbortController | undefined,
    currentCursor: undefined as Cursor,
    previous: [] as Cursor[],
    pairsOpened: false,
    filters: { scene: "", kind: "", lifecycle: "", source: "", state: "", expired: "", query: "" },
    selected: new Map<string, number>(),
    batchPositions: new Map<string, number>(),
    pendingCommands: new Map<string, Command>(),
    discovered: new Set<string>(),
    operationsCursor: undefined as Cursor,
  };
}
export type MemoryState = ReturnType<typeof createState>;
/** What this page lists: a project's memories, or the person's own (used everywhere, or only in the personal space). A session's page shows that session's. */
export const pageSpaces = ({ project, scope, session }: Pick<MemoryState, "project" | "scope" | "session">): string[] | undefined =>
  session ? undefined : scope === "project" ? [project] : [MEMORY_EVERYWHERE, PERSONAL_SPACE_PROJECT_ID];

type ButtonPart =
  | "reload" | "previous" | "next" | "selection-reset" | "add" | "clear"
  | "upkeep-run" | "export" | "pairs-read" | "preference-inherit";
type Part =
  | ButtonPart | "import" | "batch" | "list" | "batch-results" | "selected" | "error"
  | "title" | "intro" | "clear-title" | "clear-status" | "session-owner" | "summary"
  | "page-status" | "new" | "preference-source" | "retry-list" | "retries"
  | "candidates" | "candidates-section" | "changes" | "changes-section"
  | "pairs" | "pairs-section" | "upkeep";
type ElementFor<K> = K extends ButtonPart ? HTMLButtonElement : K extends "import" ? HTMLInputElement : HTMLElement;

export function memoryParts(root: HTMLElement) {
  return <K extends Part>(name: K) => root.querySelector<ElementFor<K>>("[data-memory-" + name + "]")!;
}

export interface MemoryPage {
  root: HTMLElement;
  state: MemoryState;
  api: MemoryApi;
  part: ReturnType<typeof memoryParts>;
  fail: (failure: unknown) => void;
  paint: () => void;
  paintPairs: (pairs: MemoryPair[]) => void;
  paintRetries: () => void;
  /** Called when a read or an action has ended, so that a change made elsewhere meanwhile is read then. */
  settled?: () => void;
}

/** No selector means ordinary settings. A partial or ambiguous selector must never read those settings. */
export function sessionTarget(search: string, project: string): MemorySessionTarget | null | undefined {
  const params = new URLSearchParams(search);
  const kind = params.get("memory_session_kind");
  const id = params.get("memory_session_id");
  const plugin = params.get("memory_session_plugin");
  const provider = params.get("memory_session_provider");
  if (kind === null && id === null && plugin === null && provider === null) return undefined;
  const single = (name: string, value: string | null): value is string =>
    Boolean(value && value.trim() && value.length <= 200 && params.getAll(name).length === 1);
  if (!single("memory_session_id", id) || !kind || params.getAll("memory_session_kind").length !== 1) return null;
  if (kind === "assistant") return plugin === null && provider === null ? { kind, id, project_id: project || null } : null;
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
    provider ? path + (path.includes("?") ? "&" : "?") + "memory_session_provider=" + encodeURIComponent(provider) : path;
  const get = <T>(path: string, signal?: AbortSignal) => request<T>(url(base + path), { signal });
  const post = <T>(path: string, body: unknown) => request<T>(url(base + path), { body });
  return {
    base,
    overview: (scope: SettingLayer, signal: AbortSignal) => get<MemoryData>("/overview?scope=" + scope, signal),
    page: (input: MemoryPageRequest, signal: AbortSignal) => get<MemoryData>("/page?input=" + encodeURIComponent(JSON.stringify(input)), signal),
    operations(cursor?: string, signal?: AbortSignal) {
      const query = new URLSearchParams();
      if (cursor) query.set("cursor", cursor);
      return get<MemoryOperationsPage>("/operations" + (query.size ? "?" + query : ""), signal);
    },
    pairs: (scope: SettingLayer) => get<{ pairs: MemoryPair[] }>("/pairs?scope=" + scope),
    history: (id: string) => get<MemoryHistoryResponse>("/items/" + encodeURIComponent(id) + "/history"),
    resolvePair: (id: string, keep: "a" | "b" | "both") => post<void>("/pairs/" + encodeURIComponent(id) + "/resolve", { keep }),
    upkeep: () => post<void>("/upkeep", {}),
    exportPackage: (spaces: string[] | undefined) => post<{ package: MemoryExportPackage }>("/export", { ...(spaces ? { spaces } : {}) }),
    saveReader: (scope: SettingLayer, reader: MemoryReader, allowed: boolean) => post<{ readers: MemoryReadersView }>("/readers", { scope, reader, allowed }),
    savePreference(setting: PreferenceSetting, layer: SettingLayer, patch: MemoryPrefsChange | null) {
      const change = patch ? { set: { ...(setting.layers[layer] ?? setting.value), ...patch } } : { inherit: true };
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
      return request<T>(url((command.base || base) + command.path, command.provider), { body: JSON.parse(command.body) });
    },
  };
}
export type MemoryApi = ReturnType<typeof createMemoryApi>;

export const readText: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
export const KIND = {
  preference: "workbench.settings-memory.preference",
  convention: "workbench.settings-memory.convention",
  fact: "workbench.settings-memory.background-fact",
  experience: "workbench.settings-memory.lesson",
};
export const FORMAL_KIND = {
  ...KIND,
  habit: "workbench.settings-memory.habit",
  "project-decision": "workbench.settings-memory.project-decision",
};
const CLASS: Record<string, string> = {
  assistant: "workbench.settings-memory.assistant",
  common: "workbench.settings-memory.common",
  "long-term": "workbench.settings-memory.long-term",
  "short-term": "workbench.settings-memory.short-term",
  session: "workbench.settings-memory.within-session",
};
const lifecycleLabel = (key: string) => readText(CLASS[key] ? CLASS[key] : "common.text.unavailable");
export const PREFERENCE_SOURCE = {
  project: "workbench.scene.project",
  personal: "workbench.scene.personal",
  provider_default: "workbench.scene.provider_default",
};
export const SOURCE = {
  said: "workbench.settings-memory.said",
  accepted: "workbench.settings-memory.accepted",
  auto: "workbench.settings-memory.kept-automatically",
  manual: "workbench.settings-memory.added",
  imported: "workbench.settings-memory.imported",
  plugin: "workbench.settings-memory.kept-plugin",
};
export const STATE = { active: "workbench.settings-memory.active", disabled: "workbench.settings-memory.state-disabled" };
export const REASON = {
  person: "workbench.settings-memory.disabled-reason.person",
  assistant: "workbench.settings-memory.disabled-reason.assistant",
  expired: "workbench.settings-memory.disabled-reason.expired",
  unused: "workbench.settings-memory.disabled-reason.unused",
  "basis-gone": "workbench.settings-memory.disabled-reason.basis-gone",
};
export const CHANGE = {
  kept: "workbench.settings-memory.keep",
  auto_kept: "workbench.settings-memory.kept-automatically",
  replaced: "workbench.settings-memory.replaced",
  auto_replaced: "workbench.settings-memory.replaced-automatically",
  merged: "workbench.settings-memory.merged",
  edited: "workbench.settings-memory.edit",
  restored: "workbench.settings-memory.went-back-earlier-version",
  spaces: "workbench.settings-memory.where-title",
  disabled: "workbench.settings-memory.switch-off",
  auto_disabled: "workbench.settings-memory.switched-off-automatically",
  enabled: "workbench.settings-memory.switch",
  resumed: "workbench.settings-memory.resumed",
  removed: "workbench.settings-memory.delete",
  accepted: "workbench.settings-memory.accepted-2",
  imported: "workbench.settings-memory.imported",
  cleared: "workbench.settings-memory.cleared",
};
export const day = (iso: string | null) => {
  if (!iso) return "";
  const date = new Date(iso);
  return isNaN(date.getTime()) ? "" : globalThis.format.date(date.toISOString(), "month-day");
};
export function actorText(by: MemoryActor) {
  if (!by) return readText("workbench.settings-memory.actor-unknown");
  if (typeof by === "string") {
    const keys: Record<string, string> = {
      person: "workbench.settings-memory.actor-person",
      assistant: "workbench.settings-memory.assistant",
      agent: "workbench.settings-memory.actor-agent",
      policy: "workbench.settings-memory.actor-policy",
      maintenance: "workbench.settings-memory.actor-maintenance",
    };
    return readText(keys[by] ? keys[by] : "workbench.settings-memory.actor-unknown");
  }
  switch (by.kind) {
    case "plugin": return readText("workbench.settings-memory.actor-plugin-generic");
    case "mcp_client": return readText("workbench.settings-memory.actor-mcp-generic");
    case "workflow": return readText("workbench.settings-memory.actor-workflow-generic");
    case "scheduled_task": return readText("workbench.settings-memory.actor-schedule-generic");
    default: return readText("workbench.settings-memory.actor-unknown");
  }
}
const formatExpiry = (value: string) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : globalThis.format.date(d.toISOString(), "datetime");
};
export const expiryText = (expires: string | null | undefined) =>
  expires === undefined ? readText("workbench.settings-memory.not-yet-decided") : expires ? formatExpiry(expires) : readText("workbench.settings-memory.no-fixed-expiry");

type Classification = MemoryManagementItem["classification"];
export function memoryLabels({ data }: Pick<MemoryState, "data">) {
  const pluginScenes = () => data?.scenes || [];
  const sceneText = (scene: string) =>
    scene === "assistant" || scene === "common" ? readText(CLASS[scene]) : pluginScenes().find((row) => row.scene === scene)?.name || scene;
  const classificationText = (classification: Classification) =>
    classification ? classification.scenes.map(sceneText).concat(lifecycleLabel(classification.lifecycle)).join(" · ") : readText("workbench.settings-memory.unclassified");
  /** When it applies, beside where it is used. Nothing when it is not limited. */
  const appliesText = (applies: MemoryApplies, classification: Classification) => {
    const parts = classification?.lifecycle === "session" ? [readText("workbench.settings-memory.within-session")] : [];
    if (applies?.plugin_ids?.length) parts.push(readText("workbench.settings-memory.plugins-count", { count: applies.plugin_ids.length }));
    if (applies?.object_kinds?.length) parts.push(readText("workbench.settings-memory.object-list", { list: globalThis.listArg(applies.object_kinds) }));
    const objects = applies?.objects || [];
    if (objects.length)
      parts.push(
        readText("workbench.settings-memory.object-list", {
          list: globalThis.listArg(
            objects.map((o) => {
              const key = o.plugin_id + "/" + o.kind + ":" + o.id;
              const label = data?.labels?.objects?.[key];
              return label
                ? readText("workbench.settings-memory.object-title", { owner: label.owner, title: label.title })
                : readText("workbench.settings-memory.object-unreadable", { object: key });
            }),
          ),
        }),
      );
    if (applies?.task) parts.push(applies.task);
    if (applies?.until) parts.push(readText("workbench.settings-memory.until-date", { date: globalThis.format.date(applies.until, "date") }));
    return parts.join(" · ");
  };
  return { pluginScenes, sceneText, classificationText, appliesText };
}

export const unread = () => readText("workbench.settings-memory.reading-did-not-finish-reload-try-again");

export function paintSelection({ root, part, state }: MemoryPage) {
  const { selected, batchPositions, busy, reading } = state;
  part("batch").hidden = Boolean(state.session) || !selected.size;
  part("selection-reset").disabled = !selected.size || busy;
  part("selected").textContent = readText("workbench.settings-memory.selected") + " " + selected.size;
  root.querySelectorAll<HTMLElement>("[data-memory-selection-index]").forEach((node) => {
    const id = node.closest<HTMLElement>("[data-memory-id]")!.dataset.memoryId!;
    const index = selected.has(id) ? [...selected.keys()].indexOf(id) + 1 : batchPositions.get(id);
    node.hidden = !index;
    node.textContent = index ? readText("workbench.settings-memory.batch-item-index", { n: index }) : "";
  });
  root.querySelectorAll<HTMLButtonElement>("[data-memory-batch-action]").forEach((node) => {
    node.disabled = !selected.size || busy || reading;
  });
}

export function paintNavigation(page: MemoryPage) {
  const { part, state: { data, reading, readFailed, previous } } = page;
  paintSelection(page);
  part("list").setAttribute("aria-busy", String(reading));
  // What was read last waits for the next answer. An open editor is the person's own: they go on writing.
  for (const row of part("list").children) (row as HTMLElement).inert = (reading || readFailed) && !row.hasAttribute("data-memory-editing");
  part("previous").disabled = reading || readFailed || !previous.length;
  const next = part("next");
  next.disabled = reading || readFailed || !data?.cursor || data.exhausted;
  part("previous").hidden = next.hidden = !reading && !readFailed && !!data && !previous.length && (!data.cursor || data.exhausted);
  next.textContent = readText(data && !data.items.length && !data.exhausted ? "workbench.settings-memory.continue-searching" : "workbench.settings-memory.next-page");
  part("reload").disabled = reading;
  part("page-status").textContent = reading
    ? readText("workbench.settings-memory.loading")
    : readFailed
      ? unread()
      : !data
        ? ""
        : readText("workbench.settings-memory.shown-page") +
          " " +
          data.items.length +
          " · " +
          readText(data.exhausted ? "workbench.settings-memory.search-complete" : "workbench.settings-memory.search-not-finished-continue-check-more-memories");
}

export type Decision =
  | [path: "/change", payload: MemoryChangeRequest]
  | [path: "/items", payload: MemoryWriteRequest]
  | [path: "/import", payload: { spaces: string[]; package: unknown }]
  | [path: `/candidates/${string}/${"accept" | "discard"}`, payload: { expected_version: number; text?: string }]
  | [path: `/changes/${string}/undo`, payload: Record<string, never>];

const ACTION_LABELS: Record<string, string> = {
  renew: "workbench.settings-memory.renew-expiry",
  reclassify: "workbench.settings-memory.correct-classification",
  update: "workbench.settings-memory.edit",
  disable: "workbench.settings-memory.switch-off",
  enable: "workbench.settings-memory.switch",
  remove: "workbench.settings-memory.delete",
  spaces: "workbench.settings-memory.where-title",
  restore: "workbench.settings-memory.went-back-earlier-version",
  items: "workbench.settings-memory.add",
  import: "workbench.settings-memory.imported",
  undo: "workbench.settings-memory.undo",
  accept: "workbench.settings-memory.accepted-2",
  discard: "workbench.settings-memory.no",
};

export function newCommand(data: MemoryData | undefined, [path, payload]: Decision, base?: string): Command {
  const action = path === "/change" ? payload.action : path.split("/").at(-1)!;
  const shortTitle = readText(ACTION_LABELS[action]);
  const subject =
    action === "remove"
      ? undefined
      : ("text" in payload && payload.text) ||
        data?.items.find((item) => "memory_id" in payload && item.memory_id === payload.memory_id)?.text ||
        data?.candidates?.find((item) => path.startsWith("/candidates/" + encodeURIComponent(item.candidate_id) + "/"))?.text;
  const id = crypto.randomUUID();
  return {
    id,
    base,
    path,
    body: JSON.stringify({ ...payload, operation_id: id }),
    title: subject ? readText("workbench.settings-memory.named-subject", { title: shortTitle, subject }) : shortTitle,
    shortTitle,
    removal: action === "remove",
  };
}

export function restoreCommands(
  { state, api, fail, paintRetries }: MemoryPage,
  page: MemoryOperationsPage,
  replace: boolean,
  titles = state.data?.plugin_titles,
) {
  const { pendingCommands, discovered, session } = state;
  if (replace) {
    for (const id of discovered) pendingCommands.delete(id);
    discovered.clear();
  }
  for (const item of page.items) {
    const path: CommandPath = item.kind === "batch" ? "/batch" : item.kind === "remove" ? "/change" : "/clear";
    const input = item.kind === "session-clear" ? {} : item.kind === "scope-clear" ? { spaces: item.spaces } : item.batch || item.request;
    const payload = input && { ...input, operation_id: item.operation_id };
    if (item.cleanup === "needs-reconcile" || !payload) {
      fail(new Error(readText("workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished")));
      continue;
    }
    const commandBase = item.kind === "session-clear" ? targetBase(item.target) : undefined;
    const commandProvider = item.kind === "session-clear" ? item.target.provider_id || null : undefined;
    const held =
      item.kind === "session-clear" &&
      [...pendingCommands.values()].find(
        (command) => command.path === path && command.body === JSON.stringify(payload) && (command.base || api.base) === commandBase,
      );
    const id = held ? held.id : item.operation_id;
    const baseTitle = readText(
      item.forgetting === "accepted"
        ? "workbench.settings-memory.forgetting-accepted-continue-cleanup"
        : "workbench.settings-memory.continue-original-memory-operation",
    );
    const ownerName = item.kind === "session-clear" && !session && item.target.plugin_id ? titles?.[item.target.plugin_id] || item.target.plugin_id : "";
    if (!pendingCommands.has(id))
      pendingCommands.set(id, {
        id,
        path,
        ...(commandBase ? { base: commandBase, provider: commandProvider } : {}),
        body: JSON.stringify(payload),
        shortTitle: item.kind === "remove" ? readText("workbench.settings-memory.delete") : undefined,
        title: ownerName ? readText("workbench.settings-memory.session-retry-owner", { title: baseTitle, owner: ownerName }) : baseTitle,
        removal: item.kind !== "batch" || item.action === "remove",
      });
    discovered.add(id);
  }
  state.operationsCursor = page.cursor;
  paintRetries();
}
