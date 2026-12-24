import type { HostPersonEntry } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";
import { type ActionCallContext, ActionError, bindActionClient, type BoundActionClient, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginImageTarget, PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginConnectionRecordKey, type MatchedPluginConnectionSlot, PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { UiConnectionNeedTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { installedManifestMatches, installedPluginEntries } from "./installed-stage-identity.js";
import {
  activateConnectorConnection, checkCandidateKey, connectorManagementActions, connectorPluginSlotActions, connectorPluginSlotSwitch, connectorSetupAction,
  declaredRequestService, lastConnectorCheck, listConnectorSettingsCards, rememberCandidateCheck, shownState, withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { bindLocalWebActions, localWebActionContext } from "./local-web-actions.js";
import { createPluginImageGenerationPort, imageBaseUrl, imageConnectionSnapshot, imageConnectionViews, pluginImageNamespace } from "./plugin-image-generation-service.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { homeConnectionSlot } from "./plugin-local-tools-service.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { drawPluginText } from "./ui-text-provider.js";
import { readLocalWebBody, sendLocalWebJson as sendJson, sendLocalWebRefusal } from "./web-http.js";
import type { WebRequestContext } from "./web-routing.js";

// 服务连接 › 插件用的账号 (BL-350, S0b-2b): the installation slots that the Home's plugins and the chosen project's declare, each with
// the account the person bound to it. Choosing goes through `connectors.plugin_slot.bind@1` as the person, which checks the
// installation and its Manifest again; a `per_record` slot is chosen where its plugin shows the record, not here.

type PluginSlotRow = NonNullable<MolisWorkSettingsView["plugin_slots"]>[number];
const SLOTS_PATH = "/api/settings/connectors/plugin-slots";
const RECORD_PATH = `${SLOTS_PATH}/record`;
// The record path takes exactly these: a name more (an `install_id` the page made up, say) is refused, not ignored.
const RECORD_QUERY = ["project", "plugin_id", "slot_id", "record_key"], RECORD_BODY = ["plugin_id", "slot_id", "service_id", "record_key", "connection_id"];

type TrustedPage = NonNullable<ReturnType<typeof pluginPageRequest>>;

/**
 * The current page, for a request only the trusted shell makes: the outer document's `x-molis-context-page`, in the page's own project or its projectless Home.
 * The child's fetch bridge drops that header, and the transport guard refuses it beside the child's `x-molis-plugin-page`.
 */
export function scopedContextPage(context: WebRequestContext, project: LocalHostProjectReference | undefined): TrustedPage {
  const page = pluginPageRequest(context.request);
  if (!page || !context.request.headers["x-molis-context-page"] || (project?.project_id ?? null) !== page.project_id) {
    throw new ActionError("actions.forbidden", "Connection card requires the trusted page context", {
      text_key: "workbench.plugin-slots.error.card-needs-trusted-control",
    });
  }
  return page;
}

export function trustedPluginPage(context: WebRequestContext, project: LocalHostProjectReference | undefined): { page: TrustedPage; project: LocalHostProjectReference } {
  if (!project) {
    throw new ActionError("actions.forbidden", "Account picker requires a project page", {
      text_key: "workbench.plugin-slots.error.account-picker-needs-project",
    });
  }
  return { page: scopedContextPage(context, project), project };
}

/**
 * The person's own action client, fenced by the page: every call's authority check asks the page again, and its effect boundary too.
 * `press` stamps the calls as one press of the person in a trusted Host control (S-58); the fence stays the page's either way.
 */
export async function pageOwnerClient(context: WebRequestContext, project: LocalHostProjectReference | undefined, page: TrustedPage,
  /** The person's press; or that a plugin hands the call on for them, as its own work would. */
  as?: Pick<ActionCallContext, "user_action"> | Pick<ActionCallContext, "audience" | "delegated_by" | "delegated_audience" | "allowed_actions">) {
  const original = await localWebActionContext(context.localHost, project, LOCAL_OWNER_PERMISSIONS, page.signal);
  const caller: ActionCallContext = { ...original, ...as,
    validate_authority: async (...args) => { await original.validate_authority?.(...args); await page.beforeEffect(); },
    assert_authority_current: (...args) => { original.assert_authority_current?.(...args); page.assertCurrent(); } };
  return bindActionClient(project ? context.localHost.actionClient(project) : context.localHost.homeActionClient(), () => caller);
}

/** Trusted Host picker only: same owner actions as the person's record-slot UI, fenced by the current page. */
export async function pageConnectionSlot(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>) {
  const { page, project } = trustedPluginPage(context, reference);
  if (!body || !["read", "bind"].includes(String(body.mode)) || typeof body.slot_id !== "string" || typeof body.record_key !== "string"
    || Object.keys(body).some(key => !["mode", "slot_id", "record_key", ...(body.mode === "bind" ? ["connection_id"] : [])].includes(key))) {
    throw new ActionError("actions.input_invalid", "Invalid plugin slot request", {
      text_key: "workbench.plugin-slots.error.invalid-slot-request",
    });
  }
  const { install_id, plugin_id, slot } = await page.connectionSlot(body.slot_id, context.serverOptions.homeDirectory);
  await page.beforeEffect();
  const client = await pageOwnerClient(context, project, page);
  const record = { install_id, plugin_id, slot_id: slot.slot_id, record_key: body.record_key };
  if (body.mode === "bind") {
    if (typeof body.connection_id !== "string") {
      throw new ActionError("actions.input_invalid", "Slot binding lacks a connection ID", {
        text_key: "workbench.plugin-slots.error.choose-account",
      });
    }
    const result = await client.invoke(connectorPluginSlotActions.bindRecord, { ...record, service_id: slot.service_id, connection_id: body.connection_id });
    await page.beforeEffect();
    return { service_id: slot.service_id, connection: connectionChoice(result.connection) };
  }
  const current = await client.invoke(connectorPluginSlotActions.readRecord, record);
  await page.beforeEffect();
  return { service_id: slot.service_id, connection: connectionChoice(current.connection) };
}

export function connectionChoice(connection: ConnectorConnectionView | null) {
  return connection ? { connection_id: connection.connection_id, label: connection.account_label || connection.display_name,
    auth_method: connection.auth_method, state: connection.state } : null;
}

/** What the plugin says it uses the account for, in the person's language. */
const slotReason = (manifest: PluginManifest, slot: Pick<MatchedPluginConnectionSlot, "reason" | "reason_text">) =>
  drawPluginText(manifest, resolve => resolveManifestText(pluginTextOwner(manifest), slot.reason, slot.reason_text, resolve));

/** List slots from the same scope and installed declaration used by the binding action. */
async function installationsHere(host: HostPersonEntry, reference: LocalHostProjectReference | undefined): Promise<Array<{ record: PluginInstanceRecord; manifest: PluginManifest }>> {
  const rows = reference ? await host.withProject(reference, runtime => installedPluginEntries(runtime.store.db))
    : (host.shelf?.records() ?? []).map(record => ({ record, manifest: host.shelf?.manifestOf(record.plugin_id) }));
  return rows.flatMap(({ record, manifest }) => record.state !== "uninstalled" && installedManifestMatches(record, manifest) ? [{ record, manifest }] : []);
}

export async function pluginSlotRows(host: HostPersonEntry, reference: LocalHostProjectReference | undefined, home?: string): Promise<PluginSlotRow[]> {
  const actions = bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS), rows: PluginSlotRow[] = [];
  for (const { record, manifest } of await installationsHere(host, reference)) {
    for (const slot of manifest.connections?.slots ?? []) {
      if (slot.binding === "per_record") continue;
      const { connection } = await actions.invoke(connectorPluginSlotActions.read, { install_id: record.install_id, plugin_id: record.plugin_id, slot_id: slot.slot_id });
      rows.push({ install_id: record.install_id, plugin_id: record.plugin_id, plugin_name: manifest.name, slot_id: slot.slot_id, service_id: slot.service_id,
        reason: slotReason(manifest, slot), connection_id: connection?.connection_id ?? null, tenant: Boolean(declaredRequestService(slot.service_id, home)?.tenant) });
    }
  }
  return rows;
}

/**
 * Binds or unbinds one installation slot as the person. `?project=` names the project whose installations the page listed, as every
 * settings page names its context; the Host resolves it to the project's reference, and the action checks that installation there.
 */
export async function handlePluginSlotsHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry,
  projectReference: (projectId: string) => Promise<LocalHostProjectReference | null>): Promise<boolean> {
  if (url.pathname === RECORD_PATH) return await handleRecordSlotHttp(request, response, url, host, projectReference);
  if (url.pathname !== SLOTS_PATH) return false;
  if (request.method !== "POST") {
    sendJson(response, 405, { error: "Method not allowed" });
    return true;
  }
  try {
    const projectId = url.searchParams.get("project");
    const reference = projectId ? await projectReference(projectId) : undefined;
    if (reference === null) throw projectMissing();
    // The action's schema checks every field; the page names nothing else.
    const body = await readLocalWebBody(request) as { install_id: string; plugin_id: string; slot_id: string; service_id: string; connection_id: string | null };
    if (!body || !Object.hasOwn(body, "connection_id")) throw invalidBody();
    sendJson(response, 200, await bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS).invoke(connectorPluginSlotActions.bind, {
      install_id: body.install_id, plugin_id: body.plugin_id, slot_id: body.slot_id, service_id: body.service_id, connection_id: body.connection_id }));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}

const exactly = (names: readonly string[], allowed: readonly string[]) => names.length === allowed.length && allowed.every(name => names.includes(name));
const projectMissing = () => new ActionError("actions.missing", "Connection slot project not found", { text_key: "workbench.plugin-slots.error.project-not-found" });
const invalidBody = () => new ActionError("actions.input_invalid", "Invalid connection slot request body", { text_key: "workbench.plugin-slots.error.invalid-request-body" });

/**
 * The installation of a plugin in the project the page names. There is one install table, the Home's (batch 109-3), and the project's
 * reader reads it, so the Home's own plugin host is not asked: it holds no ordinary plugin, and asking it before it has started refused
 * the request as unavailable. Two live installations of the same plugin there are refused rather than one picked, since the page cannot
 * say which record it showed.
 */
async function recordSlotInstallation(host: HostPersonEntry, reference: LocalHostProjectReference, plugin_id: string): Promise<string> {
  const live = (record: PluginInstanceRecord) => record.plugin_id === plugin_id && record.state !== "uninstalled";
  const found = await host.withProject(reference, runtime => pluginInstallRecords(runtime.store.db).list(plugin_id).filter(live));
  if (found.length > 1) throw new ActionError("actions.conflict", "Multiple plugin installations match the record slot", { text_key: "workbench.plugin-slots.error.duplicate-installation" });
  if (!found[0]) throw new ActionError("actions.missing", "No plugin installation for this record slot", { text_key: "workbench.plugin-slots.error.plugin-not-installed" });
  return found[0].install_id;
}

/**
 * 插件按记录用的账号 (T-121, FI-7b): where a plugin shows one of its records, the person reads (`GET`) or chooses (`POST`) the account bound
 * to that record's `per_record` slot, through `connectors.plugin_slot.record.read@1` / `connectors.plugin_slot.record.bind@1` as the person. `?project=` names the project the
 * page is in; the installation is the Host's to find there, never the page's to say. The actions check the slot's declaration again.
 */
async function handleRecordSlotHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry,
  projectReference: (projectId: string) => Promise<LocalHostProjectReference | null>): Promise<true> {
  if (request.method !== "GET" && request.method !== "POST") {
    sendJson(response, 405, { error: "Method not allowed" });
    return true;
  }
  try {
    const names = [...url.searchParams.keys()];
    if (new Set(names).size !== names.length || !exactly(names, request.method === "GET" ? RECORD_QUERY : ["project"]))
      throw new ActionError("actions.input_invalid", "Invalid record slot query parameters", { text_key: "workbench.plugin-slots.error.invalid-query-params" });
    const reference = await projectReference(url.searchParams.get("project") ?? "");
    if (!reference) throw projectMissing();
    const actions = bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS);
    if (request.method === "GET") {
      const plugin_id = url.searchParams.get("plugin_id") ?? "";
      const install_id = await recordSlotInstallation(host, reference, plugin_id);
      sendJson(response, 200, await actions.invoke(connectorPluginSlotActions.readRecord, { install_id, plugin_id,
        slot_id: url.searchParams.get("slot_id") ?? "", record_key: url.searchParams.get("record_key") ?? "" }));
      return true;
    }
    // The action's schema checks each value; the names are checked here, since a name the action does not take would otherwise be dropped.
    const body = await readLocalWebBody(request, 4_096);
    if (!exactly(Object.keys(body), RECORD_BODY)) throw invalidBody();
    const input = body as { plugin_id: string; slot_id: string; service_id: string; record_key: string; connection_id: string | null };
    const install_id = await recordSlotInstallation(host, reference, String(input.plugin_id));
    const record = { install_id, plugin_id: input.plugin_id, slot_id: input.slot_id, record_key: input.record_key };
    sendJson(response, 200, await actions.invoke(connectorPluginSlotActions.bindRecord, { ...record, service_id: input.service_id, connection_id: input.connection_id }));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}

