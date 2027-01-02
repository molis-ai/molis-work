import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type ActionCallContext, type ActionSubject, ActionError, type ActionProgressEvent, actionDotPathValue, actionInputSubject, declaredChangeView, actionResultStanding, actionResultSubject, isActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import { contributionPolicies, HOST_ASSISTANT_WORK_CHANGED_EVENT, type HostAssistantWorkChangedPayload, type PluginContribution, type PluginExecutionControl, type PluginManifest, type PluginRouteResponse, type PluginRouteStreamLine, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget, InvalidateTopic, PluginRefreshInput, PluginRefreshOutput, PluginRefreshPolicy } from "@molis-ai/molis-work-contracts/platform/refresh";
import { MATERIAL_PASTED_FIELD_HEADER, PLUGIN_PAGE_PRESS_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILL_SELECTION_SCHEMA } from "@molis-ai/molis-work-contracts/services/skills";
import { assertActionInput, type CallDescription, type CallObservation } from "@molis-ai/molis-work-kernel";
import { ARTIFACTS_PLUGIN_ID, ARTIFACTS_PROVIDER_ID } from "@molis-ai/molis-work-module-artifacts";
import { type PluginRouteRouter, type PluginSupervisorState, routeRefusal } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { recordedCallIdField } from "./native-plugin-http.js";
import { restoredPlatformRefusal } from "./extension-host/extension-host.js";
import { offeredOriginalFile } from "./material-entry.js";
import { commandFromPluginPage, offerRoutedBody, offerRoutedMaterialLink, offerRoutedNamedSkills, offerRoutedOriginalFile, offerRoutedOriginalInput } from "./plugin-actions-client.js";
import { withPluginInteraction } from "./plugin-callers.js";
import type { PluginPageAuthority } from "./plugin-page-authority.js";
import { namedThingChanged } from "./memory/named-things.js";
import { partitionObjectsChanged } from "./partition-platform-services.js";
import type { PluginPlatform } from "./plugin-platform.js";
import { runRefreshAction } from "./shell-events.js";
import { runningPluginText } from "./running-plugin-text.js";
import { localizeActionErrorResponse, localizeWebErrorBody, readErrorWord, resolveActionErrorText } from "@molis-ai/molis-work-host-base";
import { markMutationResponseFailed, readLocalWebJson, respondLocalWebRefusal, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";

export function refreshCapability(manifest: PluginManifest, capability: string): boolean {
  return contributionPolicies(manifest).some(policy => policy.refresh?.action === capability);
}

/** What an action that ended well makes stale: a refresh action answers it, a command declares it (or means its own pages), a query changes nothing. */
export function settledInvalidation(manifest: PluginManifest, capability_id: string, input: unknown, output: unknown): { target: InvalidateTarget; onlyIfChanged?: true } | undefined {
  const definition = manifest.actions?.find(item => item.capability_id === capability_id);
  if (!definition) return undefined;
  if (refreshCapability(manifest, capability_id)) {
    const asked = input as PluginRefreshInput | undefined, answer = output as PluginRefreshOutput | undefined;
    if (answer?.changed !== true || !Array.isArray(asked?.topics)) return undefined;
    return { target: { topics: answer.invalidated_topics ?? asked.topics, subjects: asked.subjects, revision: answer.revision }, onlyIfChanged: true };
  }
  if (definition.operation !== "command") return undefined;
  const subject = definition.action.result_subject ? actionResultSubject(definition.action, input, output)?.subject : undefined;
  return { target: { topics: definition.action.invalidates ?? ["self"], ...(subject ? { subjects: [subject] } : {}) } };
}

/**
 * The object a command that ended well changed, for whatever waits for it to (`services.due.watch`): the one its declaration says its result is
 * (`result_subject`), when it answers with a new version of it, or that it deletes (`removes_subject`). An action that leaves that open says nothing
 * here; its plugin still can, where it writes (`services.ui.invalidate`).
 */
export function settledChange(manifest: PluginManifest, capability_id: string, input: unknown, output: unknown): { readonly subject: ActionSubject; readonly gone?: true; readonly made?: true; readonly state?: string; readonly revision?: string } | undefined {
  const action = settledCommand(manifest, capability_id);
  if (!action) return undefined;
  const { removes_subject, input_subject, result_subject, subject_kinds: [kind] } = action;
  if (removes_subject) {
    const id = actionDotPathValue(input, input_subject?.id ?? "id");
    return kind !== undefined && typeof id === "string" && id ? { subject: { kind, id }, gone: true } : undefined;
  }
  const made = result_subject && actionResultSubject(action, input, output);
  // Named without a version: a snapshot of it, a run started from it, or nothing to change left it as it was.
  return made && made.revision !== null ? { subject: made.subject, revision: made.revision, ...actionResultStanding(action, output) } : undefined;
}
function settledCommand(manifest: PluginManifest, capability_id: string) {
  const definition = manifest.actions?.find(item => item.capability_id === capability_id);
  return definition?.operation === "command" && definition.action.effect !== "read" ? definition.action : undefined;
}
/** The object such a command was about and that is still there, whether or not it says that it changed it. */
function settledSubject(manifest: PluginManifest, capability_id: string, input: unknown, output: unknown): ActionSubject | undefined {
  const action = settledCommand(manifest, capability_id);
  if (!action || action.removes_subject) return undefined;
  return (action.result_subject === false ? undefined : actionResultSubject(action, input, output)?.subject) ?? actionInputSubject(action, input) ?? undefined;
}

const textsIn = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(textsIn) : [];

export function settledPluginRefresh(home: string, pages: PluginPageAuthority, caller: ActionCallContext, action: CallDescription, observation: CallObservation): void {
  if (!action.plugin || !observation.outcome.ok) return;
  const live = pages.refreshOwner(action.plugin.uuid, action.plugin.partition);
  const settled = live && !observation.aborted && settledInvalidation(live.manifest, action.capability_id, observation.input, observation.result);
  if (settled) pages.events.invalidate(live.owner, settled.target, commandFromPluginPage(caller, action.plugin.uuid)?.origin_page, settled.onlyIfChanged);
  if (!live || action.plugin.partition === null) return;
  // What was changed stays changed when whoever asked is gone by the time it ends.
  const called = [live.manifest, action.capability_id, observation.input, observation.result] as const, changed = settledChange(...called), about = settledSubject(...called);
  if (changed) {
    const { subject, ...became } = changed;
    partitionObjectsChanged(home, action.plugin.partition, action.plugin.uuid, [subject], caller, became);
  }
  // It is asked what it is called now, so that it need not say what was changed.
  const command = about && settledCommand(live.manifest, action.capability_id);
  if (command) {
    const by_model = command.permissions.includes("model:invoke"), lines = changed?.made ? "all" as const : declaredChangeView({ action: command, operation: "command", provider: { provider_id: live.owner.provider_id, title: "", kind: "plugin" } }, observation.result);
    namedThingChanged(home, { by: action.plugin.uuid, project_id: action.plugin.partition, ...about }, caller, { ...(lines ? { wrote: { lines, ...(by_model ? { given: textsIn(observation.input) } : {}) } } : {}), by_model });
  }
}

/**
 * Versions a plugin keeps itself came to a partition, or left it, outside a pin there (another device's, or with an object that moved): what
 * search holds of its 成果库 is read again. The library itself reads them on its next list.
 */
export function keptVersionsChanged(pages: PluginPageAuthority, partitionId: string): void {
  pages.events.invalidate({ plugin_uuid: ARTIFACTS_PLUGIN_ID, provider_id: ARTIFACTS_PROVIDER_ID, partition_id: partitionId, current: () => true }, { topics: ["search"] });
}

/**
 * The existing delivery path already matched the subscriber, source, generation and grants. Never broadcast a publisher's subjects.
 * A Host without a Home shows no pages: what a plugin hears only to read them again is still answered, and nothing is read.
 */
export function refreshOnDelivery(contribution: PluginContribution,
  manifest: PluginManifest, context: PluginStartContext, partition: string | null, pages?: PluginPageAuthority) {
  const bindings: { topic: InvalidateTopic; policy: PluginRefreshPolicy }[] = contributionPolicies(manifest)
    .flatMap(({ topic, refresh }) => refresh?.triggers?.length ? [{ topic, policy: refresh }] : []);
  if (!bindings.length) return contribution;
  const original = contribution.onEvent;
  return { ...contribution, async onEvent(event, delivery) {
    await original?.call(contribution, event, delivery);
    delivery.beforeEffect();
    const live = pages?.refreshOwner(manifest.plugin_uuid, partition);
    if (!pages || !live) return;
    const byAction = new Map<string | undefined, Set<InvalidateTopic>>();
    for (const { topic, policy } of bindings) if (policy.triggers?.includes(event.event_type_id)) {
      const topics = byAction.get(policy.action) ?? new Set(); topics.add(topic); byAction.set(policy.action, topics);
    }
    for (const [capability, topics] of byAction) {
      delivery.beforeEffect();
      // This event is addressed: a subject in it is the receiver's own object, so only what shows that object is read again.
      const subject = event.event_type_id === HOST_ASSISTANT_WORK_CHANGED_EVENT ? (event.payload as HostAssistantWorkChangedPayload).subject : undefined;
      const subjects = subject && [subject];
      if (capability === undefined) { pages.events.invalidate(live.owner, { topics: [...topics], ...(subjects ? { subjects } : {}) }); continue; }
      const definition = manifest.actions?.find(item => item.capability_id === capability), actions = context.services?.actions;
      if (!definition || !actions) continue;
      const input = { trigger: "event" as const, topics: [...topics], ...(subjects ? { subjects } : {}) };
      // The subscriber invokes its own registered action, using its delivery authority, just as in its handler.
      try {
        await runRefreshAction(live.owner.lifetime.signal, { input, reference: definition, project_id: partition, signal: delivery.signal,
          assertCurrent: delivery.beforeEffect, beforeEffect: async () => delivery.beforeEffect(), beforeBackgroundEffect: async () => delivery.beforeEffect() },
        request => actions.invoke(definition, request.input, { signal: request.signal, beforeEffect: request.beforeEffect, assert_authority_current: request.assertCurrent }));
      } catch { /* The subscriber already processed this event. A failed refresh cannot turn it into a redelivery. */ }
    }
  } } satisfies typeof contribution;
}

/**
 * Answer a route that declares `stream: "ndjson"`. The plugin only hands progress events; this writes each as a `progress` line
 * with the fields an event has (whatever else it carried is dropped), honoring socket back-pressure with no artificial line or
 * byte caps (decision 70), and ends with the one `result` or `error` line, which nothing else writes.
 * Nothing is written once the response has closed. An `error` line names the call the way a JSON refusal does (`call_id`).
 * `words` is the reader of the plugin whose route the Host called, when it is one: its refusal may name its own words.
 */
export async function answerPluginRouteStream(response: ServerResponse,
  dispatch: (emit: (event: ActionProgressEvent) => void) => Promise<PluginRouteResponse | null>, _stop?: () => void,
  words?: () => PluginTextReader | null | undefined): Promise<boolean> {
  const pending: string[] = [];
  let draining = false;
  let drainWaiters: Array<() => void> = [];
  const resolveDrain = () => {
    const waiters = drainWaiters;
    drainWaiters = [];
    for (const resolve of waiters) resolve();
  };
  const onClose = () => {
    pending.length = 0;
    draining = false;
    resolveDrain();
  };
  response.once("close", onClose);
  const flush = () => {
    draining = false;
    while (pending.length > 0 && !response.destroyed && !response.writableEnded) {
      const chunk = pending.shift()!;
      if (!response.write(chunk)) {
        draining = true;
        response.once("drain", flush);
        return;
      }
    }
    if (response.destroyed || response.writableEnded) pending.length = 0;
    resolveDrain();
  };
  const enqueue = (text: string) => {
    if (response.destroyed || response.writableEnded) return;
    if (draining) { pending.push(text); return; }
    if (!response.write(text)) {
      draining = true;
      response.once("drain", flush);
    }
  };
  const waitDrained = async () => {
    if (!draining || response.destroyed || response.writableEnded) return;
    await new Promise<void>(resolve => { drainWaiters.push(resolve); });
  };
  const write = (line: PluginRouteStreamLine): string => {
    const text = JSON.stringify(line) + "\n";
    enqueue(text);
    return text;
  };
  const emit = (event: ActionProgressEvent) => {
    const text = JSON.stringify({ type: "progress", stage: event.stage, progress: event.progress,
      ...(event.text_delta !== undefined ? { text_delta: event.text_delta } : {}) }) + "\n";
    enqueue(text);
  };
  response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.flushHeaders();
  try {
    const result = await dispatch(emit);
    await waitDrained();
    if (!result) {
      markMutationResponseFailed(response);
      write(errorLine(new ActionError("actions.missing", "Streamed plugin route not found", { text_key: "common.error.endpoint-not-found" })));
    } else if (result.status >= 200 && result.status < 300) {
      write({ type: "result", result: withPluginInteraction(result.body) });
    } else {
      markMutationResponseFailed(response);
      write(refusalLine(result, words?.()));
    }
    await waitDrained();
  } catch (error) {
    markMutationResponseFailed(response);
    await waitDrained();
    write(errorLine(error));
    await waitDrained();
  } finally {
    response.off("close", onClose);
    response.off("drain", flush);
    pending.length = 0;
    // Always end the response (even if the client disconnected mid-stream) so 2xx commits settle their mutation key as complete while failed streams stay released via markMutationResponseFailed.
    if (!response.writableEnded) response.end();
  }
  return true;
}

function formatStreamErrorLine(status: number, localized: unknown): PluginRouteStreamLine {
  const body = (localized ?? {}) as { code?: unknown; error?: unknown; details?: unknown; recovery?: unknown };
  return { type: "error", status, code: typeof body.code === "string" ? body.code : "actions.execution_failed",
    error: typeof body.error === "string" ? body.error : readErrorWord("common.error.internal"), ...recordedCallIdField(),
    ...(isActionRecovery(body.recovery) ? { recovery: body.recovery } : {}),
    ...(body.details && typeof body.details === "object" ? { details: body.details as Readonly<Record<string, unknown>> } : {}) };
}

function errorLine(error: unknown): PluginRouteStreamLine {
  const refusal = localizeActionErrorResponse(error);
  return formatStreamErrorLine(refusal.status, refusal.body);
}

/**
 * The refusal a route's answer stands for when it is not the plugin's own words: the router's own, one the Host knows the owner of that the
 * handler let through (`routeRefusal`), or a Host refusal a plugin's process handed back as it was given (`restoredPlatformRefusal`). It
 * reads as its owner raised it; any other answer is the plugin's, read only in the words it may name.
 */
export function ownedRouteRefusal(result: PluginRouteResponse): unknown {
  return routeRefusal(result) ?? restoredPlatformRefusal(result.body);
}

/** The same fields a JSON route's refusal carries, as one line. Its `call_id` is the Host's recorded number, never one the plugin's body names. */
function refusalLine(result: PluginRouteResponse, reader?: PluginTextReader | null): PluginRouteStreamLine {
  const owned = ownedRouteRefusal(result);
  if (owned) return errorLine(owned);
  return formatStreamErrorLine(result.status, localizeWebErrorBody(result.status, result.body, undefined, reader));
}

/** Host lifecycle entries are never provided by a plugin page, even if its Manifest reuses one of these paths. */
export const PLUGIN_MANAGEMENT_OPERATIONS = new Set(["retry", "enable", "disable", "uninstall", "restart", "release-quarantine", "upgrade"]);

/**
 * The body a plugin route reads when its Manifest declares no `max_body_bytes` (12 MiB UTF-8 bytes, room for image-bearing input), the same for
 * every instance in every project (batch 109, user 2026-11-28). A route may declare a smaller or a larger limit; each plugin also validates its input.
 */
export const PLUGIN_ROUTE_DEFAULT_BODY_BYTES = 12 * 1024 * 1024;

/**
 * What the instance that owns a Runtime plugin's routes adds around the shared operations. The operations know no plugin and no
 * project: whatever belongs to one plugin, or to the project's input graph, is handed in here by the caller. An instance with
 * nothing to add passes nothing.
 */
export interface RuntimePluginRouteHooks {
  /** Runs after the plugin answered, before the answer is sent; may reshape `result.body`. */
  afterDispatch?(result: PluginRouteResponse): Promise<void>;
}

/**
 * Transport authority comes from the caller, never from body/query values. A route's own declared permission is not among them: it is
 * checked against the installation behind the route (`dispatchRuntimePluginRoute`).
 */
interface RuntimePluginRouteControls {
  execution?: PluginExecutionControl;
  /** `maxBytes` is the route's declared `max_body_bytes`, or `PLUGIN_ROUTE_DEFAULT_BODY_BYTES` when it declares none. */
  readBody?(request: IncomingMessage, maxBytes: number): Promise<unknown>;
  /** Ends this call (its `execution.signal`): a streamed route uses it when the plugin stops or its progress overflows. */
  stop?(): void;
  /**
   * The route is a platform module's (Shelf), not a plugin's: a refusal it passes on from another platform owner may answer in the Host's
   * words. A plugin's route never may, since a plugin could name the Host's words for its own failure.
   */
  platformWords?: boolean;
}

/** Names the field for whoever wrote the page (`details.field`); the person reads the platform's own words. */
const badOriginalInput = (field: string, must: string) => new ActionError("actions.input_invalid", `${field} ${must}`, { text_key: "common.error.invalid", details: { field } });

/** A transport envelope, removed before the plugin's Action input is built. No business parameters decide authorship: who wrote it and when is the Host's to say. */
function takeOriginalInput(body: unknown, installId: string | null | undefined, control: PluginExecutionControl | undefined): unknown {
  if (!isRecord(body) || !Object.hasOwn(body, "original_input")) return body;
  const { original_input: offered, ...input } = body as Record<string, unknown>;
  if (!installId || !control) throw badOriginalInput("original_input", "is taken on a route of an installed plugin only");
  if (!isRecord(offered)) throw badOriginalInput("original_input", "must be { input_id, text }");
  const value = offered as Record<string, unknown>, unknown = Object.keys(value).find(key => !["input_id", "text", "use"].includes(key));
  if (unknown !== undefined) throw badOriginalInput(`original_input.${unknown}`, "is not taken: send { input_id, text } alone");
  if (typeof value.input_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/.test(value.input_id)) throw badOriginalInput("original_input.input_id", "must be an id of 1 to 128 letters, digits and . _ ~ -");
  if (typeof value.text !== "string" || !value.text.trim()) throw badOriginalInput("original_input.text", "must be the person's words, and not empty");
  if (value.use !== undefined && value.use !== "supplement" && value.use !== "answer") throw badOriginalInput("original_input.use", 'must be "supplement" or "answer", or left out for words that begin a turn');
  offerRoutedOriginalInput(control, { ...(value.use ? { use: value.use } : {}), install_id: installId, input_id: value.input_id, text: value.text, written_by: "person", occurred_at: new Date().toISOString() });
  return input;
}

/**
 * The page's naming envelope (specs/archive/capability-pack/contract-design.md §2.3), removed before the plugin's input is built like
 * `original_input`: the Skills the person named on this installation's own page for the round the route starts. Only this installation's
 * own Skills count; another installation's are dropped here, since naming another plugin's Skill is the Host's own entries' to do (D-1).
 */
function takeNamedSkills(body: unknown, installId: string | null | undefined, control: PluginExecutionControl | undefined): unknown {
  if (!isRecord(body) || !Object.hasOwn(body, "named_skills")) return body;
  const { named_skills: offered, ...input } = body as Record<string, unknown>;
  if (!installId || !control) throw new ActionError("actions.input_invalid", "Invalid named skills envelope", { text_key: "common.error.invalid" });
  // A field a ref does not declare is dropped here, as on the action chain (batch 113 W1-b): only the declared ref reaches the named list.
  let refs: SkillSelection[];
  try { refs = assertActionInput({ type: "array", items: SKILL_SELECTION_SCHEMA }, offered) as SkillSelection[]; }
  catch { throw new ActionError("actions.input_invalid", "Invalid named skills envelope", { text_key: "common.error.invalid" }); }
  const own = refs.filter(ref => ref.install_id === installId);
  if (own.length) offerRoutedNamedSkills(control, own);
  return input;
}

/** The page needs the installation's state, never the diagnostic from the failed start. */
function stoppedPluginKey(state: PluginSupervisorState, quarantined: boolean) {
  if (state.status === "starting") return "workbench.project-plugin-stages.starting";
  if (state.status === "blocked") return "workbench.project-plugin-stages.blocked";
  if (state.code === "plugin.revoked") return "workbench.home-plugin-page.plugin-disabled";
  return quarantined || state.code === "plugin.quarantined" ? "workbench.project-plugin-stages.quarantined" : "workbench.project-plugin-stages.start-failed";
}

/**
 * The HTTP operations every Runtime plugin shares: restart and release-quarantine, upgrade, "not running", then
 * the plugin's own declared route. Runtime registration, not a list of plugin ids, decides whose route this is: returns false
 * (the caller falls through to the next handler) for a plugin the platform never registered and for a path the plugin did not
 * declare, true once it has answered.
 */
export async function dispatchRuntimePluginRoute(
  platform: Pick<PluginPlatform, "runtime" | "supervisor" | "router" | "upgrade">,
  pluginId: string, operation: string, request: IncomingMessage, response: ServerResponse,
  url: URL, actorId: string, hooks: RuntimePluginRouteHooks = {}, controls: RuntimePluginRouteControls = {},
): Promise<boolean> {
  const active = platform.supervisor.state(pluginId);
  // Native adapters and unrelated routes retain their own ownership. Runtime
  // registration, rather than a second list of built-in IDs, decides this boundary.
  if (!active) return false;
  // An installation the supervisor was started without (switched off) has no install_id in its state: its record says why.
  const records = active.install_id ? [platform.runtime.get(active.install_id)] : platform.runtime.list().filter(record => record.plugin_id === pluginId);
  if (records.length > 0 && records.every(record => record.state === "uninstalled")) {
    // Its own routes answer that it is not installed, as a Home plugin's do (BL-755); a lifecycle operation is another handler's.
    if (PLUGIN_MANAGEMENT_OPERATIONS.has(operation)) return false;
    sendLocalWebRefusal(response, new ActionError("actions.missing", "Plugin is not installed", { text_key: "workbench.installed-plugin.not-found" }));
    return true;
  }
  const quarantined = records.some(record => record.state === "quarantined");
  if (operation === "restart" || operation === "release-quarantine") {
    if (request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
    const state = await platform.supervisor.restart(pluginId, { release_quarantine: operation === "release-quarantine" });
    if (state.status !== "running") {
      const refusal = new ActionError("actions.conflict", "Plugin restart failed", {
        text_key: operation === "release-quarantine" && state.code === "plugin.state_invalid" && !quarantined
          ? "workbench.plugin-route.error.not-quarantined" : stoppedPluginKey(state, quarantined),
      });
      respondLocalWebRefusal({ respond: (status, body) => writeLocalJson(response, status,
        { ...body, state: { ...state, message: body.error } }) }, refusal);
      return true;
    }
    sendLocalWebJson(response, 200, { state });
    return true;
  }
  if (operation === "upgrade") {
    if (request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
    const state = await platform.upgrade(pluginId);
    if (!state || state.status !== "running") {
      const refusal = new ActionError("actions.conflict", "Plugin upgrade failed", {
        text_key: quarantined ? "workbench.project-plugin-stages.quarantined" : "workbench.plugin-workbench.plugin-upgrade-failed",
      });
      // The upgrade route reports the supervisor's code, including codes outside the action vocabulary.
      respondLocalWebRefusal({ respond: (status, body) => writeLocalJson(response, status,
        { ...body, code: state?.code ?? "plugin_upgrade_failed" }) }, refusal);
      return true;
    }
    sendLocalWebJson(response, 200, { state });
    return true;
  }
  if (active.status !== "running") {
    sendLocalWebRefusal(response, new ActionError("actions.plugin_unavailable", "Plugin is not running",
      { text_key: stoppedPluginKey(active, quarantined) }));
    return true;
  }
  const installId = active.install_id;
  return answerPluginRoute({ ...(installId ? { install_id: installId } : {}), router: platform.router(),
    // A route's own permission is the installation's, asked of the permission service now, whoever calls and whatever else they hold:
    // built in or not, the person switching it off for this plugin closes its routes. What the caller may do through the route is the
    // action layer's to check.
    holds: permission => !!installId && platform.runtime.holds(installId, permission),
    // The plugin whose route this is refuses in its own words: the reader is this installation's running activation, found from the route
    // the Host called, never from what the answer says (`withPluginRefusalWords`).
    words: () => runningPluginText(platform, { plugin_id: pluginId, ...(installId ? { install_id: installId } : {}) })?.reader },
  request, response, url, actorId, hooks, controls);
}

/** The installation whose declared route the Host answers: its router, its id, what it holds now and its own words. */
export interface RoutedInstallation {
  readonly install_id?: string;
  readonly router: Pick<PluginRouteRouter, "match" | "dispatch">;
  /** Whether the installation holds a permission, asked of the permission service as the route is dispatched. */
  holds(permission: string): boolean;
  words(): PluginTextReader | null | undefined;
}

/**
 * One declared route of a running installation, answered: the body read within the route's limit, the Host's own envelopes taken off,
 * the plugin's answer sent as JSON, bytes or a stream of lines. Returns false for a path the installation did not declare.
 */
export async function answerPluginRoute(target: RoutedInstallation, request: IncomingMessage, response: ServerResponse,
  url: URL, actorId: string, hooks: RuntimePluginRouteHooks = {}, controls: RuntimePluginRouteControls = {}): Promise<boolean> {
  const { router } = target, installId = target.install_id;
  // Bad percent-encoding in the path is answered by the Runtime matcher: 400 for this plugin's declared shape, otherwise not its route.
  const match = router.match(request.method ?? "GET", url.pathname);
  if (!match) return false;
  // The Host's own entry may have put the person's chosen file on this request (material-original-entry.ts); only this request's
  // Host-made control carries it, and only to this installation's actions.
  if (installId && controls.execution) offerRoutedOriginalFile(controls.execution, offeredOriginalFile(request, installId));
  let body: unknown;
  if (!["GET", "HEAD"].includes(request.method ?? "GET")) {
    try {
      body = await (controls.readBody ?? ((request, maxBytes) => readLocalWebJson(request, maxBytes)))(request, match.max_body_bytes ?? PLUGIN_ROUTE_DEFAULT_BODY_BYTES);
      // The isolated frame bridge strips this header. Only the workbench can attach it after its own paste field was submitted.
      const field = request.headers[MATERIAL_PASTED_FIELD_HEADER];
      if (request.method === "POST" && typeof field === "string" && installId && controls.execution && body && typeof body === "object" && Object.hasOwn(body, field)) {
        const text = (body as Record<string, unknown>)[field];
        if (typeof text === "string") offerRoutedMaterialLink(controls.execution, installId, text.trim());
      }
      body = takeNamedSkills(takeOriginalInput(body, installId, controls.execution), installId, controls.execution);
      if (installId && controls.execution) offerRoutedBody(controls.execution, body, request.headers[PLUGIN_PAGE_PRESS_HEADER] === "1");
    }
    catch (error) {
      sendLocalWebRefusal(response, error);
      return true;
    }
  }
  const input = { method: request.method ?? "GET", pathname: url.pathname, actor_id: actorId,
    query: Object.fromEntries(url.searchParams), body, holds: (permission: string) => target.holds(permission), execution: controls.execution };
  const stop = () => controls.stop?.();
  const words = () => target.words();
  if (match.stream) return answerPluginRouteStream(response, async emit => {
    const result = await router.dispatch({ ...input, emit, stopped: stop });
    controls.execution?.assert_authority_current?.();
    if (result) await hooks.afterDispatch?.(result);
    controls.execution?.assert_authority_current?.();
    return result;
  }, stop, words);
  const result = await router.dispatch(input);
  if (!result) return false;
  controls.execution?.assert_authority_current?.();
  await hooks.afterDispatch?.(result);
  controls.execution?.assert_authority_current?.();
  if (result.bytes !== undefined) {
    const bytes = Buffer.from(result.bytes);
    const etag = `"${createHash("sha256").update(bytes).digest("hex")}"`;
    const raster = ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(result.mime ?? "");
    const disposition = raster && result.disposition === "inline" ? "inline" : "attachment";
    response.writeHead(result.status, { etag, "content-type": raster ? result.mime! : "application/octet-stream",
      "content-disposition": disposition + "; filename*=UTF-8''" + encodeURIComponent(result.filename ?? "material"),
      "x-content-type-options": "nosniff", "content-security-policy": "sandbox", "cache-control": "no-store" });
    response.end(bytes);
  // A failure reads with the dictionary of the plugin that answered: its own words, a shared refusal's or its kind's; never its message.
  // A refusal it is not the owner of reads as its owner raised it (`ownedRouteRefusal`).
  } else {
    const restored = result.status >= 400 ? ownedRouteRefusal(result) : undefined;
    const answer = restored ? localizeActionErrorResponse(restored) : { status: result.status, body: localizeWebErrorBody(result.status, result.body, undefined, words()) };
    const hostWords = !restored && controls.platformWords && result.status >= 400 ? resolveActionErrorText(result.body) : null;
    writeLocalJson(response, answer.status, withPluginInteraction(hostWords !== null ? { ...(answer.body as object), error: hostWords } : answer.body));
  }
  return true;
}
