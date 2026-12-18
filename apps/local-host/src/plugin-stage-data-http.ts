import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkWebView } from "@molis-ai/molis-work-app-workbench";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import type { UiFrameBlock, UiFrameReading, UiSerializedFrameAsset, UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import { stageArtifacts } from "./stage-artifacts.js";
import type { ReadArtifactDisplay } from "./artifact-display-words.js";
import { creatableKinds } from "@molis-ai/molis-work-ui-host";
import { sanitizePluginDirectory, stageObjectAction, stageDataAction, stageOpeningView } from "@molis-ai/molis-work-app-workbench";
import { readRuntimeStageOwner, type RuntimeStageOwner } from "./project-plugin-stages.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { htmlLang } from "./web-locale.js";

export const PLUGIN_STAGE_PREFIX = "/api/stage/";

export interface PluginStageDataPorts {
  readonly readArtifactDisplay: ReadArtifactDisplay;
  readonly homeDirectory?: string;
  readonly shown: () => Promise<readonly string[]>;
  readonly invalidateWebView: () => void;
  readonly context: Pick<MolisWorkWebView, "route_prefix" | "project" | "demo" | "plugin_directory">;
  readonly owner: (projectPluginId: string) => Promise<RuntimeStageOwner | undefined>;
  readonly bind: (action: ActionDefinition, owner: RuntimeStageOwner, signal: AbortSignal, onRead: (check: () => void) => void) => BoundActionClient;
  /** Enforces UnifiedPermissionService / U-01 / C-09 / C-11 authorization when a plugin iframe reads a stage `frame-block` or `frame-assets`. */
  readonly allowPluginStageRead?: (callingPluginUuid: string, callingProjectId: string | null, owner: RuntimeStageOwner, action: ActionDefinition) => boolean;
}

function stageRequest(url: URL): { plugin: string; object?: { id: string; surface: string } } | undefined {
  const path = url.pathname.slice(PLUGIN_STAGE_PREFIX.length);
  const plain = /^([a-z0-9][a-z0-9.-]*)$/u.exec(path);
  if (plain) return { plugin: plain[1]! };
  const object = /^([a-z0-9][a-z0-9.-]*)\/objects\/([^/]+)$/u.exec(path);
  if (!object) return undefined;
  let id: string;
  try { id = decodeURIComponent(object[2]!); }
  catch { throw new ActionError("actions.input_invalid", "Invalid stage object ID encoding", { text_key: "common.error.invalid" }); }
  if (!id || id.includes("/") || id.length > 256) throw new ActionError("actions.input_invalid", "Stage object ID must be a single nonempty path segment", { text_key: "common.error.invalid" });
  const surfaces = url.searchParams.getAll("surface");
  if (surfaces.length !== 1 || !surfaces[0]?.trim()) throw new ActionError("actions.input_invalid", "Object read requires exactly one surface", { text_key: "common.error.invalid" });
  return { plugin: object[1]!, object: { id, surface: surfaces[0]! } };
}

/** Only display fields may leave the object owner. The action can also return private state for its own page. */
function frameReading(data: unknown): UiFrameReading {
  const reading = (data as { frame_reading?: UiFrameReading } | null)?.frame_reading;
  if (!reading || typeof reading.body !== "string" || typeof reading.source !== "string" ||
    typeof reading.time !== "string" || typeof reading.empty !== "string") {
    throw new ActionError("actions.unavailable", "The object does not provide a reading", { text_key: "workbench.web.error.content-missing" });
  }
  const { body, source, time, empty, original } = reading;
  return { body, source, time, empty, ...(original && typeof original.href === "string" && typeof original.label === "string"
    ? { original: { href: original.href, label: original.label } } : {}) };
}

/** Only display fields of declared frame assets may leave the stage owner to another plugin page (C-10 / S-47). */
function frameAssetsProjection(data: unknown): UiStageProjection["frame_assets"] {
  const assets = (data as { frame_assets?: unknown } | null)?.frame_assets;
  if (!assets || typeof assets !== "object" || Array.isArray(assets)) return undefined;
  const rawItems = (assets as { items?: unknown }).items;
  if (!Array.isArray(rawItems)) return undefined;
  const text = (value: unknown) => typeof value === "string" ? value : "";
  const items: Omit<UiSerializedFrameAsset, "sourceId">[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const ref = row.reference;
    if (!ref || typeof ref !== "object" || Array.isArray(ref)) continue;
    const refKind = (ref as Record<string, unknown>).kind;
    const refId = (ref as Record<string, unknown>).id;
    if (typeof row.kind !== "string" || typeof row.id !== "string" || typeof refKind !== "string" || typeof refId !== "string" || refId !== row.id) continue;
    const reading = row.reading && typeof row.reading === "object" && !Array.isArray(row.reading) ? row.reading as Record<string, unknown> : {};
    items.push({
      kind: row.kind,
      id: row.id,
      title: text(row.title),
      caption: text(row.caption),
      readingSurface: text(row.readingSurface),
      readingObject: text(row.readingObject),
      reading: {
        reason: text(reading.reason),
        relation: text(reading.relation),
        next: text(reading.next),
        status: text(reading.status),
      },
      reference: { kind: refKind, id: refId },
    });
  }
  const rawNext = (assets as { next_input?: unknown }).next_input;
  if (rawNext !== undefined) {
    if (!rawNext || typeof rawNext !== "object" || Array.isArray(rawNext)) {
      throw new ActionError("actions.unavailable", "Invalid frame assets pagination cursor", { text_key: "common.error.invalid" });
    }
    const entries = Object.entries(rawNext as Record<string, unknown>);
    if (!entries.every(([, value]) => typeof value === "string")) {
      throw new ActionError("actions.unavailable", "Invalid frame assets pagination cursor", { text_key: "common.error.invalid" });
    }
    return { items, next_input: Object.fromEntries(entries as [string, string][]) };
  }
  return { items };
}

/** A stage or object is read from one actual running owner; a late reply never reaches another instance. */
export async function handlePluginStageDataHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: PluginStageDataPorts): Promise<boolean> {
  if (request.method !== "GET" || !url.pathname.startsWith(PLUGIN_STAGE_PREFIX)) return false;
  const page = pluginPageRequest(request);
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Stage read cancelled", { text_key: "common.error.cancelled" }));
  const signal = page ? AbortSignal.any([disconnected.signal, page.signal]) : disconnected.signal;
  try {
    page?.assertCurrent();
    const target = stageRequest(url);
    if (!target) return false;
    const pluginFrameBlock = Boolean(page && target.object?.surface === "frame-block");
    const pluginFrameAssets = Boolean(page && !target.object && request.headers["x-molis-work-fragment"] === "frame-assets");
    if (page && !pluginFrameBlock && !pluginFrameAssets) throw new ActionError("actions.forbidden", "Plugin page cannot read this stage surface", { text_key: "common.error.forbidden" });
    const showing = await ports.shown();
    const pluginId = target.plugin;
    if (!ports.context.plugin_directory?.some(entry => entry.plugin_id === pluginId) || !showing.includes(pluginId)) throw new ActionError("actions.plugin_disabled", "Plugin is not enabled in this project", { text_key: "common.error.plugin-disabled" });
    const owner = await ports.owner(pluginId);
    if (owner?.entry.manifest.plugin_uuid !== pluginId) throw new ActionError("actions.plugin_disabled", "No running owner for the plugin stage", { text_key: "common.error.plugin-unavailable" });
    owner.assertCurrent();
    const surface = target.object?.surface ?? "workbench";
    const stageAction = target.object ? stageObjectAction(owner.entry.manifest) : stageDataAction(owner.entry.manifest);
    if (!stageAction) throw new ActionError("actions.missing", target.object ? "Plugin did not declare an object reader" : "Plugin did not declare a stage reader", { text_key: "common.error.not-found" });
    const query = stageOpeningView(owner.entry.manifest)?.stage_data;
    if (pluginFrameAssets && !query?.frame_assets) {
      throw new ActionError("actions.forbidden", "Plugin does not declare frame assets", { text_key: "common.error.forbidden" });
    }
    const assertPluginReadAllowed = () => {
      if (!page) return;
      page.assertCurrent();
      if (!ports.allowPluginStageRead?.(page.plugin_id, page.project_id, owner, stageAction)) {
        throw new ActionError("actions.forbidden", pluginFrameAssets ? "Plugin page cannot read these frame assets" : "Plugin page cannot read this object view", { text_key: "common.error.forbidden" });
      }
    };
    assertPluginReadAllowed();
    const declared = (owner.view.descriptor.surfaces ?? []).filter(item => item.surface_id === surface);
    if (declared.length !== 1 || declared[0]!.target_slot_id !== "workbench.main" || declared[0]!.format !== "declarative-html") {
      throw new ActionError("actions.input_invalid", "Expected a single HTML surface on the main stage", { text_key: "common.error.invalid" });
    }
    const input: Record<string, string> = {};
    const allowed = new Set([...(query?.input ?? []), ...(query?.read_input ?? [])]);
    for (const [key, value] of url.searchParams) {
      if (target.object && key === "surface") continue;
      if (!allowed.has(key) || (target.object && key === "object_id") || Object.hasOwn(input, key) || value.length > 2000) throw new ActionError("actions.input_invalid", "Undeclared or invalid stage parameter", { text_key: "common.error.invalid" });
      input[key] = value;
    }
    signal.throwIfAborted();
    ports.invalidateWebView();
    const checks: (() => void)[] = [];
    const bind = (action: ActionDefinition, bound: RuntimeStageOwner) => ports.bind(action, bound, signal, check => checks.push(check));
    const data = await readRuntimeStageOwner(owner, bind, target.object ? { ...input, object_id: target.object.id } : input, Boolean(target.object));
    const facts = !target.object && !page && query?.context;
    const subjectId = data && typeof data === "object" && "artifact_subject_id" in data ? data.artifact_subject_id : undefined;
    const artifacts = facts && facts.includes("artifacts") && typeof subjectId === "string" && subjectId
      ? await stageArtifacts(subjectId, bind(artifactsActions.subjectEmbeds, owner), ports.readArtifactDisplay, ports.context.project?.project_id, ports.homeDirectory)
      : undefined;
    const refreshedShowing = await ports.shown();
    if (!refreshedShowing.includes(pluginId)) throw new ActionError("actions.plugin_disabled", "Plugin is no longer shown in this project", { text_key: "common.error.plugin-disabled" });
    signal.throwIfAborted(); owner.assertCurrent(); assertPluginReadAllowed();
    for (const check of checks) check();
    if (page) {
      response.setHeader("x-content-type-options", "nosniff");
      if (pluginFrameAssets) {
        response.setHeader("content-language", htmlLang());
        response.setHeader("vary", "x-molis-work-fragment");
        sendLocalWebJson(response, 200, { producer: owner.producer, frame_assets: frameAssetsProjection(data) });
      } else {
        sendLocalWebJson(response, 200, { kind: "stage", reading: frameReading(data) } satisfies UiFrameBlock);
      }
      return true;
    }
    const context = facts ? { demo: ports.context.demo, artifacts,
      creatable_kinds: facts.includes("creatable_kinds") ? creatableKinds(refreshedShowing, sanitizePluginDirectory(ports.context.plugin_directory)) : [] } : undefined;
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("content-language", htmlLang());
    sendLocalWebJson(response, 200, { producer: owner.producer, page: { data, request: input, object: target.object, context } });
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    disconnected.dispose();
  }
  return true;
}