// 原处的连接卡的宿主路由（specs/assistant-service-connections/spec.md §13.5 C2）. Only the trusted shell calls it, with the outer document's
// `x-molis-context-page` (the transport guard refuses the child's `x-molis-plugin-page`). The body names one target of this page's
// installation and, for some operations, the account the person chose or the key the person typed; the installation, the plugin, the
// project, the person and the service come from the page's authority and the Manifest. Each write asks the page again (`beforeEffect`),
// and a target the installation has not been granted is refused before anything is read.

export const connectionNeedErrors = defineErrorCodes("host.connection_need", {
  target_undeclared: "forbidden", not_granted: "forbidden", account_bound: "conflict", account_unusable: "conflict",
  nothing_bound: "conflict", switch_refused: "conflict", operation_unsupported: "invalid",
});

/** Each operation and the fields it takes besides `operation` and `target`; a name more is refused, never dropped. */
const OPERATIONS: Record<string, { required: readonly string[]; optional: readonly string[] }> = {
  read: { required: [], optional: [] }, prepare: { required: [], optional: ["connection_id"] }, bind: { required: ["connection_id"], optional: [] },
  switch: { required: ["connection_id"], optional: [] }, enable: { required: [], optional: [] }, save_key: { required: ["api_key"], optional: [] },
};
const CONNECTION_ID = /^[a-z0-9-]{1,100}$/u, SLOT_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });

type NeedRequest = { operation: string; target: UiConnectionNeedTarget; connection_id?: string; api_key?: string };
type Resolved = { install_id: string; plugin_id: string; manifest: PluginManifest } & (
  | { kind: "slot"; slot: MatchedPluginConnectionSlot; record_key?: string }
  | { kind: "image"; namespace: string; image: PluginImageTarget; origin: string });

function needTarget(value: unknown): UiConnectionNeedTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("Invalid connection target");
  const target = value as Record<string, unknown>, keys = Object.keys(target);
  if (target.kind === "slot" && keys.every(key => ["kind", "slot_id", "record_key"].includes(key)) && typeof target.slot_id === "string" && SLOT_ID.test(target.slot_id)
    && (target.record_key === undefined || isPluginConnectionRecordKey(target.record_key)))
    return { kind: "slot", slot_id: target.slot_id, ...(target.record_key === undefined ? {} : { record_key: target.record_key as string }) };
  if (target.kind === "image" && keys.length === 3 && keys.every(key => ["kind", "slot_id", "base_url"].includes(key))
    && typeof target.slot_id === "string" && target.slot_id.trim() && target.slot_id.length <= 128 && typeof target.base_url === "string" && target.base_url.length <= 2048)
    return { kind: "image", slot_id: target.slot_id.trim(), base_url: target.base_url };
  throw invalid("Invalid connection target");
}

