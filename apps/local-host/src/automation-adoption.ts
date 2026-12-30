import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  ActionError, bindActionHandler, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionProviderRegistration,
  type ActionUserAction, type ExactActionReference, assertCallerCurrent
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isDirectLocalPerson, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import {
  AUTOMATION_ADOPTION_PROVIDER_ID, automationAdoptionActions as actions,
  type AutomationAdoptInput, type AutomationAdoptResult, type AutomationGap, type AutomationUndoResult,
} from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { CONNECTOR_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/connector-host";
import {
  SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION, skillCatalogActions,
  type SkillCatalogEntry, type SkillSettingsSetRequest,
} from "@molis-ai/molis-work-contracts/services/skills";
import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openedAgentDefinitions } from "./agent-definitions/agent-definitions.js";
import { projectAgentDefinitionEntries } from "./agent-definitions/kit-report.js";
import { observedSkillCatalog } from "./agent-definitions/skill-catalog-host.js";
import { withSkillSettingReceipt } from "./agent-definitions/skill-catalog.js";
import {
  changeOfferRecord, hideAutomationSuggestions, readOfferRecord,
  type AdoptedSkill, type AutomationCandidate, type OfferedItem, type ScannedCommands, type ScanServiceHints,
} from "./automation-recommender/index.js";
import { assertPassiveProjectAvailable } from "./directory-access.js";
import { hasProtectedWebAction } from "./installed-stage-identity.js";
import { integrationRegistryFor } from "./integration-registry.js";
import { PREINSTALLED_LIST } from "./preinstalled-packages.js";
import {
  connectorDirectory, connectorManagementActions, connectorSetupAction, type IntegrationDeclarationsView, listConnectorSettingsCards,
  withConnectorConnections,
} from "@molis-ai/molis-work-service-connectors";
import { sceneUsesSkill } from "@molis-ai/molis-work-service-blueprints";
import { liveObservation } from "./observation-live.js";
import { onboardingTakers, type OnboardingTaker } from "./onboarding.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { observedScopeInstallations, type ScopeInstallation } from "./scope-installations.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { DEFAULT_WEB_LOCALE } from "./web-locale.js";

// ---- Automation card decision authority ----

interface CardDecision {
  readonly project_id: string;
  readonly work_id?: string;
  readonly action: ExactActionReference;
  readonly input: unknown;
  assertCurrent(): void;
  readonly receipt?: { record(adoptionId: string): void; clear(adoptionId: string): void };
}

const pending = new WeakMap<ActionUserAction, CardDecision>();
const refused = () => new ActionError("actions.forbidden", "Personal project confirmation required", { text_key: "workbench.automation-adoption.error.personal" });

/** Bind the issued panel request to one dispatch, regardless of what other person actions it can read. */
export async function withAutomationCardDecision<T>(entry: ActionUserAction, decision: CardDecision, invoke: () => Promise<T>): Promise<T> {
  if (!hasProtectedWebAction(entry) || pending.has(entry)) throw refused();
  decision.assertCurrent();
  const held = { ...decision, action: { ...decision.action }, input: structuredClone(decision.input) };
  pending.set(entry, held);
  try { return await invoke(); }
  finally { pending.delete(entry); }
}

export function takeAutomationCardDecision(caller: ActionCallContext, action: ExactActionReference, input: unknown): CardDecision {
  const entry = caller.user_action;
  if (!hasProtectedWebAction(entry)) throw refused();
  const held = pending.get(entry);
  if (!held || caller.project_id !== held.project_id || !isDeepStrictEqual(action, held.action) || !isDeepStrictEqual(input, held.input)) throw refused();
  pending.delete(entry);
  held.assertCurrent();
  return held;
}

// ---- Automation adoption provider ----

export interface AutomationAdoptionPorts {
  readonly home: string;
  clientFor(caller: ActionCallContext): ActionClient;
  incarnation(caller: ActionCallContext): Promise<string>;
}

const skillsRef = { capability_id: skillCatalogActions.list.capability_id, provider_id: SKILLS_PROVIDER_ID };
const setStateRef = { capability_id: skillCatalogActions.setState.capability_id, provider_id: SKILLS_PROVIDER_ID };
const setupRef = { capability_id: connectorSetupAction.capability_id, provider_id: CONNECTOR_PROVIDER_ID };
const cancelSetupRef = { capability_id: connectorManagementActions.cancel.capability_id, provider_id: CONNECTOR_PROVIDER_ID };

