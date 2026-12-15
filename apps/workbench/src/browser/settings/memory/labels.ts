import type {
  MemoryActor,
  MemoryApplies,
  MemoryManagementItem,
  MemoryScope,
} from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryState } from "./state.js";

export const readText = globalThis.t.text;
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
export const STATE = {
  active: "workbench.settings-memory.active",
  disabled: "workbench.settings-memory.state-disabled",
};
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
  moved: "workbench.settings-memory.moved",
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
  return isNaN(date.getTime()) ? "" : date.getMonth() + 1 + "/" + date.getDate();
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
    case "plugin":
      return readText("workbench.settings-memory.actor-plugin", { id: by.plugin_uuid });
    case "mcp_client":
      return readText("workbench.settings-memory.actor-mcp", { id: by.client_id });
    case "workflow":
      return readText("workbench.settings-memory.actor-workflow", { id: by.workflow_id });
    case "scheduled_task":
      return readText("workbench.settings-memory.actor-schedule", { id: by.task_id });
    default:
      return readText("workbench.settings-memory.actor-unknown");
  }
}

const formatExpiry = (value: string) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : globalThis.format.date(d.toISOString(), "datetime");
};
export const expiryText = (expires: string | null | undefined) =>
  expires === undefined
    ? readText("workbench.settings-memory.not-yet-decided")
    : expires
      ? formatExpiry(expires)
      : readText("workbench.settings-memory.no-fixed-expiry");

type Classification = MemoryManagementItem["classification"];

export function memoryLabels({ data, scope }: Pick<MemoryState, "data" | "scope">) {
  // Plugin scenes are what plugins declare (memory_scene), listed and named by the Host with the page's data; the platform's are words here.
  const pluginScenes = () => data?.scenes || [];
  const sceneText = (scene: string) =>
    scene === "assistant" || scene === "common"
      ? readText(CLASS[scene])
      : pluginScenes().find((row) => row.scene === scene)?.name || scene;
  const classificationText = (classification: Classification) =>
    classification
      ? classification.scenes.map(sceneText).concat(lifecycleLabel(classification.lifecycle)).join(" · ")
      : readText("workbench.settings-memory.unclassified");
  const appliesText = (applies: MemoryApplies, itemScope: MemoryScope, classification: Classification) => {
    const parts = classification?.lifecycle === "session" ? [readText("workbench.settings-memory.within-session")] : [];
    if (applies?.plugin_ids?.length)
      parts.push(readText("workbench.settings-memory.plugins-list", { list: globalThis.listArg(applies.plugin_ids) }));
    if (applies?.object_kinds?.length)
      parts.push(readText("workbench.settings-memory.object-list", { list: globalThis.listArg(applies.object_kinds) }));
    // Associated objects: by name where their owner can still read them (labelled with the owner); the rest by plugin/kind:id.
    const objects = applies?.objects || [];
    if (objects.length)
      parts.push(
        readText("workbench.settings-memory.object-list", {
          list: globalThis.listArg(
            objects.map((o) => {
              const key = o.plugin_id + "/" + o.kind + ":" + o.id,
                label = data?.labels?.objects?.[key];
              return label
                ? readText("workbench.settings-memory.object-title", { owner: label.owner, title: label.title })
                : readText("workbench.settings-memory.object-unreadable", { object: key });
            }),
          ),
        }),
      );
    if (applies?.task) parts.push(applies.task);
    if (applies?.until)
      parts.push(
        readText("workbench.settings-memory.until-date", { date: globalThis.format.date(applies.until, "date") }),
      );
    return parts.length
      ? parts.join(" · ")
      : readText(
          itemScope === "character"
            ? "workbench.settings-memory.work-character-does-project"
            : scope === "project"
              ? "workbench.settings-memory.all-work-project"
              : "workbench.settings-memory.all-work",
        );
  };
  return { pluginScenes, sceneText, classificationText, appliesText };
}