function needRequest(body: unknown): NeedRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("Invalid connection card request");
  const value = body as Record<string, unknown>, shape = typeof value.operation === "string" ? OPERATIONS[value.operation] : undefined;
  if (!shape || Object.keys(value).some(key => !["operation", "target", ...shape.required, ...shape.optional].includes(key))
    || shape.required.some(key => value[key] === undefined)) throw invalid("Invalid connection card fields");
  if (value.connection_id !== undefined && (typeof value.connection_id !== "string" || !CONNECTION_ID.test(value.connection_id))) throw invalid("Invalid connection ID");
  if (value.api_key !== undefined && (typeof value.api_key !== "string" || !value.api_key.trim() || value.api_key.length > 4096))
    throw new ActionError("actions.input_invalid", "Invalid connection key", { text_key: "workbench.plugin-slots.error.invalid-key" });
  return { operation: value.operation as string, target: needTarget(value.target),
    ...(value.connection_id === undefined ? {} : { connection_id: value.connection_id as string }), ...(value.api_key === undefined ? {} : { api_key: value.api_key as string }) };
}

/** The target as this installation declares it and holds the grant for (S-57; the image write permission); anything else is no card. */
async function resolveTarget(home: string, page: ReturnType<typeof scopedContextPage>, target: UiConnectionNeedTarget): Promise<Resolved> {
  const installation = page.connectionInstallation(), own = { install_id: installation.install_id, plugin_id: installation.plugin_id, manifest: installation.manifest };
  if (target.kind === "slot") {
    const slot = await homeConnectionSlot(home, installation.manifest.connections, target.slot_id);
    // A `per_record` slot names its record, an installation slot none (S-71).
    if (!slot || ((slot.binding ?? "installation") === "per_record") !== (target.record_key !== undefined)) throw connectionNeedErrors.target_undeclared("Plugin did not declare the requested connection slot", { key: "common.error.forbidden" });
    if (!installation.granted(PLUGIN_CONNECTIONS_PERMISSION)) throw connectionNeedErrors.not_granted("Plugin lacks the service connection grant", { key: "workbench.plugin-slots.error.permission-required" });
    return { ...own, kind: "slot", slot, ...(target.record_key === undefined ? {} : { record_key: target.record_key }) };
  }
  const declaration = installation.image_generation;
  if (!declaration) throw connectionNeedErrors.target_undeclared("Plugin did not declare image generation", { key: "common.error.forbidden" });
  if (!installation.granted(declaration.write_permission)) throw connectionNeedErrors.not_granted("Plugin lacks the image connection grant", { key: "workbench.plugin-slots.error.image-permission-required" });
  const base_url = imageBaseUrl(target.base_url);
  return { ...own, kind: "image", namespace: pluginImageNamespace(installation.plugin_id), image: { slot_id: target.slot_id, base_url }, origin: new URL(base_url).origin };
}