function person(caller: ActionCallContext): string {
  if (!isDirectLocalPerson(caller) || !caller.project_id) throw refused();
  return caller.project_id;
}

async function subjectOf(ports: AutomationAdoptionPorts, caller: ActionCallContext) {
  const project = person(caller);
  return { actor: caller.actor_id, project, incarnation: await ports.incarnation(caller) };
}

const sameSkill = (row: SkillCatalogEntry, item: { install_id: string; skill_id: string }) => row.ref.install_id === item.install_id && row.ref.skill_id === item.skill_id;
const assertCurrent = (caller: ActionExecutionContext) => {
  assertCallerCurrent(caller);
};

function recordSkillDecision(home: string, caller: ActionExecutionContext, workId: string | undefined,
  adoptionId: string, skill: AdoptedSkill, stage: "adopted" | "undone") {
  if (!workId) return;
  liveObservation(home)?.sink("automation").bind(caller).record({ fact: "automation.adoption", stage, outcome: "succeeded",
    work: { work_ref: workId }, subjects: [{ kind: "skill", id: skill.skill_id, version: skill.revision }],
    detail: { receipt_id: adoptionId, install_id: skill.install_id }, evidence: [{ role: "receipt", ref: { kind: "content", media_type: "application/json",
      text: JSON.stringify({ adoption_id: adoptionId, install_id: skill.install_id, skill_id: skill.skill_id, adopted_revision: skill.revision, stage }) } }] });
}

