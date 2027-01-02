import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type MolisWorkWebView, sanitizePluginDirectory, stageDataAction, stageObjectAction, stageOpeningView } from "@molis-ai/molis-work-app-workbench";
import { type ActionDefinition, ActionError, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginEventError, type PluginEventRecoveryInput, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TeamRevocationCode } from "@molis-ai/molis-work-contracts/platform/storage";
import type { UiFrameBlock, UiFrameReading, UiPageContribution, UiSerializedFrameAsset, UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginEventBus } from "@molis-ai/molis-work-plugin-runtime";
import { creatableKinds } from "@molis-ai/molis-work-ui-host";
import { createWebSocketStream, WebSocket } from "ws";
import type { ReadArtifactDisplay } from "./artifact-type-registry.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { readRuntimeStageOwner, type RuntimeStageOwner } from "./project-plugin-stages.js";
import { stageArtifacts } from "./side-files-http.js";
import { refreshTeamRealtimeSocket, type TeamRealtimeAccess, TeamRealtimeRefusal, teamRealtimeSocket } from "./team-realtime-socket.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { htmlLang } from "./web-locale.js";

export function isPluginEventManagementPath(pathname: string): boolean {
  return pathname === "/api/plugins/runtime/events" || pathname === "/api/plugins/runtime/events/recover";
}

/** Called only after the local-user control and project guards, like Runtime upgrade/restart. */
export async function handlePluginEventHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  input: { events: PluginEventBus; eventsFor?(pluginId: string): PluginEventBus | undefined; projectId: string; actorId: string; decided(): void }): Promise<void> {
  if (url.pathname === "/api/plugins/runtime/events" && request.method === "GET") {
    const pending = input.events.recoveries(input.projectId).map(view => {
      const owner = input.eventsFor?.(view.cursor.subscriber_plugin_id);
      const owned = owner && owner !== input.events
        ? owner.recoveries(input.projectId).find(row =>
            row.cursor.subscriber_plugin_id === view.cursor.subscriber_plugin_id
            && row.cursor.subscriber_install_id === view.cursor.subscriber_install_id
            && row.cursor.subscriber_generation === view.cursor.subscriber_generation
            && row.cursor.source_plugin_id === view.cursor.source_plugin_id
            && row.cursor.event_type_id === view.cursor.event_type_id
            && row.cursor.type_version === view.cursor.type_version) ?? view
        : view;
      if (owned.source_name !== owned.cursor.source_plugin_id) return owned;
      const sourceOwner = input.eventsFor?.(owned.cursor.source_plugin_id);
      const sourceRow = sourceOwner && sourceOwner !== owner
        ? sourceOwner.recoveries(input.projectId).find(row => row.cursor.source_plugin_id === owned.cursor.source_plugin_id)
        : undefined;
      return sourceRow && sourceRow.source_name !== owned.cursor.source_plugin_id ? { ...owned, source_name: sourceRow.source_name } : owned;
    });
    sendLocalWebJson(response, 200, { pending, history: input.events.recoveryHistory(input.projectId) });
    return;
  }
  if (url.pathname !== "/api/plugins/runtime/events/recover" || request.method !== "POST") {
    sendLocalWebJson(response, 405, { error: "Method not allowed" });
    return;
  }
  try {
    const body = await readLocalWebBody(request) as unknown as PluginEventRecoveryInput;
    const target = typeof body?.subscriber_plugin_id === "string" ? input.eventsFor?.(body.subscriber_plugin_id) ?? input.events : input.events;
    const resolution = target.recover(input.projectId, input.actorId, body);
    input.decided();
    sendLocalWebJson(response, 200, { resolution });
  } catch (error) {
    if (!isPluginEventError(error)) throw error;
    sendLocalWebRefusal(response, error.code === "plugin.event_recovery_invalid"
      ? new ActionError(error.code, "Invalid event recovery decision", { kind: "invalid", text_key: "common.error.invalid" })
      : new ActionError(error.code, "Event recovery target changed", {
        kind: "conflict", text_key: "workbench.plugin-event-recovery.notification-has-been-handled-no-longer-available-close",
      }));
  }
}