/** The connection the target uses now, as the person's own reads see it; an image target's is usable only when its key may go to this origin. */
async function bound(home: string, client: BoundActionClient, target: Resolved): Promise<ConnectorConnectionView | null> {
  if (target.kind === "image") {
    const snapshot = imageConnectionSnapshot(home, target.namespace, target.image);
    const view = snapshot.connection_id ? imageConnectionViews(home).find(row => row.connection_id === snapshot.connection_id) : undefined;
    return view ? { ...view, state: snapshot.available ? "connected" : view.state === "connected" ? "disconnected" : view.state } : null;
  }
  const slot = { install_id: target.install_id, plugin_id: target.plugin_id, slot_id: target.slot.slot_id };
  return (target.record_key === undefined ? await client.invoke(connectorPluginSlotActions.read, slot)
    : await client.invoke(connectorPluginSlotActions.readRecord, { ...slot, record_key: target.record_key })).connection;
}

/** An account the person may put on a slot here: this service's and connected now (user decision #70 allows human cross-plugin reuse; target_origin pin remains enforced on send). */
function assertUsable(home: string, target: Resolved & { kind: "slot" }, connectionId: string): void {
  const usable = withConnectorConnections(home, store => {
    const connection = store.get(connectionId);
    if (!connection || connection.service_id !== target.slot.service_id
      || shownState(home, connection, store.state(connection), lastConnectorCheck(store, connectionId)) !== "connected")
      return false;
    return true;
  }, true);
  if (!usable) throw connectionNeedErrors.account_unusable("Account is unavailable for this slot", { key: "workbench.plugin-slots.error.account-unusable" });
}

async function slotBind(client: BoundActionClient, target: Resolved & { kind: "slot" }, connection_id: string, expected_connection_id?: string) {
  const slot = { install_id: target.install_id, plugin_id: target.plugin_id, slot_id: target.slot.slot_id, service_id: target.slot.service_id, connection_id };
  if (target.record_key === undefined) await client.invoke(connectorPluginSlotActions.bind, slot);
  else await client.invoke(connectorPluginSlotActions.bindRecord, { ...slot, record_key: target.record_key, ...(expected_connection_id ? { expected_connection_id } : {}) });
}