async function adopt(ports: AutomationAdoptionPorts, input: AutomationAdoptInput, caller: ActionExecutionContext): Promise<AutomationAdoptResult> {
  const decision = takeAutomationCardDecision(caller, { capability_id: actions.adopt.capability_id, provider_id: AUTOMATION_ADOPTION_PROVIDER_ID }, input);
  const subject = await subjectOf(ports, caller);
  const record = readOfferRecord(ports.home, subject);
  const offered = new Map(record.offered.map(item => [item.id, item]));
  const picked = (ids: readonly string[]) => ids.map(id => {
    const item = offered.get(id);
    if (!item) throw new ActionError("actions.conflict", "Suggestion no longer in the latest offer", { text_key: "workbench.automation-adoption.error.expired" });
    return item;
  });
  const adopting = picked(input.adopt), never = picked(input.never);
  if (adopting.some(item => input.never.includes(item.id))) throw new ActionError("actions.input_invalid", "Cannot adopt and hide the same suggestion", { text_key: "workbench.automation-adoption.error.incompatible" });
  if (!adopting.length && !never.length) throw new ActionError("actions.input_invalid", "No adoption or dismissal selected", { text_key: "workbench.automation-adoption.error.empty" });
  const client = ports.clientFor(caller);
  const skills = adopting.filter((item): item is Extract<OfferedItem, { kind: "skill" }> => item.kind === "skill");
  const connections = adopting.filter((item): item is Extract<OfferedItem, { kind: "connection" }> => item.kind === "connection");
  if (connections.length > 1) throw new ActionError("actions.input_invalid", "Multiple services selected", { text_key: "workbench.automation-adoption.error.one-service" });

  let catalog: SkillCatalogEntry[] = [];
  if (skills.length) catalog = (await client.invoke(caller, skillsRef, {}) as { skills: SkillCatalogEntry[] }).skills;
  const current = skills.map(item => {
    const row = catalog.find(entry => sameSkill(entry, item));
    if (!row) throw new ActionError("actions.conflict", "Suggested skill changed", { text_key: "workbench.automation-adoption.error.changed", text_args: { title: item.title } });
    if (!row.availability.available) throw new ActionError("actions.conflict", "Suggested skill unavailable", { text_key: "workbench.automation-adoption.error.unavailable", text_args: { title: item.title } });
    return { item, row };
  });
  const service = connections[0];
  const options = service ? (await listConnectorSettingsCards(ports.home)).find(row => row.connector_id === service.service_id)?.method_options ?? [] : [];
  const method = options.find(option => option.kind === "oauth" && option.login_ready) ?? options.find(option => option.kind === "token");
  if (service && !method) throw new ActionError("actions.conflict", "Service setup unavailable here", { text_key: "workbench.automation-adoption.error.connect", text_args: { title: service.title } });

  const adopted: AdoptedSkill[] = [];
  const adoptionId = randomUUID(), at = new Date().toISOString();
  let prepared: { authorization_id: string; created: boolean } | undefined;
  const saveReceipt = (items: readonly AdoptedSkill[]) => changeOfferRecord(ports.home, subject, previous => ({ result: undefined,
    next: { ...previous, adoptions: [...previous.adoptions.filter(row => row.adoption_id !== adoptionId),
      ...(items.length ? [{ adoption_id: adoptionId, at, skills: items, undone: false }] : [])] } }));
  try {
    for (const { item, row } of current) {
      if (row.state !== "off") continue;
      const update: SkillSettingsSetRequest = { scope: "project", install_id: item.install_id, skill_id: item.skill_id, state: input.skill_state };
      await withSkillSettingReceipt({ actor_id: caller.actor_id, project_id: caller.project_id, input: update, record: (after, previous) => {
        const skill: AdoptedSkill = { install_id: item.install_id, skill_id: item.skill_id, title: item.title, revision: after.settings_revision, restore: previous ?? "inherit" };
        saveReceipt([...adopted, skill]);
        try { decision.receipt?.record(adoptionId); }
        catch (error) { saveReceipt(adopted); throw error; }
        adopted.push(skill);
      } }, () => client.invoke(caller, setStateRef, update));
    }
    if (service && method) {
      prepared = await client.invoke(caller, setupRef, { service_id: service.service_id, method: method.kind, display_name: service.title, expected_revision: null }) as NonNullable<typeof prepared>;
    }
    if (never.length) {
      await caller.beforeEffect();
      hideAutomationSuggestions(ports.home, subject, never.map(item => ({ id: item.id, title: item.title })), () => assertCurrent(caller));
    }
  } catch (error) {
    if (!adopted.length && !prepared?.created) throw error;
    let needsSkillUndo = adopted.length > 0;
    const retained = new Set(adopted);
    try {
      await caller.beforeEffect();
      for (const skill of [...adopted].reverse()) {
        try {
          await client.invoke(caller, setStateRef, { scope: "project", install_id: skill.install_id, skill_id: skill.skill_id, state: skill.restore });
          retained.delete(skill);
        } catch (restoreError) {
          if (!(restoreError instanceof ActionError) || restoreError.code !== "skills.not_found") throw restoreError;
        }
      }
      await caller.beforeEffect();
      if (adopted.length) {
        saveReceipt([]);
        decision.receipt?.clear(adoptionId);
        needsSkillUndo = false;
      }
      if (prepared?.created) await client.invoke(caller, cancelSetupRef, { authorization_id: prepared.authorization_id, expected_status: "prepared" });
    } catch {
      if (needsSkillUndo) for (const skill of retained) recordSkillDecision(ports.home, caller, decision.work_id, adoptionId, skill, "adopted");
      throw new ActionError(error instanceof ActionError ? error.code : "actions.outcome_unknown", "Could not reconcile suggestion adoption", {
        text_key: needsSkillUndo ? "workbench.automation-adoption.reconcile-skills" : "workbench.automation-adoption.reconcile-connection",
        recovery: "check_result", cause: error,
      });
    }
    throw error;
  }
  for (const skill of adopted) recordSkillDecision(ports.home, caller, decision.work_id, adoptionId, skill, "adopted");
  const enabled = current.filter(({ row }) => row.state === "off").map(({ item }) => ({ id: item.id, title: item.title }));
  const alreadyOn = current.filter(({ row }) => row.state !== "off").map(({ item }) => item.title);
  const parts = [
    ...(enabled.length ? [uiText.text(input.skill_state === "auto" ? "workbench.automation-adoption.skills-auto" : "workbench.automation-adoption.skills-manual", { names: listArg(enabled.map(item => item.title)) })] : []),
    ...(alreadyOn.length ? [uiText.text("workbench.automation-adoption.already-on", { names: listArg(alreadyOn) })] : []),
    ...(service ? [uiText.text("workbench.automation-adoption.connect-next", { name: service.title })] : []),
    ...(never.length ? [uiText.text("workbench.automation-adoption.never-again", { names: listArg(never.map(item => item.title)) })] : []),
  ];
  return { ...(adopted.length ? { adoption_id: adoptionId, kit_section: "kit" as const } : {}), summary: parts.join(" "), enabled, hidden: never.map(item => ({ id: item.id, title: item.title })),
    ...(prepared ? { authorization_id: prepared.authorization_id } : {}) };
}