type Page = Pick<NonNullable<ReturnType<typeof pluginPageRequest>>,
  'origin_page' | 'project_id' | 'plugin_id' | 'beforeEffect' | 'assertCurrent' | 'signal'>;
const refused = () => new ActionError('actions.forbidden', 'Realtime room is unavailable', { text_key: 'workbench.plugin-realtime.error.unavailable' });
type Stream = { socket: WebSocket; page: Page; signal: AbortSignal };

function isRevocation(code: unknown): code is TeamRevocationCode {
  return code === 'TEAM_MEMBERSHIP_REVOKED' || code === 'TEAM_SEAT_REVOKED';
}

export function roomNamespace(project: string, plugin: string, room: string) {
  return sha256Json([project, plugin, room]);
}

/** This registry belongs to one live tenant surface. Each stream also belongs to one page grant. */
export class PluginRealtimeRooms {
  private readonly streams = new Map<string, Stream>();
  constructor(private access: () => TeamRealtimeAccess, private readOnly: () => boolean, private connect = teamRealtimeSocket,
    private onRevocation?: (code: TeamRevocationCode) => void) {}

  async open(page: Page, id: string, room: string, after: number, response: ServerResponse,
    observeActivity?: (lifetime: AbortSignal) => AbortSignal) {
    if (!page.project_id || !room || !Number.isSafeInteger(after) || after < 0) throw refused();
    const key = JSON.stringify([page.origin_page, id]);
    await page.beforeEffect();
    const access = this.access();
    const disconnected = new AbortController();
    const disconnect = () => disconnected.abort();
    response.once('close', disconnect);
    if (response.destroyed) disconnect();
    let signal = AbortSignal.any([page.signal, access.lease.signal, disconnected.signal]);
    let socket: WebSocket | undefined;
    try {
      if (observeActivity) signal = observeActivity(signal);
      socket = await this.connect(access, { channel: 'room', project: page.project_id, plugin: page.plugin_id, room: roomNamespace(page.project_id, page.plugin_id, room), after }, signal);
      signal.throwIfAborted();
      page.assertCurrent();
      if (this.streams.has(key)) throw refused();
      this.streams.set(key, { socket, page, signal });
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      response.flushHeaders();
      // Object mode preserves individual Worker messages and propagates browser backpressure.
      const messages = createWebSocketStream(socket, { readableObjectMode: true });
      socket.resume();
      for await (const message of messages) {
        await page.beforeEffect();
        signal.throwIfAborted();
        const frame = JSON.parse(String(message));
        if (frame.type === 'error' && isRevocation(frame.code)) {
          this.reportRevocation(response, frame.code);
          disconnected.abort();
          break;
        }
        if (frame.type === 'error' && frame.code === 'UNAUTHORIZED') {
          try {
            await refreshTeamRealtimeSocket(access, socket, signal);
          } catch (error) {
            if (!(error instanceof TeamRealtimeRefusal)) throw error;
            frame.code = error.code;
          }
          await page.beforeEffect();
          signal.throwIfAborted();
          response.write('data: ' + JSON.stringify({ type: 'error', code: frame.code }) + '\n\n');
          break;
        }
        if (frame.type === 'ready' && this.readOnly()) frame.readOnly = true;
        if (!response.write('data: ' + JSON.stringify(frame) + '\n\n')) await once(response, 'drain', { signal });
      }
    } catch (error) {
      if (!(error instanceof TeamRealtimeRefusal) || signal.aborted || response.headersSent) throw error;
      await page.beforeEffect();
      signal.throwIfAborted();
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      if (isRevocation(error.code)) this.reportRevocation(response, error.code);
      else response.write('data: ' + JSON.stringify({ type: 'error', code: error.code }) + '\n\n');
    } finally {
      response.removeListener('close', disconnect);
      disconnected.abort();
      if (socket && this.streams.get(key)?.socket === socket) this.streams.delete(key);
      socket?.terminate();
      if (response.headersSent && !response.destroyed) response.end();
    }
  }

