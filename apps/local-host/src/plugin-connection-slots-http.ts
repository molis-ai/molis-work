import type { HostPersonEntry } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";
import { type ActionCallContext, ActionError, bindActionClient, type BoundActionClient, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginConnectionRecordKey, type MatchedPluginConnectionSlot, PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { UiConnectionNeedTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { installedManifestMatches, installedPluginEntries } from "./installed-stage-identity.js";
import {
  connectorAuthorizationInitiator, connectorManagementActions, connectorPluginSlotActions, connectorPluginSlotSwitch, connectorSetupAction,
  declaredRequestService, lastConnectorCheck, listConnectorSettingsCards, shownState, withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { bindLocalWebActions, localWebActionContext } from "./local-web-actions.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { homeConnectionSlot } from "./plugin-local-tools-service.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { drawPluginText, pluginDisplayName } from "./ui-text-provider.js";
import { readLocalWebBody, sendLocalWebJson as sendJson, sendLocalWebRefusal, sendMethodNotAllowed } from "./web-http.js";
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
  if (!body || (body.mode !== "read" && body.mode !== "bind") || typeof body.slot_id !== "string" || typeof body.record_key !== "string"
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
      rows.push({ install_id: record.install_id, plugin_id: record.plugin_id, plugin_name: pluginDisplayName(manifest, null), slot_id: slot.slot_id, service_id: slot.service_id,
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
    sendMethodNotAllowed(response, ["POST"]);
    return true;
  }
  try {
    const names = [...url.searchParams.keys()];
    if (names.length && (!exactly(names, ["project"]) || !url.searchParams.get("project"))) {
      throw new ActionError("actions.input_invalid", "Invalid plugin slot query", { text_key: "workbench.plugin-slots.error.invalid-query-params" });
    }
    const projectId = url.searchParams.get("project");
    const reference = projectId ? await projectReference(projectId) : undefined;
    if (reference === null) throw projectMissing();
    // The action's schema checks every field; the page names nothing else.
    const body = await readLocalWebBody(request) as { install_id: string; plugin_id: string; slot_id: string; service_id: string; connection_id: string | null };
    if (!body || !exactly(Object.keys(body), ["install_id", "plugin_id", "slot_id", "service_id", "connection_id"])) throw invalidBody();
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
    sendMethodNotAllowed(response, ["GET", "POST"]);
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
    if (typeof input.plugin_id !== "string") throw invalidBody();
    const install_id = await recordSlotInstallation(host, reference, input.plugin_id);
    const record = { install_id, plugin_id: input.plugin_id, slot_id: input.slot_id, record_key: input.record_key };
    sendJson(response, 200, await actions.invoke(connectorPluginSlotActions.bindRecord, { ...record, service_id: input.service_id, connection_id: input.connection_id }));
  } catch (error) {
    sendLocalWebRefusal(response, error);
  }
  return true;
}

// 原处的连接卡的宿主路由（specs/assistant-service-connections/spec.md §13.5 C2）. Only the trusted shell calls it, with the outer document's
// `x-molis-context-page` (the transport guard refuses the child's `x-molis-plugin-page`). The body names one target of this page's
// installation and, for some operations, the account the person chose; the installation, the plugin, the project,
// the person and the service come from the page's authority and the Manifest. Each write asks the page again (`beforeEffect`),
// and a target the installation has not been granted is refused before anything is read.

export const connectionNeedErrors = defineErrorCodes("host.connection_need", {
  target_undeclared: "forbidden", not_granted: "forbidden", account_bound: "conflict", account_unusable: "conflict",
  nothing_bound: "conflict", switch_refused: "conflict",
});

/** Each operation and the fields it takes besides `operation` and `target`; a name more is refused, never dropped. */
const OPERATIONS: Record<string, { required: readonly string[]; optional: readonly string[] }> = {
  read: { required: [], optional: [] }, prepare: { required: [], optional: ["connection_id"] }, bind: { required: ["connection_id"], optional: [] },
  switch: { required: ["connection_id"], optional: [] }, enable: { required: [], optional: [] },
};
const CONNECTION_ID = /^[a-z0-9-]{1,100}$/u, SLOT_ID = /^[a-z][a-z0-9-]{0,63}$/u;
const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });

type NeedRequest = { operation: string; target: UiConnectionNeedTarget; connection_id?: string };
type Resolved = { install_id: string; plugin_id: string; manifest: PluginManifest; slot: MatchedPluginConnectionSlot; record_key?: string };

function needTarget(value: unknown): UiConnectionNeedTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("Invalid connection target");
  const target = value as Record<string, unknown>, keys = Object.keys(target);
  if (target.kind === "slot" && keys.every(key => ["kind", "slot_id", "record_key"].includes(key)) && typeof target.slot_id === "string" && SLOT_ID.test(target.slot_id)
    && (target.record_key === undefined || isPluginConnectionRecordKey(target.record_key)))
    return { kind: "slot", slot_id: target.slot_id, ...(target.record_key === undefined ? {} : { record_key: target.record_key as string }) };
  throw invalid("Invalid connection target");
}

function needRequest(body: unknown): NeedRequest {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw invalid("Invalid connection card request");
  const value = body as Record<string, unknown>, shape = typeof value.operation === "string" && Object.hasOwn(OPERATIONS, value.operation) ? OPERATIONS[value.operation] : undefined;
  if (!shape || Object.keys(value).some(key => !["operation", "target", ...shape.required, ...shape.optional].includes(key))
    || shape.required.some(key => value[key] === undefined)) throw invalid("Invalid connection card fields");
  if (value.connection_id !== undefined && (typeof value.connection_id !== "string" || !CONNECTION_ID.test(value.connection_id))) throw invalid("Invalid connection ID");
  return { operation: value.operation as string, target: needTarget(value.target),
    ...(value.connection_id === undefined ? {} : { connection_id: value.connection_id as string }) };
}

/** The target as this installation declares it and holds the grant for (S-57); anything else is no card. */
async function resolveTarget(home: string, page: ReturnType<typeof scopedContextPage>, target: UiConnectionNeedTarget): Promise<Resolved> {
  const { install_id, plugin_id, manifest, granted } = page.connectionInstallation(), slot = await homeConnectionSlot(home, manifest.connections, target.slot_id);
  // A `per_record` slot names its record, an installation slot none (S-71).
  if (!slot || ((slot.binding ?? "installation") === "per_record") !== (target.record_key !== undefined)) throw connectionNeedErrors.target_undeclared("Plugin did not declare the requested connection slot", { key: "common.error.forbidden" });
  if (!granted(PLUGIN_CONNECTIONS_PERMISSION)) throw connectionNeedErrors.not_granted("Plugin lacks the service connection grant", { key: "workbench.plugin-slots.error.permission-required" });
  return { install_id, plugin_id, manifest, slot, ...(target.record_key === undefined ? {} : { record_key: target.record_key }) };
}

/** The connection the target uses now, as the person's own reads see it. */
async function bound(client: BoundActionClient, target: Resolved): Promise<ConnectorConnectionView | null> {
  const slot = { install_id: target.install_id, plugin_id: target.plugin_id, slot_id: target.slot.slot_id };
  return (target.record_key === undefined ? await client.invoke(connectorPluginSlotActions.read, slot)
    : await client.invoke(connectorPluginSlotActions.readRecord, { ...slot, record_key: target.record_key })).connection;
}

/** An account the person may put on a slot here: this service's and connected now (user decision #70 allows human cross-plugin reuse; target_origin pin remains enforced on send). */
function assertUsable(home: string, target: Resolved, connectionId: string): void {
  const usable = withConnectorConnections(home, store => {
    const connection = store.get(connectionId);
    if (!connection || connection.service_id !== target.slot.service_id
      || shownState(home, connection, store.state(connection), lastConnectorCheck(store, connectionId)) !== "connected")
      return false;
    return true;
  }, true);
  if (!usable) throw connectionNeedErrors.account_unusable("Account is unavailable for this slot", { key: "workbench.plugin-slots.error.account-unusable" });
}

async function slotBind(client: BoundActionClient, target: Resolved, connection_id: string, expected_connection_id?: string) {
  const slot = { install_id: target.install_id, plugin_id: target.plugin_id, slot_id: target.slot.slot_id, service_id: target.slot.service_id, connection_id };
  if (target.record_key === undefined) await client.invoke(connectorPluginSlotActions.bind, { ...slot, only_if_unbound: true });
  else await client.invoke(connectorPluginSlotActions.bindRecord, { ...slot, record_key: target.record_key, ...(expected_connection_id ? { expected_connection_id } : {}) });
}

/**
 * The person moves this one place to another account (S-108). An installation slot is one use, so `connectors.plugin_slot.switch@1` with
 * the `usage_id` the Host derives from (installation, plugin, slot). A record's use covers every record of the slot in the project, so one
 * record is moved by binding it alone (`connectors.plugin_slot.record.bind@1`, S-71); the other records keep their account.
 */
async function slotSwitch(client: BoundActionClient, target: Resolved, from: string, to: string) {
  if (target.record_key !== undefined) { await slotBind(client, target, to, from); return; }
  const usage_id = JSON.stringify([target.install_id, target.plugin_id, target.slot.slot_id, null]);
  const result = await client.invoke(connectorPluginSlotSwitch, { from_connection_id: from, to_connection_id: to, usage_ids: [usage_id] });
  if (!result.switched.includes(usage_id)) throw connectionNeedErrors.switch_refused(`Account switch refused (${result.refused[0]?.code ?? "unknown"})`, { key: "workbench.plugin-slots.error.switch-refused" });
}

async function prepare(home: string, client: BoundActionClient, target: Resolved, current: ConnectorConnectionView | null, connectionId: string | undefined) {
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
  // The trusted card echoes the registration seen at preparation, even if the service changes while the key is being entered.
  const generation = input.method === "token" ? connectorAuthorizationInitiator(home, output.authorization_id)?.service_generation : undefined;
  return { authorization_id: output.authorization_id, status: output.status, url: output.url, method: input.method, generation };
}

/**
 * What only the trusted shell reads (never the frame): the service and its name, the slot's Manifest reason the card quotes as the plugin's
 * words, and the account here with whether the person disabled it.
 */
async function respond(home: string, client: BoundActionClient, target: Resolved, extra: Record<string, unknown> = {}) {
  const connection = await bound(client, target), service_id = target.slot.service_id;
  const title = (await listConnectorSettingsCards(home)).find(row => row.connector_id === service_id)?.title ?? service_id;
  const disabled = connection && withConnectorConnections(home, store => store.get(connection.connection_id)?.enabled === false, true);
  return { service_id, service_title: title, ...(target.slot.reason ? { reason: slotReason(target.manifest, target.slot) } : {}),
    connection: connectionChoice(connection), ...(disabled ? { disabled: true } : {}), ...extra };
}

const bindingChanged = () => connectionNeedErrors.account_bound("The account on the card is no longer bound here", { key: "workbench.connectors.error.binding-changed" });

/** `POST /api/host/plugin-page-connection`: read, connect, choose, switch or enable one connection card's target (§13.5 三第 4 条). */
export async function pageConnectionNeed(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>) {
  const page = scopedContextPage(context, reference);
  const home = context.serverOptions.homeDirectory;
  if (!home) throw new ActionError("actions.unavailable", "Connection card requires a Home", { text_key: "common.error.unavailable" });
  const request = needRequest(body), target = await resolveTarget(home, page, request.target);
  if (!reference && target.record_key !== undefined)
    throw connectionNeedErrors.target_undeclared("Per-record connection requires a project", { key: "workbench.plugin-slots.error.account-picker-needs-project" });
  // The trusted shell names the binding it showed. This precondition grants nothing and never selects an account.
  const expected = context.request.headers["x-molis-expected-connection"];
  const changing = request.operation === "enable" || request.operation === "switch";
  if (changing ? typeof expected !== "string" || !CONNECTION_ID.test(expected) : expected !== undefined)
    throw invalid("Invalid connection card precondition");
  await page.beforeEffect();
  const client = await pageOwnerClient(context, reference, page), current = await bound(client, target);
  if (changing && current && current.connection_id !== expected) throw bindingChanged();
  const chosen = request.connection_id;
  switch (request.operation) {
    case "read": return respond(home, client, target);
    case "prepare": {
      await page.beforeEffect();
      return respond(home, client, target, { authorization: await prepare(home, client, target, current, chosen) });
    }
    case "bind": {
      if (current && current.connection_id === chosen && current.state === "connected") return respond(home, client, target);
      // An account that is here is changed with `switch`.
      assertUsable(home, target, chosen!);
      if (current) throw connectionNeedErrors.account_bound("Connection already bound", { key: "workbench.plugin-slots.error.already-bound" });
      await page.beforeEffect();
      try { await slotBind(client, target, chosen!); }
      catch (error) {
        if (!(error instanceof ActionError) || error.code !== "connector.plugin_bindings.account_bound") throw error;
        throw connectionNeedErrors.account_bound("Connection changed before binding", { key: "workbench.connectors.error.binding-changed" });
      }
      return respond(home, client, target);
    }
    case "switch": {
      if (!current) throw connectionNeedErrors.nothing_bound("No account bound to this slot", { key: "workbench.plugin-slots.error.nothing-bound" });
      if (current.connection_id === chosen) return respond(home, client, target);
      assertUsable(home, target, chosen!);
      await page.beforeEffect();
      await slotSwitch(client, target, current.connection_id, chosen!);
      return respond(home, client, target);
    }
    case "enable": {
      if (!current) throw connectionNeedErrors.nothing_bound("No account bound to this slot", { key: "workbench.plugin-slots.error.nothing-bound" });
      const { connection_id } = current, record = withConnectorConnections(home, store => store.require(connection_id, target.slot.service_id), "required");
      if (record.enabled) return respond(home, client, target);
      // Unlike a switch, enabling writes the account itself. Keep this exact slot in the action's final check and its live verification.
      const place = { install_id: target.install_id, ...(target.record_key === undefined ? {} : { project_id: reference?.project_id, record_key: target.record_key }) };
      const stillBound = () => {
        if (!withConnectorConnections(home, store => store.isBoundHere(place, target.plugin_id, target.slot.slot_id, connection_id), true)) throw bindingChanged();
      };
      await page.beforeEffect();
      await client.invoke(connectorManagementActions.control, { connection_id, action: "enable" },
        { beforeEffect: async () => stillBound(), assert_authority_current: stillBound });
      return respond(home, client, target);
    }
  }
  throw invalid("Unknown connection card operation");
}