async function undo(ports: AutomationAdoptionPorts, input: { adoption_id: string }, caller: ActionExecutionContext): Promise<AutomationUndoResult> {
  const decision = takeAutomationCardDecision(caller, { capability_id: actions.undo.capability_id, provider_id: AUTOMATION_ADOPTION_PROVIDER_ID }, input);
  const subject = await subjectOf(ports, caller);
  const adoption = readOfferRecord(ports.home, subject).adoptions.find(row => row.adoption_id === input.adoption_id);
  if (!adoption) throw new ActionError("actions.missing", "Adoption receipt not found", { text_key: "workbench.automation-adoption.error.missing" });
  if (adoption.undone) return { adoption_id: adoption.adoption_id, restored: [], kept: [],
    summary: uiText.text("workbench.automation-adoption.already-undone") };
  const client = ports.clientFor(caller);
  const { skills } = await client.invoke(caller, skillsRef, {}) as { skills: SkillCatalogEntry[] };
  const restored: string[] = [], kept: { title: string; reason: string }[] = [];
  for (const skill of adoption.skills) {
    const live = skills.find(row => sameSkill(row, skill));
    if (!live) { kept.push({ title: skill.title, reason: uiText.text("workbench.automation-adoption.skill-removed") }); continue; }
    if (live.state === "off") { kept.push({ title: skill.title, reason: uiText.text("workbench.automation-adoption.already-off") }); continue; }
    if (live.settings_revision !== skill.revision) { kept.push({ title: skill.title, reason: uiText.text("workbench.automation-adoption.changed-since") }); continue; }
    if (sceneUsesSkill(ports.home, { actor_id: subject.actor, project_id: subject.project }, skill)) { kept.push({ title: skill.title, reason: uiText.text("workbench.automation-adoption.scene-uses") }); continue; }
    try {
      await client.invoke(caller, setStateRef, { scope: "project", install_id: skill.install_id, skill_id: skill.skill_id, state: skill.restore });
      restored.push(skill.title);
      recordSkillDecision(ports.home, caller, decision.work_id, adoption.adoption_id, skill, "undone");
    } catch (error) {
      if (!(error instanceof ActionError)) throw error;
      if (error.code === "skills.not_found") kept.push({ title: skill.title, reason: uiText.text("workbench.automation-adoption.skill-removed") });
      else throw error;
    }
  }
  await caller.beforeEffect();
  changeOfferRecord(ports.home, subject, record => ({ result: undefined,
    next: { ...record, adoptions: record.adoptions.map(row => row.adoption_id === adoption.adoption_id ? { ...row, undone: true } : row) } }), () => assertCurrent(caller));
  const summary = [
    restored.length ? uiText.text("workbench.automation-adoption.undone", { names: listArg(restored) }) : uiText.text("workbench.automation-adoption.nothing-undone"),
    ...kept.map(row => uiText.text("workbench.automation-adoption.kept", { name: row.title, reason: row.reason })),
  ].join(" ");
  return { adoption_id: adoption.adoption_id, summary, restored, kept };
}

export function automationAdoptionProvider(ports: AutomationAdoptionPorts): ActionProviderRegistration {
  return {
    provider: { provider_id: AUTOMATION_ADOPTION_PROVIDER_ID, title: "项目自动化建议", title_text: { owner: "workbench", key: "workbench.provider.automation-adoption" }, kind: "system" },
    definitions: [actions.adopt, actions.undo],
    handlers: [
      bindActionHandler(actions.adopt, (input, caller) => adopt(ports, input, caller)),
      bindActionHandler(actions.undo, (input, caller) => undo(ports, input, caller)),
    ],
  };
}

// ---- Automation candidates & project snapshots ----

const CHECK_KINDS = { types: "workbench.checks.suggest.types", lint: "workbench.checks.suggest.lint", test: "workbench.checks.suggest.test" } as const;
const changed = () => new ActionError("actions.conflict", "Suggested provider changed", { text_key: "workbench.automation.item-changed" });

