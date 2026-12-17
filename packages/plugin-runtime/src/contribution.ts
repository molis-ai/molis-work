import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { inspectStateMachineDeclarations } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import { syncContributionProblems } from './sync-contribution.js';
import { declaresOwner } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  type PluginContribution,
  type PluginManifest,
  type StateMachineDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin";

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

  const inputs = manifest.ports?.inputs ?? [];
  if ((contribution.onUpstreamReady || contribution.onUpstreamUnavailable) && inputs.length === 0) {
    problems.push("Upstream callbacks require input ports");
  }
  if (inputs.length > 0 && !contribution.onUpstreamReady) {
    problems.push("Input ports require onUpstreamReady");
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

function assertActions(manifest: PluginManifest, contribution: PluginContribution): string[] {
  const problems: string[] = [];
  const expectedActions = new Map((manifest.actions ?? []).map(d => [d.capability_id, d.action]));
  const actions = new Set<string>();
  for (const h of contribution.actions ?? []) {
    const key = `${h.capability_id}`;
    if (!expectedActions.has(key) || actions.has(key) || typeof h.handle !== "function") problems.push(`Undeclared, duplicate or missing action handler ${key}`);
    if ("owner_only" in h && !expectedActions.get(key)?.owner_only) problems.push(`Action ${key} must declare owner_only`);
    actions.add(key);
  }
  for (const key of expectedActions.keys()) if (!actions.has(key)) problems.push(`Missing action ${key}`);
  const expectedScenes = new Set((manifest.action_scenes ?? []).map(d => `${d.scene_id}@${d.version}`));
  const scenes = new Set<string>();
  for (const h of contribution.action_scenes ?? []) {
    const key = `${h.scene_id}@${h.version}`;
    if (!expectedScenes.has(key) || scenes.has(key) || [h.bindings, h.bind, h.consume].some(f => typeof f !== "function")) {
      problems.push(`Undeclared, duplicate or incomplete scene handler ${key}`);
    }
    scenes.add(key);
  }
  for (const key of expectedScenes) if (!scenes.has(key)) problems.push(`Missing scene handler ${key}`);
  return problems;
}

/**
 * The Manifest as far as a redeemed contribution delivers it: the declared actions and scenes it offers, in declared
 * order: every declared one, as redemption owes them all.
 */
export function offeredManifest(manifest: PluginManifest, contribution: PluginContribution): PluginManifest {
  const actions = new Set((contribution.actions ?? []).map(h => `${h.capability_id}`));
  const scenes = new Set((contribution.action_scenes ?? []).map(h => `${h.scene_id}@${h.version}`));
  return {
    ...manifest,
    ...(manifest.actions ? { actions: manifest.actions.filter(d => actions.has(`${d.capability_id}`)) } : {}),
    ...(manifest.action_scenes ? { action_scenes: manifest.action_scenes.filter(d => scenes.has(`${d.scene_id}@${d.version}`)) } : {}),
  };
}