/**
 * The person moves this one place to another account (S-108). An installation slot is one use, so `connectors.plugin_slot.switch@1` with
 * the `usage_id` the Host derives from (installation, plugin, slot). A record's use covers every record of the slot in the project, so one
 * record is moved by binding it alone (`connectors.plugin_slot.record.bind@1`, S-71); the other records keep their account.
 */
async function slotSwitch(client: BoundActionClient, target: Resolved & { kind: "slot" }, from: string, to: string) {
  if (target.record_key !== undefined) { await slotBind(client, target, to, from); return; }
  const usage_id = JSON.stringify([target.install_id, target.plugin_id, target.slot.slot_id, null]);
  const result = await client.invoke(connectorPluginSlotSwitch, { from_connection_id: from, to_connection_id: to, usage_ids: [usage_id] });
  if (!result.switched.includes(usage_id)) throw connectionNeedErrors.switch_refused(`Account switch refused (${result.refused[0]?.code ?? "unknown"})`, { key: "workbench.plugin-slots.error.switch-refused" });
}

async function prepare(home: string, client: BoundActionClient, target: Resolved & { kind: "slot" }, current: ConnectorConnectionView | null, connectionId: string | undefined) {
  // Logging in again is for the account this place already uses, never one the page names (§13.5 三第 3 条).
  if (connectionId !== undefined && current?.connection_id !== connectionId) throw connectionNeedErrors.account_bound("Reauthentication targets a different account", { key: "workbench.plugin-slots.error.reconnect-current" });
  const service_id = target.slot.service_id;
  const input = connectionId !== undefined
    ? withConnectorConnections(home, store => { const previous = store.require(connectionId, service_id);
      return { service_id, method: previous.auth_method, display_name: previous.display_name, connection_id: connectionId }; }, "required")
    : await (async () => {
      const entry = (await listConnectorSettingsCards(home)).find(row => row.connector_id === service_id);
      const options = entry?.method_options ?? [], method = options.find(row => row.kind === "oauth" && row.support === "in_app") ?? options.find(row => ["in_app", "paste"].includes(row.support));
      return { service_id, method: method?.kind ?? "oauth", display_name: entry?.title ?? service_id };
    })();
  const output = await client.invoke(connectorSetupAction, input) as { authorization_id: string; status: string; url: string };
  return { authorization_id: output.authorization_id, status: output.status, url: output.url, method: input.method };
}

/**
 * A key the person typed on the card: checked before it is saved, as the connections page saves one (④d, `checkCandidateKey`, BL-1058),
 * then saved, pinned to this origin and put on this target in one pass. A key the check refuses, a request the page leaves while the
 * check runs, or a page that is no longer current after it, writes nothing: no connection, no pin, no binding, no check record; the key
 * the target had stays as it was. (An image key is one the check cannot ask a service about today; it is then checked where it is used,
 * by the first generation, as on the connections page.)
 */
async function saveImageKey(home: string, target: Resolved & { kind: "image" }, key: string, assertCurrent: () => void, signal: AbortSignal): Promise<void> {
  const token = key.trim(), checked = await checkCandidateKey(home, { serviceId: "model-api", token }, { signal });
  signal.throwIfAborted(); assertCurrent();
  const saved = activateConnectorConnection(home, { kind: "token", input: { serviceId: "model-api", displayName: `${readWorkbenchText("workbench.connection-service.model-api.title")} · ${new URL(target.origin).host}`, token, accountLabel: null } });
  createPluginImageGenerationPort(home, target.namespace).bind(target.image, saved.connection_id);
  if (checked) rememberCandidateCheck(home, saved.connection_id, checked);
}

/**
 * What only the trusted shell reads (never the frame): the service and its name, the slot's Manifest reason the card quotes as the plugin's
 * words, an image target's origin, and the account here with whether the person disabled it.
 */
async function respond(home: string, client: BoundActionClient, target: Resolved, extra: Record<string, unknown> = {}) {
  const connection = await bound(home, client, target), service_id = target.kind === "slot" ? target.slot.service_id : "model-api";
  const title = target.kind === "slot" ? (await listConnectorSettingsCards(home)).find(row => row.connector_id === service_id)?.title ?? service_id : readWorkbenchText("common.connection-need.image-model");
  const disabled = connection && withConnectorConnections(home, store => store.get(connection.connection_id)?.enabled === false, true);
  return { service_id, service_title: title, ...(target.kind === "slot" && target.slot.reason ? { reason: slotReason(target.manifest, target.slot) } : {}),
    ...(target.kind === "image" ? { origin: target.origin } : {}), connection: connectionChoice(connection), ...(disabled ? { disabled: true } : {}), ...extra };
}