function skillCandidate(skill: SkillCatalogEntry, loc: string): AutomationCandidate {
  const { ref, pack } = skill;
  return { category: "skills", key: JSON.stringify([ref.source.plugin_id, ref.skill_id]), title: skill.name, names: [ref.skill_id],
    purpose: { description: skill.description, ...skill.when_to_use ? { when_to_use: skill.when_to_use } : {} },
    // Installed is in use, and one that is off was turned off by the person: a card never asks them to turn it back on.
    existing: true, reason: skill.when_to_use || skill.description,
    effect: readWorkbenchText("workbench.automation-candidates.skill-effect", loc),
    requirements: [pack.title, pack.publisher_label, ...skill.tools],
    risk: skill.runs_scripts
      ? readWorkbenchText("workbench.automation-candidates.skill-risk-scripts", loc)
      : readWorkbenchText("workbench.automation-candidates.skill-risk-quota", loc), next: { kind: "skill", ref } };
}

function connectorCandidates(home: string, registry: IntegrationDeclarationsView, loc: string) {
  const current = () => new Set(withConnectorConnections(home, store => store.list().map(row => row.service_id), true) ?? []);
  const seen = current();
  const canConnect = (row: ReturnType<typeof connectorDirectory>[number]) => row.method_options?.some(method =>
    method.kind === "token" || method.kind === "oauth" && method.login_ready || method.kind === "cli" && method.cli?.setup_available);
  const declared = new Map(registry.connectionServices().flatMap(service => service.declaration.project_hints
    ? [[service.declaration.service_id, service.declaration.project_hints] as const] : []));
  const hints: ScanServiceHints[] = [];
  const rows = connectorDirectory(registry).flatMap((row): AutomationCandidate[] => {
    const id = row.connector_id, projectHints = declared.get(id);
    if (!projectHints || !canConnect(row)) return [];
    if (!seen.has(id)) hints.push({ service_id: id, ...projectHints });
    return [{ category: "connections", key: id, title: row.title, service: id, existing: seen.has(id),
      reason: row.summary, effect: readWorkbenchText("workbench.automation-candidates.connection-effect", loc),
      requirements: [readWorkbenchText("workbench.automation-candidates.connection-requirement", loc)],
      risk: readWorkbenchText("workbench.automation-candidates.connection-risk", loc),
      next: { kind: "connection", service_id: id } }];
  });
  return { rows, hints, assertCurrent: () => {
    const live = current();
    const services = new Map(connectorDirectory(registry).map(row => [row.connector_id, row]));
    for (const row of rows) {
      const service = services.get(row.key);
      if (!service || !canConnect(service) || seen.has(row.key) !== live.has(row.key)) throw changed();
    }
  } };
}

