import { pluginInstallRecords } from "./plugin-install-records.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PluginInstanceRecord, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CONNECTOR_REQUEST_SERVICES } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";
import { connectorPluginSlotActions } from "./connector-plugin-slot-actions.js";
import { bindLocalWebActions } from "./local-web-actions.js";
import { localWebActionContext } from "./local-web-actions.js";
import { ActionError, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WebRequestContext } from "./web-route-table.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { installedPluginManifest } from "./plugin-installation-directory.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { localizeActionErrorResponse, readErrorWord, readWorkbenchText } from "./ui-error-words.js";
import { readLocalWebBody, sendLocalWebJson as sendJson } from "./web-http.js";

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
    throw new ActionError("actions.forbidden", readWorkbenchText("workbench.plugin-slots.error.card-needs-trusted-control"), {
      text_key: "workbench.plugin-slots.error.card-needs-trusted-control",
    });
  }
  return page;
}

export function trustedPluginPage(context: WebRequestContext, project: LocalHostProjectReference | undefined): { page: TrustedPage; project: LocalHostProjectReference } {
  if (!project) {
    throw new ActionError("actions.forbidden", readWorkbenchText("workbench.plugin-slots.error.account-picker-needs-project"), {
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
  press?: Pick<ActionCallContext, "actor_kind" | "user_action">) {
  const original = await localWebActionContext(context.localHost, project, LOCAL_OWNER_PERMISSIONS, page.signal);
  const caller: ActionCallContext = { ...original, ...press,
    validate_authority: async (...args) => { await original.validate_authority?.(...args); await page.beforeEffect(); },
    assert_authority_current: (...args) => { original.assert_authority_current?.(...args); page.assertCurrent(); } };
  return bindActionClient(project ? context.localHost.actionClient(project) : context.localHost.homeActionClient(), () => caller);
}

/** Trusted Host picker only: same owner actions as the person's record-slot UI, fenced by the current page. */
export async function pageConnectionSlot(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>) {
  const { page, project } = trustedPluginPage(context, reference);
  if (!body || !["read", "bind"].includes(String(body.mode)) || typeof body.slot_id !== "string" || typeof body.record_key !== "string"
    || Object.keys(body).some(key => !["mode", "slot_id", "record_key", ...(body.mode === "bind" ? ["connection_id"] : [])].includes(key))) {
    throw new ActionError("actions.input_invalid", readWorkbenchText("workbench.plugin-slots.error.invalid-slot-request"), {
      text_key: "workbench.plugin-slots.error.invalid-slot-request",
    });
  }
  const { install_id, plugin_id, slot } = page.connectionSlot(body.slot_id);
  await page.beforeEffect();
  const client = await pageOwnerClient(context, project, page);
  const record = { install_id, plugin_id, slot_id: slot.slot_id, record_key: body.record_key };
  if (body.mode === "bind") {
    if (typeof body.connection_id !== "string") {
      throw new ActionError("actions.input_invalid", readWorkbenchText("workbench.plugin-slots.error.choose-account"), {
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

export function connectionChoice(connection: import("@molis-ai/molis-work-contracts/services/connector-host").ConnectorConnectionView | null) {
  return connection ? { connection_id: connection.connection_id, label: connection.account_label || connection.display_name,
    auth_method: connection.auth_method, state: connection.state } : null;
}

/** The installations the person sees here: the Home's, then the project's; one install id once (a plugin with two instances). */
async function installationsHere(host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined) {
  const home = (host.homePlugins?.installations() ?? []).filter(record => record.state !== "uninstalled")
    .flatMap(record => { const manifest = host.homePlugins?.manifest(record.plugin_id); return manifest ? [{ record, manifest }] : []; });
  const project = reference ? await host.withProject(reference, runtime => pluginInstallRecords(runtime.store.db).list()
    .filter(record => record.state !== "uninstalled").flatMap(record => installedPluginManifest(runtime.store.db, record.install_id) ?? [])) : [];
  const seen = new Set<string>();
  return [...home, ...project].filter(({ record }) => !seen.has(record.install_id) && Boolean(seen.add(record.install_id))) as Array<{ record: PluginInstanceRecord; manifest: PluginManifest }>;
}

export async function pluginSlotRows(host: MolisWorkLocalHost, reference: LocalHostProjectReference | undefined): Promise<PluginSlotRow[]> {
  const actions = bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS), rows: PluginSlotRow[] = [];
  for (const { record, manifest } of await installationsHere(host, reference)) {
    for (const slot of manifest.connections?.slots ?? []) {
      if ((slot.binding ?? "installation") !== "installation") continue;
      const { connection } = await actions.invoke(connectorPluginSlotActions.read, { install_id: record.install_id, plugin_id: record.plugin_id, slot_id: slot.slot_id });
      rows.push({ install_id: record.install_id, plugin_id: record.plugin_id, plugin_name: manifest.name, slot_id: slot.slot_id, service_id: slot.service_id,
        reason: slot.reason, connection_id: connection?.connection_id ?? null, tenant: Boolean(CONNECTOR_REQUEST_SERVICES[slot.service_id]?.tenant) });
    }
  }
  return rows;
}

/**
 * Binds or unbinds one installation slot as the person. `?project=` names the project whose installations the page listed, as every
 * settings page names its context; the Host resolves it to the project's reference, and the action checks that installation there.
 */
export async function handlePluginSlotsHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: MolisWorkLocalHost,
  projectReference: (projectId: string) => Promise<LocalHostProjectReference | null>): Promise<boolean> {
  if (url.pathname === RECORD_PATH) return await handleRecordSlotHttp(request, response, url, host, projectReference);
  if (url.pathname !== SLOTS_PATH) return false;
  if (request.method !== "POST") {
    sendJson(response, 405, { error: readErrorWord("common.error.method-not-allowed") });
    return true;
  }
  try {
    const projectId = url.searchParams.get("project");
    const reference = projectId ? await projectReference(projectId) : undefined;
    if (reference === null) {
      sendJson(response, 404, { error: readWorkbenchText("workbench.plugin-slots.error.project-not-found") });
      return true;
    }
    // The action's schema checks every field; the page names nothing else.
    const body = await readLocalWebBody(request) as { install_id: string; plugin_id: string; slot_id: string; service_id: string; connection_id?: string | null };
    sendJson(response, 200, await bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS).invoke(connectorPluginSlotActions.bind, {
      install_id: body.install_id, plugin_id: body.plugin_id, slot_id: body.slot_id, service_id: body.service_id, connection_id: body.connection_id ?? null }));
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    sendJson(response, failure.status, failure.body);
  }
  return true;
}

const exactly = (names: readonly string[], allowed: readonly string[]) => names.length === allowed.length && allowed.every(name => names.includes(name));
type Refusal = { status: number; error: string };

/**
 * The installation of a plugin in the project the page names. There is one install table, the Home's (batch 109-3), and the project's
 * reader reads it, so the Home's own plugin host is not asked: it holds no ordinary plugin, and asking it before it has started refused
 * the request as unavailable. Two live installations of the same plugin there are refused rather than one picked, since the page cannot
 * say which record it showed.
 */
async function recordSlotInstallation(host: MolisWorkLocalHost, reference: LocalHostProjectReference, plugin_id: string): Promise<string | Refusal> {
  const live = (record: PluginInstanceRecord) => record.plugin_id === plugin_id && record.state !== "uninstalled";
  const found = await host.withProject(reference, runtime => pluginInstallRecords(runtime.store.db).list().filter(live));
  if (found.length > 1) return { status: 409, error: readWorkbenchText("workbench.plugin-slots.error.duplicate-installation") };
  return found[0]?.install_id ?? { status: 404, error: readWorkbenchText("workbench.plugin-slots.error.plugin-not-installed") };
}

/**
 * 插件按记录用的账号 (T-121, FI-7b): where a plugin shows one of its records, the person reads (`GET`) or chooses (`POST`) the account bound
 * to that record's `per_record` slot, through `connectors.plugin_slot.record.read@1` / `connectors.plugin_slot.record.bind@1` as the person. `?project=` names the project the
 * page is in; the installation is the Host's to find there, never the page's to say. The actions check the slot's declaration again.
 */
async function handleRecordSlotHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: MolisWorkLocalHost,
  projectReference: (projectId: string) => Promise<LocalHostProjectReference | null>): Promise<true> {
  const refuse = (refusal: Refusal): true => {
    sendJson(response, refusal.status, { error: refusal.error });
    return true;
  };
  if (request.method !== "GET" && request.method !== "POST") return refuse({ status: 405, error: readErrorWord("common.error.method-not-allowed") });
  const names = [...url.searchParams.keys()];
  if (new Set(names).size !== names.length || !exactly(names, request.method === "GET" ? RECORD_QUERY : ["project"])) return refuse({ status: 400, error: readWorkbenchText("workbench.plugin-slots.error.invalid-query-params") });
  try {
    const reference = await projectReference(url.searchParams.get("project") ?? "");
    if (!reference) return refuse({ status: 404, error: readWorkbenchText("workbench.plugin-slots.error.project-not-found") });
    const actions = bindLocalWebActions(host, reference, LOCAL_OWNER_PERMISSIONS);
    if (request.method === "GET") {
      const plugin_id = url.searchParams.get("plugin_id") ?? "";
      const install_id = await recordSlotInstallation(host, reference, plugin_id);
      if (typeof install_id !== "string") return refuse(install_id);
      sendJson(response, 200, await actions.invoke(connectorPluginSlotActions.readRecord, { install_id, plugin_id,
        slot_id: url.searchParams.get("slot_id") ?? "", record_key: url.searchParams.get("record_key") ?? "" }));
      return true;
    }
    // The action's schema checks each value; the names are checked here, since a name the action does not take would otherwise be dropped.
    const body: unknown = await readLocalWebBody(request, 4_096);
    if (!body || typeof body !== "object" || Array.isArray(body) || !exactly(Object.keys(body), RECORD_BODY)) return refuse({ status: 400, error: readWorkbenchText("workbench.plugin-slots.error.invalid-request-body") });
    const input = body as { plugin_id: string; slot_id: string; service_id: string; record_key: string; connection_id: string | null };
    const install_id = await recordSlotInstallation(host, reference, String(input.plugin_id));
    if (typeof install_id !== "string") return refuse(install_id);
    const record = { install_id, plugin_id: input.plugin_id, slot_id: input.slot_id, record_key: input.record_key };
    sendJson(response, 200, await actions.invoke(connectorPluginSlotActions.bindRecord, { ...record, service_id: input.service_id, connection_id: input.connection_id }));
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    sendJson(response, failure.status, failure.body);
  }
  return true;
}
