import {
  ActionError,
  bindActionHandler,
  assertCallerCurrent,
  isActionId,
  isActionProviderId,
  type ActionCallContext,
  type ActionProviderRegistration,
} from "@molis-ai/molis-work-contracts/platform/actions";
import {
  CONTINUE_JOB,
  STATE_MACHINES_PROVIDER_ID,
  pluginErrors,
  stateMachineActions,
  type PluginContribution,
  type PluginInstanceRecord,
  type PluginManifest,
  type PluginRouteBinding,
  type PluginRouteRequest,
  type PluginRouteResponse,
  type PluginStartContext,
  type StateMachineDeclaration,
  type StateMachineListResult,
  type StateMachineRegistryEntry,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { declaresOwner } from "@molis-ai/molis-work-contracts/platform/ui";
import { isCodedFailure, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { inspectStateMachineDeclarations } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import {
  currentPluginInvocation,
  endPluginRoute,
  pluginActivationOpen,
  runInPluginRoute,
  type PluginRouteCall,
} from "./action-scope.js";
import { PLUGIN_LIFECYCLE_MACHINE, type PluginContributionSource } from "./lifecycle.js";
import { codedRouteAnswer, refusalAnswer, streamsLines } from "./routes.js";

/**
 * Redemption check: what a Plugin returned at start must match what its
 * Manifest declared, in both directions. An undelivered view, route, or MCP
 * tool is a failed start, and an undeclared handler never runs — the Manifest
 * stays the whole contract.
 */

export function viewContributionId(manifest: PluginManifest, viewId: string): string {
  const declared = (manifest.ui.views ?? []).find((view) => view.view_id === viewId);
  return declared?.contribution_id ?? `${manifest.plugin_uuid}.${viewId}`;
}

function integrationProblems(manifest: PluginManifest, contribution: PluginContribution): string[] {
  const problems: string[] = [];
  const expectedAccounts = new Set<string>();
  for (const service of manifest.connection_services ?? []) {
    const id = service.service_id;
    if (!service.account_reader) continue;
    expectedAccounts.add(id);
    const reader = contribution.accounts && Object.hasOwn(contribution.accounts, id) ? contribution.accounts[id] : undefined;
    if (typeof reader?.identity !== "function") problems.push(`Missing or undeclared account reader for ${id}`);
  }
  for (const id of Object.keys(contribution.accounts ?? {})) {
    if (!expectedAccounts.has(id)) problems.push(`Undeclared account reader for ${id}`);
  }
  for (const [kind, delivered] of [
    ["source", contribution.sources], ["web_search", contribution.web_search], ["document_import", contribution.documents],
    ["recent_mail", contribution.recent_mail], ["site_reader", contribution.site_readers],
  ] as const) {
    const expected = new Set(manifest.integrations?.filter(entry => entry.kind === kind).map(entry => entry.integration_id));
    for (const id of Object.keys(delivered ?? {})) {
      if (!expected.has(id)) problems.push(`Undeclared ${kind} integration ${id}`);
    }
    for (const id of expected) {
      const implementation = kind === "source" ? delivered?.[id] : kind === "web_search" ? delivered?.[id]?.search : delivered?.[id]?.read;
      if (!delivered || !Object.hasOwn(delivered, id) || typeof implementation !== "function") {
        problems.push(`Missing ${kind} integration ${id}`);
      }
    }
  }
  if (Boolean(manifest.source_presentations?.length) !== (typeof contribution.presentSource === "function")) {
    problems.push("source_presentations and presentSource must be supplied together");
  }
  return problems;
}

function assertViews(manifest: PluginManifest, contribution: PluginContribution): string[] {
  const problems: string[] = [];
  const declared = manifest.ui.views ?? [];
  const expected = new Map(declared.map((view) => [viewContributionId(manifest, view.view_id), view.view_id]));
  const delivered = new Map<string, true>();
  for (const view of contribution.views ?? []) {
    const contributionId = view.descriptor.contribution_id;
    if (declaresOwner(view.descriptor)) {
      problems.push(`View ${contributionId} supplied its own plugin identity`);
      continue;
    }
    if (!expected.has(contributionId)) {
      problems.push(`Undeclared view ${contributionId}`);
      continue;
    }
    if (delivered.has(contributionId)) {
      problems.push(`Duplicate view ${contributionId}`);
      continue;
    }
    delivered.set(contributionId, true);
  }
  for (const [contributionId, viewId] of expected) {
    if (!delivered.has(contributionId)) {
      problems.push(`Missing view ${viewId}`);
    }
  }
  return problems;
}

function assertRoutes(manifest: PluginManifest, contribution: PluginContribution): string[] {
  const problems: string[] = [];
  const declared = new Set((manifest.routes ?? []).map((route) => route.route_id));
  const delivered = new Set<string>();
  for (const binding of contribution.routes ?? []) {
    if (!declared.has(binding.route_id)) {
      problems.push(`Undeclared route ${binding.route_id}`);
      continue;
    }
    if (delivered.has(binding.route_id)) {
      problems.push(`Duplicate route ${binding.route_id}`);
      continue;
    }
    delivered.add(binding.route_id);
  }
  for (const routeId of declared) {
    if (!delivered.has(routeId)) problems.push(`Missing route ${routeId}`);
  }
  return problems;
}

function assertHandlers(manifest: PluginManifest, contribution: PluginContribution): string[] {
  const problems: string[] = [];
  const subscribes = manifest.events?.subscribes ?? [];
  if (contribution.onEvent && subscribes.length === 0) {
    problems.push("onEvent has no declared subscription");
  }
  if (!contribution.onEvent && subscribes.length > 0) {
    problems.push("Event subscriptions require onEvent");
  }
  // Due entries only reach a plugin the per-partition assembly runs (batch 108).
  if (contribution.onDue && !manifest.databases?.partition) problems.push("onDue requires databases.partition");
  if (contribution.onContinue && !manifest.background?.jobs?.some(job => job.job_id === CONTINUE_JOB)) problems.push(`onContinue requires the declared job ${CONTINUE_JOB}`);

  const inputs = manifest.ports?.inputs ?? [];
  if ((contribution.onUpstreamReady || contribution.onUpstreamUnavailable) && inputs.length === 0) {
    problems.push("Upstream callbacks require input ports");
  }
  if (inputs.length > 0 && !contribution.onUpstreamReady) {
    problems.push("Input ports require onUpstreamReady");
  }
  return problems;
}

/** Missing implementations are unavailable, but undeclared or malformed implementations cannot activate. (Formerly sync-contribution.ts.) */
export function syncContributionProblems(manifest: PluginManifest, contribution: PluginContribution): string[] {
  if (contribution.sync === undefined) return [];
  if (!Array.isArray(contribution.sync)) return ["Sync bindings must be an array"];
  const declared = new Set(manifest.sync?.collections.map(collection => collection.id) ?? []);
  const seen = new Set<string>(), problems: string[] = [];
  for (const binding of contribution.sync) {
    if (!binding || !declared.has(binding.collection_id) || seen.has(binding.collection_id)) {
      problems.push("Undeclared or duplicate sync collection"); continue;
    }
    seen.add(binding.collection_id);
    if (binding.hasReference !== undefined && typeof binding.hasReference !== "function") problems.push("Sync reference check must be a function");
    const replica = binding.replica;
    if (!replica || typeof replica !== "object" || ["next", "acknowledge", "receive", "cursor", "counts", "conflicts", "resolve"].some(name =>
      typeof Reflect.get(replica, name) !== "function")) problems.push("Missing incremental sync implementation");
    if (binding.content && (typeof binding.content.encode !== "function" || typeof binding.content.decode !== "function")) problems.push("Incomplete sync attachment codec");
  }
  return problems;
}

export function assertContributionMatchesManifest(
  manifest: PluginManifest,
  contribution: PluginContribution,
): void {
  const problems = [
    ...assertActions(manifest, contribution),
    ...assertStateMachines(manifest, contribution),
    ...integrationProblems(manifest, contribution),
    ...assertViews(manifest, contribution),
    ...assertRoutes(manifest, contribution),
    ...assertHandlers(manifest, contribution),
    ...syncContributionProblems(manifest, contribution),
  ];
  if (manifest.overview_projection?.rolling_window && typeof contribution.onDue !== "function") {
    problems.push("Rolling overview window requires onDue");
  }
  if (problems.length > 0) {
    throw pluginErrors.contribution_unredeemed(problems.join(". "), { key: "common.error.invalid" });
  }
}

/** The same machine on both sides: same version, same states with the same families, same initial and terminal states. */
function sameMachine(declared: StateMachineDeclaration, delivered: StateMachineDeclaration): boolean {
  const states = Object.entries(declared.states), terminal = new Set(declared.terminal);
  return declared.version === delivered.version && declared.initial === delivered.initial
    && Object.keys(delivered.states).length === states.length && states.every(([state, family]) => delivered.states[state] === family)
    && delivered.terminal.length === terminal.size && delivered.terminal.every(state => terminal.has(state));
}

/**
 * How many machines the Manifest declares that code returning none leaves unrun. Never a reason to refuse the start (decision 70, D-07):
 * the Runtime only reports it (`PluginStartNotice`).
 */
export interface PluginStartNotice {
  readonly code: "plugin.state_machines_undelivered";
  readonly plugin_id: string;
  readonly install_id: string;
  /** How many declared machines its code left unrun; never their ids, states or anything the plugin holds. */
  readonly machines: number;
}

export function undeliveredStateMachines(manifest: PluginManifest, contribution: PluginContribution): number {
  return contribution.state_machines === undefined ? manifest.state_machines?.length ?? 0 : 0;
}

/**
 * State machines are redeemed like everything else the Manifest declares: a machine the code runs but the Manifest does not
 * declare, or declares differently, fails the start and names the machine. Code that returns none owes none, whoever wrote it
 * (decision 70: state machines are declared by choice). Triggers are not part of the declaration and are never looked up (SMP-15).
 */
function assertStateMachines(manifest: PluginManifest, contribution: PluginContribution): string[] {
  const declared = new Map((manifest.state_machines ?? []).map(machine => [machine.machine_id, machine]));
  const delivered = contribution.state_machines;
  if (delivered === undefined) return [];
  if (!Array.isArray(delivered)) return ["Expected an array of state machines"];
  const problems: string[] = [], seen = new Set<string>();
  for (const [index, machine] of delivered.entries()) {
    const id = isRecord(machine) && typeof machine.machine_id === "string" ? machine.machine_id : undefined;
    try { inspectStateMachineDeclarations([machine], manifest.plugin_uuid); }
    catch {
      problems.push(`Invalid state machine declaration ${id ?? index}`);
      continue;
    }
    const expected = declared.get(machine.machine_id);
    if (seen.has(machine.machine_id)) problems.push(`Duplicate state machine ${id}`);
    else if (!expected) problems.push(`Undeclared state machine ${id}`);
    else if (!sameMachine(expected, machine)) problems.push(`Version, states or family mismatch for state machine ${id}`);
    seen.add(machine.machine_id);
  }
  for (const id of declared.keys()) if (!seen.has(id)) problems.push(`Missing state machine ${id}`);
  return problems;
}

const MAX_AVAILABILITY_ASKS = 32;
const MAX_CAPABILITY_ID_LENGTH = 256;

export function validAvailabilityAsks(key: string, asks: unknown): asks is readonly { readonly capability_id: string; readonly provider_id?: string }[] {
  if (!Array.isArray(asks) || asks.length > MAX_AVAILABILITY_ASKS) return false;
  const seen = new Set<string>();
  for (const ref of asks) {
    if (!isRecord(ref) || !isActionId(ref.capability_id) || ref.capability_id.length > MAX_CAPABILITY_ID_LENGTH || ref.capability_id === key
      || (ref.provider_id !== undefined && !isActionProviderId(ref.provider_id))) return false;
    const dedup = `${ref.capability_id}\0${ref.provider_id ?? ""}`;
    if (seen.has(dedup)) return false;
    seen.add(dedup);
  }
  return true;
}

function hasAvailabilityCycle(asksByAction: ReadonlyMap<string, readonly string[]>): boolean {
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    const current = state.get(id);
    if (current === 1) return true;
    if (current === 2) return false;
    state.set(id, 1);
    for (const next of asksByAction.get(id) ?? []) if (asksByAction.has(next) && visit(next)) return true;
    state.set(id, 2);
    return false;
  };
  return [...asksByAction.keys()].some(visit);
}

function assertActions(manifest: PluginManifest, contribution: PluginContribution): string[] {
  const problems: string[] = [];
  const expectedActions = new Map((manifest.actions ?? []).map(d => [d.capability_id, d.action]));
  const actions = new Set<string>();
  const asksByAction = new Map<string, readonly string[]>();
  for (const h of contribution.actions ?? []) {
    const key = `${h.capability_id}`;
    if (!expectedActions.has(key) || actions.has(key) || typeof h.handle !== "function") problems.push(`Undeclared, duplicate or missing action handler ${key}`);
    if ("owner_only" in h && !expectedActions.get(key)?.owner_only) problems.push(`Action ${key} must declare owner_only`);
    if (h.availability_asks !== undefined) {
      if (!validAvailabilityAsks(key, h.availability_asks)) problems.push(`Action ${key} availability_asks is invalid`);
      else asksByAction.set(key, h.availability_asks.map(ref => ref.capability_id));
    }
    actions.add(key);
  }
  if (hasAvailabilityCycle(asksByAction)) problems.push("Action availability_asks contains a cycle");
  for (const key of expectedActions.keys()) if (!actions.has(key)) problems.push(`Missing action ${key}`);
  return problems;
}

/**
 * The Manifest as far as a redeemed contribution delivers it: the declared actions it offers, in declared
 * order: every declared one, as redemption owes them all.
 */
export function offeredManifest(manifest: PluginManifest, contribution: PluginContribution): PluginManifest {
  const actions = new Set((contribution.actions ?? []).map(h => `${h.capability_id}`));
  return {
    ...manifest,
    ...(manifest.actions ? { actions: manifest.actions.filter(d => actions.has(`${d.capability_id}`)) } : {}),
  };
}

// ── Live offered contributions registry (formerly offered-contributions.ts) ─

export interface OfferedContributions {
  get(installId: string, readSource?: (source: PluginContributionSource) => void): PluginContribution | undefined;
  has(installId: string): boolean;
  /** `manifest` is the one the activation was redeemed against: it says which routes stream. */
  set(installId: string, contribution: PluginContribution, manifest: PluginManifest): void;
  delete(installId: string): void;
}

/**
 * What each running activation offers, keyed by installation. A route an activation offers runs as a call of its own (BL-403,
 * `runInPluginRoute`): while it is open, what a service refuses it reaches the handler as an error instead of nothing. When the
 * activation is withdrawn (it stops, crashes or is replaced), a request still waiting is answered at once with 403 and its route
 * ends, so what its code calls after the activation stopped does nothing (BL-411); a request that comes later, through a binding
 * someone kept, meets the same 403 and never reaches the handler. A streamed route is not answered early: the router's own watch
 * of the instance cancels the call (`PluginActiveInstance.watch`). A route's failure that carries a code of ours is answered by its kind, the
 * way every exit answers one (BL-404), so the plugin writes no catch of its own; any other failure goes on to the Host, which
 * answers it with its generic sentence and keeps the raw message out of the answer.
 */
export function createOfferedContributions(context: (installId: string) => PluginStartContext | undefined): OfferedContributions {
  const offered = new Map<string, Offer & { source?: PluginContributionSource }>();
  const remove = (installId: string) => {
    offered.get(installId)?.withdraw();
    offered.delete(installId);
  };
  return {
    get(installId, readSource) {
      const entry = offered.get(installId);
      if (readSource && entry?.source && pluginActivationOpen(entry.source.activation)) readSource(entry.source);
      return entry?.contribution;
    },
    has: installId => offered.has(installId),
    set(installId, contribution, manifest) {
      remove(installId);
      const activation = context(installId);
      offered.set(installId, { ...offer(contribution, manifest, activation), source: activation && { manifest, activation } });
    },
    delete: remove,
  };
}

interface Offer {
  readonly contribution: PluginContribution;
  withdraw(): void;
}

const stoppedAnswer = () => refusalAnswer(new ActionError("actions.forbidden", "The plugin instance stopped", { text_key: "common.error.plugin-unavailable" }));

function offer(contribution: PluginContribution, manifest: PluginManifest, context: PluginStartContext | undefined): Offer {
  if (!contribution.routes?.length) return { contribution, withdraw: () => undefined };
  // The router's own test for a streamed route (`routes.ts`): a route it streams is never raced against the 403 and cut short, and one
  // it answers plainly is answered 403 at once.
  const streamed = new Set((manifest.routes ?? []).filter(streamsLines).map(route => route.route_id));
  const waiting = new Set<() => void>();
  let withdrawn = false;
  const answer = (binding: PluginRouteBinding, request: PluginRouteRequest): Promise<PluginRouteResponse> => {
    if (withdrawn) return Promise.resolve(stoppedAnswer());
    const route: PluginRouteCall = { route_id: binding.route_id, instance: context, caller: request.execution, parent: currentPluginInvocation() };
    let answerStopped: (response: PluginRouteResponse) => void = () => undefined;
    const ended = new Promise<PluginRouteResponse>(resolve => { answerStopped = resolve; });
    const end = () => { endPluginRoute(route); answerStopped(stoppedAnswer()); };
    waiting.add(end);
    // After a withdrawal the 403 has answered: an uncoded error the handler's tail throws then reaches only the race, and is dropped on
    // purpose. The request was answered and the tail's service calls do nothing (BL-411); no Host log records it yet.
    const handled = new Promise<PluginRouteResponse>(resolve => resolve(runInPluginRoute(route, () => {
      const permission = manifest.routes?.find(item => item.route_id === binding.route_id)?.permission;
      if (permission) context?.requireGrant(permission);
      return binding.handle(request);
    }))).catch(codedAnswer);
    return (streamed.has(binding.route_id) ? handled : Promise.race([handled, ended])).finally(() => waiting.delete(end));
  };
  return {
    contribution: { ...contribution, routes: contribution.routes.map(binding => ({ ...binding, handle: (request: PluginRouteRequest) => answer(binding, request) })) },
    withdraw() {
      withdrawn = true;
      for (const end of waiting) end();
      waiting.clear();
    },
  };
}

function codedAnswer(error: unknown): PluginRouteResponse {
  if (isCodedFailure(error)) return codedRouteAnswer(error);
  throw error;
}

// ── State machine registry (formerly state-machine-registry.ts) ────────────

/** Read-only installation metadata from the Host's declaration directory, including unavailable Manifests. */
export interface StateMachinePluginSource {
  readonly plugin_id: string;
  readonly source: "platform" | "installed";
  readonly manifest?: PluginManifest;
  readonly record?: Pick<PluginInstanceRecord, "install_id" | "state">;
}
/** Optional single-key lookup hint so `state_machines.get` and plugin-filtered `list` avoid scanning every installed plugin. */
export interface StateMachineSourceFilter {
  /** Target plugin UUID, or `""` when only platform machines can match. */
  readonly plugin_id?: string;
  readonly install_id?: string;
}
type ReadSources = (projectId: string | undefined, assertCurrent: () => void, filter?: StateMachineSourceFilter) => Promise<readonly StateMachinePluginSource[]>;

const PLATFORM_ENTRIES: readonly StateMachineRegistryEntry[] = Object.freeze([Object.freeze({
  owner: "platform", owner_id: "platform.plugin-runtime", scope: "platform", source: "platform",
  install_id: null, installation_state: null, machines: Object.freeze([PLUGIN_LIFECYCLE_MACHINE.describe()]),
} satisfies StateMachineRegistryEntry)]);

/** What a Manifest declares, copied field by field after the declaration check: a stored Manifest is data, and only these five fields leave. */
function declaredMachines(manifest: PluginManifest): { machines: readonly StateMachineDeclaration[]; unknown?: "declaration_invalid" } {
  try { inspectStateMachineDeclarations(manifest.state_machines, manifest.plugin_uuid); }
  catch { return { machines: [], unknown: "declaration_invalid" }; }
  return { machines: (manifest.state_machines ?? []).map(machine => ({
    machine_id: machine.machine_id, version: machine.version, states: { ...machine.states }, initial: machine.initial, terminal: [...machine.terminal],
  })) };
}

/**
 * The registry: a projection of definitions and stored Manifests, never a table of its own. An installation whose Manifest cannot be
 * read is listed as unknown with the reason. An uninstalled plugin leaves no entry.
 */
export function projectStateMachines(sources: readonly StateMachinePluginSource[]): StateMachineRegistryEntry[] {
  return [...PLATFORM_ENTRIES, ...sources.map(({ plugin_id, source, record, manifest }): StateMachineRegistryEntry => ({
    owner: "plugin", owner_id: plugin_id, scope: manifest?.runtime?.scope ?? "project", source,
    install_id: record?.install_id ?? null, installation_state: record?.state ?? null,
    ...(manifest?.plugin_uuid === plugin_id ? declaredMachines(manifest) : { machines: [], unknown: "manifest_unavailable" }),
  }))];
}

/**
 * `system.state-machines`: the read-only registry. It stays registered on a host without a Home and answers an empty list with the reason.
 * A query reads stored Manifests only: it starts no plugin, runs no plugin code and grants nothing.
 */
export function stateMachineActionProvider(readSources?: ReadSources): ActionProviderRegistration {
  const read = async (caller: ActionCallContext, filter?: StateMachineSourceFilter) => {
    const assertCurrent = () => assertCallerCurrent(caller);
    assertCurrent();
    // The project is the caller's own, never one named in the input (MCP and Agents get it from their connection).
    const entries = readSources ? projectStateMachines(await readSources(caller.project_id ?? undefined, assertCurrent, filter)) : [];
    assertCurrent();
    return entries;
  };
  return {
    provider: { provider_id: STATE_MACHINES_PROVIDER_ID, title: "State machine registry", title_text: { owner: "workbench", key: "workbench.provider.state-machines" }, kind: "system" },
    definitions: [stateMachineActions.list, stateMachineActions.get],
    handlers: [
      bindActionHandler(stateMachineActions.list, async (input, caller): Promise<StateMachineListResult> => {
        const all = await read(caller, input.plugin_id ? { plugin_id: input.plugin_id } : undefined);
        const entries = input.plugin_id ? all.filter(entry => entry.owner === "plugin" && entry.owner_id === input.plugin_id) : all;
        if (!readSources) return { entries, empty_reason: "no_home" };
        return entries.some(entry => entry.owner === "plugin") ? { entries } : { entries, empty_reason: "no_plugins_in_scope" };
      }),
      bindActionHandler(stateMachineActions.get, async (input, caller) => {
        const split = input.machine_id.lastIndexOf(".");
        const isPlatform = PLATFORM_ENTRIES.some(entry => entry.machines.some(machine => machine.machine_id === input.machine_id));
        const owner = isPlatform || split <= 0 ? "" : input.machine_id.slice(0, split);
        const all = await read(caller, { plugin_id: owner, ...(input.install_id ? { install_id: input.install_id } : {}) });
        const found = all.find(entry => (!input.install_id || entry.install_id === input.install_id)
          && entry.machines.some(machine => machine.machine_id === input.machine_id));
        return { entry: found ? { ...found, machines: found.machines.filter(machine => machine.machine_id === input.machine_id) } : null };
      }),
    ],
  };
}