export async function automationCandidates(home: string, source: ProjectPluginHost, project: LocalHostProjectReference, caller: ActionCallContext,
  projectAllows: (plugin: string) => boolean | undefined) {
  const rows: AutomationCandidate[] = [], gaps: AutomationGap[] = [];
  const loc = caller.locale ?? DEFAULT_WEB_LOCALE;
  const connectors = connectorCandidates(home, integrationRegistryFor(home), loc);
  rows.push(...connectors.rows);

  const definitions = openedAgentDefinitions(home);
  const tracked = new Map<string, ScopeInstallation>();
  const settingsRevisions = new Map<string, number>();
  const settingsKey = (install: string, skill: string) => install + "\0" + skill;
  const scope = await observedScopeInstallations(source, project);
  // The project may not have been opened yet, so its plugins are asked by what they declare and what it has switched on, not by what runs.
  const checksPage = [...scope.installations.flatMap(({ manifest }) => manifest ?? []), ...PREINSTALLED_LIST.map(({ manifest }) => manifest)]
    .find(manifest => manifest.ui.views?.some(view => view.settings_checks) && projectAllows(manifest.plugin_uuid) === true)?.plugin_uuid;
  if (definitions) {
    const installations = new Map(scope.installations.map(row => [row.record.install_id, row]));
    const track = (id: string) => {
      const row = installations.get(id), record = row?.record;
      if (!row || !record || row.recoveryCode || record.state !== "running" || projectAllows(record.plugin_id) === false) return false;
      tracked.set(id, row);
      return true;
    };
    const catalog = observedSkillCatalog(home, source, definitions, scope);
    const skills = await catalog.list({ actor_id: caller.actor_id, project_id: caller.project_id, audience: "user", principal: caller.principal, locale: caller.locale, signal: caller.signal,
      permissions: [SKILLS_READ_PERMISSION] }, {});
    for (const skill of skills.skills) {
      if (!skill.availability.available || !track(skill.ref.install_id)) continue;
      settingsRevisions.set(settingsKey(skill.ref.install_id, skill.ref.skill_id), skill.settings_revision);
      rows.push(skillCandidate(skill, loc));
    }
    const roles = projectAgentDefinitionEntries(home, definitions, scope.installations, caller.locale, project.project_id);
    for (const row of roles.entries) {
      if (row.kind !== "role" || row.ref.kind !== "plugin" || !row.role.subagent || !row.availability.available
        || row.source?.kind !== "plugin" || !track(row.source.install_id)) continue;
      rows.push({ category: "roles", key: JSON.stringify([row.ref.owner_id, row.ref.role_id]), title: row.name, names: [row.ref.role_id],
        purpose: { description: row.description }, reason: row.description, effect: readWorkbenchText("workbench.automation-candidates.role-effect", loc),
        requirements: [row.source.title, row.source.publisher_label, ...row.declares.tools],
        risk: readWorkbenchText("workbench.automation-candidates.role-risk", loc),
        next: { kind: "role", owner_id: row.ref.owner_id, role_id: row.ref.role_id } });
    }
  } else gaps.push({ code: "directory-unavailable", category: "skills" }, { code: "directory-unavailable", category: "roles" });
  // The person's checks stand on the settings page of a plugin that gives them a place: with none in use here there is nowhere to add one.
  const permissions = source.localHost?.permissions?.service;
  if (!permissions || !checksPage) gaps.push({ code: "directory-unavailable", category: "hooks" });
  gaps.push({ code: "directory-unavailable", category: "commands" });
  const checks = (found: readonly ScannedCommands[]): AutomationCandidate[] => !permissions || !checksPage ? [] : found.flatMap(({ workspace_id, path, commands }) => {
    const existing = permissions.listGrantsSync({ scopeKey: permissionScopeKey({ kind: "partition", partitionId: project.project_id }), subjectKey: subjectKeyOf({ kind: "folder_checks", workspaceId: workspace_id }), effect: "allow" }).length > 0;
    return commands.map(({ command, kind }): AutomationCandidate => ({ category: "hooks", key: JSON.stringify([workspace_id, command]), title: readWorkbenchText(CHECK_KINDS[kind], loc), names: [], named_in: { workspace_id, path }, existing,
      reason: readWorkbenchText("workbench.automation-candidates.check-reason", loc), effect: readWorkbenchText("workbench.automation-candidates.check-effect", loc), requirements: [command],
      risk: readWorkbenchText("workbench.automation-candidates.check-risk", loc), next: { kind: "check", plugin_id: checksPage, workspace_id } }));
  });
  return { rows, gaps, checks, hints: connectors.hints, assertCurrent: () => {
    const settings = definitions?.skills.effectiveSettings(project.project_id);
    for (const [key, revision] of settingsRevisions) if ((settings?.get(key)?.revision ?? 0) !== revision) throw changed();
    for (const row of tracked.values()) row.assertCurrent();
    connectors.assertCurrent();
  } };
}

export function projectDocumentTakers(catalog: MolisWorkProjectCatalog, projectId: string): OnboardingTaker<"documents">[] {
  const enabled = new Set(catalog.enabledPartitionPlugins(projectId));
  return onboardingTakers("documents", { id: projectId, home: catalog.homeDirectory }).filter(taker => enabled.has(taker.plugin_id));
}

export function automationProjectSnapshot(home: string, catalog: MolisWorkProjectCatalog, reference: LocalHostProjectReference, scan: boolean) {
  assertPassiveProjectAvailable(home, reference.project_id);
  const project = catalog.getProject(reference.project_id);
  if (resolve(project.database_path) !== reference.storage_key || catalog.recycle.isRecycled(reference.project_id)) {
    throw new ActionError("actions.conflict", "Project identity changed", { text_key: "workbench.automation.error.project-changed" });
  }
  const incarnation = JSON.stringify([project.created_at, reference.storage_key]);
  if (!scan) return { incarnation, folders: [], revision: null, plugins: null };
  return { incarnation, ...catalog.personInputDirectories(project.project_id), plugins: catalog.projectPluginMembershipWithRevision(project.project_id).revision };
}

type ProjectObservation = ReturnType<typeof automationProjectSnapshot>;
export function assertAutomationProject(seen: ProjectObservation, current: ProjectObservation): void {
  if (!isDeepStrictEqual(seen, current)) throw new ActionError("actions.conflict", "Project or directory access changed", { text_key: "workbench.automation.error.access-changed" });
}