/** A request the page leaves (its connection closes before the answer) is a cancelled call: a check under way stops, nothing is written after it. */
function requestSignal(context: WebRequestContext): AbortSignal {
  const controller = new AbortController(), { request, response } = context;
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Settings request ended", { text_key: "common.error.cancelled" }));
  request.once("aborted", cancel); response.once("close", () => { if (!response.writableEnded) cancel(); });
  return controller.signal;
}

/** `POST /api/host/plugin-page-connection`: read, connect, choose, switch, enable or key one connection card's target (§13.5 三第 4 条). */
export async function pageConnectionNeed(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>) {
  const page = scopedContextPage(context, reference);
  const home = context.serverOptions.homeDirectory;
  if (!home) throw new ActionError("actions.unavailable", "Connection card requires a Home", { text_key: "common.error.unavailable" });
  const request = needRequest(body), target = await resolveTarget(home, page, request.target);
  if (!reference && target.kind === "slot" && target.record_key !== undefined)
    throw connectionNeedErrors.target_undeclared("Per-record connection requires a project", { key: "workbench.plugin-slots.error.account-picker-needs-project" });
  await page.beforeEffect();
  const client = await pageOwnerClient(context, reference, page), current = await bound(home, client, target);
  const chosen = request.connection_id;
  switch (request.operation) {
    case "read": return respond(home, client, target);
    case "prepare": {
      if (target.kind !== "slot") throw connectionNeedErrors.operation_unsupported("Image connections require an API key", { key: "workbench.plugin-slots.error.image-key-required" });
      await page.beforeEffect();
      return respond(home, client, target, { authorization: await prepare(home, client, target, current, chosen) });
    }
    case "bind": {
      if (current && current.connection_id === chosen && current.state === "connected") return respond(home, client, target);
      // A working account is changed with `switch`; an image target whose key no longer works may take another.
      if (target.kind === "slot") assertUsable(home, target, chosen!);
      if (current && (target.kind === "slot" || current.state === "connected")) throw connectionNeedErrors.account_bound("Connection already bound", { key: "workbench.plugin-slots.error.already-bound" });
      await page.beforeEffect();
      if (target.kind === "slot") await slotBind(client, target, chosen!);
      else { page.assertCurrent(); createPluginImageGenerationPort(home, target.namespace).bind(target.image, chosen!); }
      return respond(home, client, target);
    }
    case "switch": {
      if (target.kind !== "slot") throw connectionNeedErrors.operation_unsupported("Image keys cannot be changed by switching accounts", { key: "workbench.plugin-slots.error.replace-image-key" });
      if (!current) throw connectionNeedErrors.nothing_bound("No account bound to this slot", { key: "workbench.plugin-slots.error.nothing-bound" });
      if (current.connection_id === chosen) return respond(home, client, target);
      assertUsable(home, target, chosen!);
      await page.beforeEffect();
      await slotSwitch(client, target, current.connection_id, chosen!);
      return respond(home, client, target);
    }
    case "enable": {
      if (!current) throw connectionNeedErrors.nothing_bound("No account bound to this slot", { key: "workbench.plugin-slots.error.nothing-bound" });
      const { connection_id } = current, record = withConnectorConnections(home, store => store.require(connection_id), "required");
      if (record.enabled) return respond(home, client, target);
      await page.beforeEffect();
      await client.invoke(connectorManagementActions.control, { connection_id: record.connection_id, action: "enable" });
      return respond(home, client, target);
    }
    case "save_key": {
      if (target.kind !== "image") throw connectionNeedErrors.operation_unsupported("This connection card cannot accept an API key", { key: "workbench.plugin-slots.error.key-unsupported" });
      if (current?.state === "connected") throw connectionNeedErrors.account_bound("The bound image key is still active", { key: "workbench.plugin-slots.error.key-active" });
      await page.beforeEffect();
      await saveImageKey(home, target, request.api_key!, page.assertCurrent, requestSignal(context));
      return respond(home, client, target);
    }
  }
  throw invalid("Unknown connection card operation");
}