  private reportRevocation(response: ServerResponse, code: TeamRevocationCode) {
    response.write('data: ' + JSON.stringify({ type: 'error', code }) + '\n\n');
    // Only the owning surface verifies the notice and retires its account-scoped replica.
    this.onRevocation?.(code);
  }

  refreshMode(projects?: ReadonlySet<string>) {
    // A local billing observation can also lift a read-only period while the room stays idle.
    // The replacement handshake fetches both current guards and resumes from its last applied seq.
    for (const { socket, page } of this.streams.values()) {
      if (!projects || page.project_id && projects.has(page.project_id)) socket.terminate();
    }
  }

  async send(page: Page, id: string, message: Record<string, unknown>) {
    const stream = this.streams.get(JSON.stringify([page.origin_page, id]));
    if (!stream || stream.socket.readyState !== WebSocket.OPEN) throw refused();
    await stream.page.beforeEffect();
    await page.beforeEffect();
    stream.page.assertCurrent();
    stream.signal.throwIfAborted();
    if (message.type !== 'presence' && message.type !== 'op') throw refused();
    if (this.readOnly() && (message.type === 'op' || (message.ai === true && message.value !== null))) return { code: 'TEAM_SYNC_READ_ONLY' };
    await new Promise<void>((resolve, reject) => stream.socket.send(JSON.stringify(message), error => error ? reject(refused()) : resolve()));
    return {};
  }
}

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

export function stageRequest(url: URL): { plugin: string; object?: { id: string; surface: string } } | undefined {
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

/** Whether the Host finds this surface of a page: declared once, on the main stage, as HTML. */
export const isMainStage = (view: UiPageContribution, surface: string): boolean => {
  const [found, ...more] = (view.descriptor.surfaces ?? []).filter(item => item.surface_id === surface);
  return found !== undefined && !more.length && found.target_slot_id === "workbench.main" && found.format === "declarative-html";
};

/** The input of one stage or object read: the declared main surface it is for and the parameters the Manifest names, each at most once. */
export function stageReadInput(manifest: PluginManifest, view: UiPageContribution, url: URL, object?: { readonly surface: string }): Record<string, string> {
  const surface = object?.surface ?? "workbench", query = stageOpeningView(manifest)?.stage_data;
  if (!isMainStage(view, surface)) throw new ActionError("actions.input_invalid", "Expected a single HTML surface on the main stage", { text_key: "common.error.invalid" });
  const input: Record<string, string> = {};
  const allowed = new Set([...(query?.input ?? []), ...(query?.read_input ?? [])]);
  for (const [key, value] of url.searchParams) {
    if (object && key === "surface") continue;
    if (!allowed.has(key) || (object && key === "object_id") || Object.hasOwn(input, key) || value.length > 2000) throw new ActionError("actions.input_invalid", "Undeclared or invalid stage parameter", { text_key: "common.error.invalid" });
    input[key] = value;
  }
  return input;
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
  if (!isRecord(assets)) return undefined;
  const rawItems = (assets as { items?: unknown }).items;
  if (!Array.isArray(rawItems)) return undefined;
  const text = (value: unknown) => typeof value === "string" ? value : "";
  const items: Omit<UiSerializedFrameAsset, "sourceId">[] = [];
  for (const item of rawItems) {
    if (!isRecord(item)) continue;
    const row = item as Record<string, unknown>;
    const ref = row.reference;
    if (!isRecord(ref)) continue;
    const refKind = (ref as Record<string, unknown>).kind;
    const refId = (ref as Record<string, unknown>).id;
    if (typeof row.kind !== "string" || typeof row.id !== "string" || typeof refKind !== "string" || typeof refId !== "string" || refId !== row.id) continue;
    const reading = isRecord(row.reading) ? row.reading : {};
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
    if (!isRecord(rawNext)) {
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
  const disconnected = requestAbortSignal(request, response, "Stage read cancelled");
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
    const input = stageReadInput(owner.entry.manifest, owner.view, url, target.object);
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
