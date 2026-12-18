import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MolisWorkWebView, WorkbenchRenderer } from "@molis-ai/molis-work-app-workbench";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import type { UiFrameBlock, UiFrameReading } from "@molis-ai/molis-work-contracts/platform/ui";
import { stageArtifacts } from "./stage-artifacts.js";
import type { ReadArtifactDisplay } from "./artifact-display-words.js";
import { creatableKinds } from "@molis-ai/molis-work-ui-host";
import { sanitizePluginDirectory, stageObjectAction, stageDataAction, stageOpeningView } from "@molis-ai/molis-work-app-workbench";
import { readRuntimeStageOwner, type RuntimeStageOwner } from "./project-plugin-stages.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { LOCAL_PAGE_CSP, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { htmlLang } from "./web-locale.js";

export const PLUGIN_STAGE_PREFIX = "/api/stage/";

export interface PluginStageFragmentPorts {
  readonly readArtifactDisplay: ReadArtifactDisplay;
  readonly homeDirectory?: string;
  readonly shown: () => Promise<readonly string[]>;
  readonly renderer: Pick<WorkbenchRenderer, "stageFragmentModel">;
  readonly invalidateWebView: () => void;
  readonly context: Pick<MolisWorkWebView, "route_prefix" | "project" | "demo" | "plugin_directory">;
  readonly owner: (projectPluginId: string) => Promise<RuntimeStageOwner | undefined>;
  readonly bind: (action: ActionDefinition, owner: RuntimeStageOwner, signal: AbortSignal, onRead: (check: () => void) => void) => BoundActionClient;
  /** Enforces UnifiedPermissionService / C-09 / C-11 authorization when a plugin iframe reads a stage `frame-block`. */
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

/** A stage or object is read and drawn by one actual running owner; a late reply never reaches another instance. */
export async function handlePluginStageFragmentHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: PluginStageFragmentPorts): Promise<boolean> {
  if (request.method !== "GET" || !url.pathname.startsWith(PLUGIN_STAGE_PREFIX)) return false;
  const page = pluginPageRequest(request);
  const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Stage read cancelled", { text_key: "common.error.cancelled" }));
  const signal = page ? AbortSignal.any([disconnected.signal, page.signal]) : disconnected.signal;
  try {
    page?.assertCurrent();
    const target = stageRequest(url);
    if (!target) return false;
    if (page && target.object?.surface !== "frame-block") throw new ActionError("actions.forbidden", "Plugin page cannot read this stage surface", { text_key: "common.error.forbidden" });
    const showing = await ports.shown();
    const pluginId = target.plugin;
    if (!ports.context.plugin_directory?.some(entry => entry.plugin_id === pluginId) || !showing.includes(pluginId)) throw new ActionError("actions.plugin_disabled", "Plugin is not enabled in this project", { text_key: "common.error.plugin-disabled" });
    const owner = await ports.owner(pluginId);
    if (owner?.entry.manifest.plugin_uuid !== pluginId) throw new ActionError("actions.plugin_disabled", "No running owner for the plugin stage", { text_key: "common.error.plugin-unavailable" });
    owner.assertCurrent();
    const surface = target.object?.surface ?? "workbench";
    const stageAction = target.object ? stageObjectAction(owner.entry.manifest) : stageDataAction(owner.entry.manifest);
    if (!stageAction) throw new ActionError("actions.missing", target.object ? "Plugin did not declare an object reader" : "Plugin did not declare a stage reader", { text_key: "common.error.not-found" });
    const assertPluginReadAllowed = () => {
      if (!page) return;
      page.assertCurrent();
      if (!ports.allowPluginStageRead?.(page.plugin_id, page.project_id, owner, stageAction)) {
        throw new ActionError("actions.forbidden", "Plugin page cannot read this object view", { text_key: "common.error.forbidden" });
      }
    };
    assertPluginReadAllowed();
    const declared = (owner.view.descriptor.surfaces ?? []).filter(item => item.surface_id === surface);
    if (declared.length !== 1 || declared[0]!.target_slot_id !== "workbench.main" || declared[0]!.format !== "declarative-html") {
      throw new ActionError("actions.input_invalid", "Expected a single HTML surface on the main stage", { text_key: "common.error.invalid" });
    }
    const input: Record<string, string> = {};
    const query = stageOpeningView(owner.entry.manifest)?.stage_data;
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
    const data = await readRuntimeStageOwner(owner, bind, target.object ? { ...input, object_id: target.object.id } : input, Boolean(target.object), !target.object && Boolean(owner.view.render));
    const facts = !target.object && query?.context;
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
      sendLocalWebJson(response, 200, { kind: "stage", reading: frameReading(data) } satisfies UiFrameBlock);
      return true;
    }
    const context = facts ? { demo: ports.context.demo, artifacts,
      creatable_kinds: facts.includes("creatable_kinds") ? creatableKinds(refreshedShowing, sanitizePluginDirectory(ports.context.plugin_directory)) : [] } : undefined;
    if (!owner.view.render) {
      response.setHeader("x-content-type-options", "nosniff");
      response.setHeader("content-language", htmlLang());
      sendLocalWebJson(response, 200, { producer: owner.producer, page: { data, request: input, object: target.object, context } });
      return true;
    }
    const model = ports.renderer.stageFragmentModel(pluginId, { ...ports.context, shown_plugins: refreshedShowing }, data, target.object);
    owner.assertCurrent(); assertPluginReadAllowed();
    const html = owner.view.render({ contribution_id: owner.view.descriptor.contribution_id, surface, model });
    assertPluginReadAllowed();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-language": htmlLang(), "cache-control": "no-store", "content-security-policy": LOCAL_PAGE_CSP, "x-content-type-options": "nosniff" });
    response.end(html);
  } catch (error) {
    sendLocalWebRefusal(response, error);
  } finally {
    disconnected.dispose();
  }
  return true;
}
