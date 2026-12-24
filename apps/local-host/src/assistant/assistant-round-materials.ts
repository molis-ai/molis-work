import { pickedTextMaterial, promptBody, type PromptMaterial, SKILL_BINDINGS } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { choosableRoles, roleKey, readWorkSubject, whereNow, workPartition, workReference, type AssistantServicePorts, type RoundMaterials } from "./assistant-service-shared.js";
import { earlierAttachments } from "./assistant-earlier-attachments.js";
import { firstDayOfWeek, localDate, zonedTimestamp, questionDraftMaterial } from "@molis-ai/molis-work-plugin-sdk";
import { methodKey, roundDirectory, roundMaterialId, type MethodHandoff, landingMaterials, formatPageContextLines, formatSentMaterialBlock, isExternalSessionObject, type ReadMaterial, chunked } from "./assistant-external-sessions.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { agentTextMaterialContent, planTextMaterial, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PERSONAL_SPACE_PROJECT_ID, type ActionSubjectContext, type ActionView, actionReasonForModel, isIrreversible, isSubjectReader } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantDelegations, ToldDelegations } from "./assistant-delegation.js";
import type { AssistantFolder, AssistantMethod, AssistantContextSnapshot, AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { ASSISTANT_METHOD_ACTIONS } from "./assistant-line-actions.js";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { MAINLINE_PROVIDER_ID, mainlineItemActions, type MainlineContentsResult, type MainlineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { identity } from "./assistant-relations.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import { assistantErrors } from "./assistant-errors.js";
import { handoffChecks } from "./assistant-handoff.js";
import type { PersonActions } from "./assistant-executor.js";
import { readPickedPiece } from "./assistant-attachments.js";
import { skillChoiceRow, skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { describeObjects } from "./assistant-present.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import type { KnowledgeDispatchControl, PreparedKnowledgeCatalog } from "../knowledge-actions.js";
import type { SpacePlugins } from "../plugin-directory.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { webLanguage, type WebLocale } from "../web-locale.js";
import { CONNECTOR_MCP_PROVIDER_PREFIX } from "@molis-ai/molis-work-contracts/services/connector-host";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, knowledgeCatalogText } from "@molis-ai/molis-work-contracts/services/knowledge";
import { directEligible } from "./assistant-round-actions.js";
import { AGENT_QUESTION_UNAVAILABLE_KEYS, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import {
  connectorAuthorizationInitiator, connectorAuthorizationStatus, connectorManagementActions, pendingConnectorAuthorizationsForSession,
} from "@molis-ai/molis-work-service-connectors";

/**
 * The person's materials in send order, within the person's own budget (one per material, one for the send). Long text travels by
 * reference, and plugin roles travel separately. A pick brought with “+” goes in the platform's envelope for picks, as every caller's
 * picks do, with the same room and where the model cites its lines; anything else in the Assistant's own block.
 */
function sentMaterialParts(materials: readonly ReadMaterial[], budgets: AssistantBudgets): AgentTextMaterial[] {
  let remaining = budgets.materialCharsPerSend;
  return materials.filter(material => material.method?.kind !== "role").map(material => {
    const material_id = roundMaterialId("material", material.material_id), room = Math.min(remaining, budgets.materialChars, budgets.untrustedChars);
    const { citation } = material;
    const item = material.reading?.source === "picked"
      // A pick does not pin the Assistant's round: a round that changes a picked note reads it again as it is then.
      ? pickedTextMaterial({ ...material.reading.read, text: material.text ?? "" }, { material_id, material_chars: room, pins_round: false,
        ...(citation ? { cite: citation.anchor } : {}) })
      : planTextMaterial({ material_id, ...formatSentMaterialBlock(material) }, room);
    if (!item.read_by_range) remaining -= agentTextMaterialContent(item, budgets.untrustedChars).length;
    return item;
  });
}

/** Check plugin roles before recording the send, including follow-ups that go straight to an existing run. */
export function assertRoleMaterials(materials: readonly AssistantMaterial[], maxChars: number): void {
  for (const material of materials) {
    if (material.method?.kind === "role") rolePart(material, maxChars);
  }
}

/** A role is a scoped material. Keep its original intact even when it needs the range reader. */
function rolePart(material: AssistantMaterial, maxChars: number): AgentTextMaterial {
  const part = { material_id: roundMaterialId("role", material.material_id), title: material.title, text: material.text ?? "" };
  if (!part.text) throw assistantErrors.invalid("Selected role has no instructions", { key: "workbench.brought-text.empty-role" });
  return planTextMaterial(part, maxChars);
}

/**
 * Reads the current work item's title and held/related references under the caller's own authority (MLN-16).
 * Degrades cleanly to `null` when the mainline or item is unreadable so conversation is never blocked or leaked.
 */
async function readWorkItemContextMaterial(
  work: StoredWork,
  scopeActions: NonNullable<AssistantServicePorts["scopeActions"]>,
): Promise<AgentTextMaterial[]> {
  if (!work.work_item_id) return [];
  try {
    const actions = await scopeActions(work);
    const read = await actions.invoke(
      { capability_id: mainlineItemActions.read.capability_id, provider_id: MAINLINE_PROVIDER_ID },
      {},
    ) as MainlineReadResult;
    const item = read.mainline.items.find(candidate => candidate.item_id === work.work_item_id);
    if (!item) return [];
    const contents = await actions.invoke(
      { capability_id: mainlineItemActions.contents.capability_id, provider_id: MAINLINE_PROVIDER_ID },
      { item_id: item.item_id, page_size: 20 },
    ).catch(() => null) as MainlineContentsResult | null;
    const subject = ({ kind, id }: { kind: string; id: string }) => ({ kind, id });
    const data = { item_id: item.item_id, name: item.name, origin: item.source && subject(item.source),
      held: contents?.held.map(subject), related: contents?.related.flatMap(group => group.subjects.map(subject)) };
    return chunked({ title: "Current work item" }, `work-item:${item.item_id}`, JSON.stringify(data));
  } catch {
    return [];
  }
}

/**
 * What the person chose with “/”: each body goes with this round, said as their choice. The Skills they chose are this round's named
 * list, read together in one catalog read; role material is read from the Plugin that offers it.
 */
async function chooseAssistantMethods(reads: Pick<AssistantWorkReads, "readRole" | "readSkills">, work: StoredWork, materials: AssistantMaterial[]): Promise<{ chosen: AssistantMaterial[]; handoff: MethodHandoff; roles: PromptMaterial[]; categories: Set<string>; bindings?: string }> {
  const roles: PromptMaterial[] = [], categories = new Set<string>();
  const checks: Array<() => void> = [];
  // A work an executor carries hands its Skills over by reference (§2.3): the executor's round reads them, as itself, not this one.
  const handedOver = work.executor.kind === "plugin";
  const refs = handedOver ? [] : [...new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" ? [[methodKey(item.method), item.method.ref] as const] : [])).values()];
  const names = new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" ? [[skillSelectionKey(item.method.ref), item.method.name ?? item.title] as const] : []));
  const read = refs.length ? await reads.readSkills(work, refs, names, categories) : undefined;
  if (read) checks.push(read.handoff.assertCurrent);
  const out: AssistantMaterial[] = [];
  for (const material of materials) {
    const chosen = material.kind === "method" ? material.method : undefined;
    if (!chosen || (chosen.kind === "skill" && handedOver)) { out.push(material); continue; }
    if (chosen.kind === "skill") {
      const skill = read!.skills.find(item => methodKey({ kind: "skill", ref: item.ref }) === methodKey(chosen))!;
      out.push({ ...material, title: skill.name, method: { kind: "skill", ref: skill.ref, name: skill.name },
        text: skill.body });
      continue;
    }
    const role = await reads.readRole(work, chosen);
    checks.push(role.assertCurrent);
    const { kind, plugin_id, role_id, effective, user_revision, body, use } = role;
    const { text, span } = promptBody({ source: "plugin", kind, plugin_id, role_id, effective, user_revision }, body, use);
    roles.push({ material_id: roundMaterialId("role", material.material_id), ...span });
    out.push({ ...material, title: "Selected plugin role", method: { kind, plugin_id, role_id, name: role.name, plugin_title: role.plugin_title,
      effective, user_revision }, text });
  }
  const bindings = read?.skills.flatMap(({ ref, connections }) => connections ? [{ ref, connections }] : []) ?? [];
  // Skill catalog acceptance and use of a role prompt have different lifetimes. Only the runtime knows which pages it sends.
  const handoff = { assertCurrent() { for (const check of checks) check(); }, accepted(runId: string) { read?.handoff.accepted(runId); } };
  return { chosen: out, roles, handoff, categories,
    ...(bindings.length ? { bindings: JSON.stringify({ source: "skill-bindings", bindings }) } : {}) };
}

function buildMethodsDirectory(methods: readonly AssistantMethod[], materials: readonly AssistantMaterial[], autoSkills: boolean, hasBindings: boolean) {
  const chosen = new Map(materials.flatMap(item => item.kind === "method" && item.method
    ? [[methodKey(item.method), roundMaterialId("material", item.material_id)] as const] : []));
  const methodsHeader = {
    source: "methods",
    // What to pass stands beside the handles: with the shape told elsewhere, models put a reference together themselves and were refused.
    skill: { provider_id: SKILLS_PROVIDER_ID, read: skillCatalogActions.readBodies.capability_id, read_input: { refs: ["<handle>"] },
      resource: skillCatalogActions.readResource.capability_id, resource_input: { ref: "<handle>", path: "<path>" } },
    role: { provider_id: ASSISTANT_METHOD_ACTIONS.read.provider_id, read: ASSISTANT_METHOD_ACTIONS.read.capability_id, read_input: { plugin_id: "<plugin_id>", role_id: "<role_id>" } },
  };
  const methodRows: object[] = [], names: { skills: Record<string, string>; roles: string[] } = { skills: {}, roles: [] };
  const skillHandles = new Map<string, SkillSelection>();
  let needsBindings = hasBindings, counted = 0;
  for (const method of methods) {
    // Counted before any is left out: a list from an earlier round is still in the conversation, and leaving one out must not move the others' numbers.
    const handle = method.kind === "skill" ? `s${++counted}` : "";
    const named = chosen.get(methodKey(method));
    if (named ? method.kind !== "skill" || !method.skill.resources.length
      : method.kind === "skill" && (!autoSkills || method.skill.state !== "auto")) continue;
    if (method.kind === "skill") {
      const { ref: _ref, ...choice } = skillChoiceRow(method.skill);
      skillHandles.set(handle, structuredClone(method.skill.ref));
      needsBindings ||= Boolean(choice.resources || method.skill.connector_categories.length);
      names.skills[handle] = choice.name;
      methodRows.push({ kind: "skill", handle, ...choice,
        ...(named ? { selected: true, material_id: named } : {}) });
    } else {
      names.roles.push(method.name);
      methodRows.push({ kind: method.kind, plugin_id: method.plugin_id, role_id: method.role_id, name: method.name, purpose: method.summary });
    }
  }
  // Every name stands at the start: a model often reads only the first few thousand characters, and a method past them was never used.
  // The header holds the only provider id. A row's package id stood beside it under the same name, and models called the read with that.
  const methodsEntry = methodRows.length ? roundDirectory("methods", `${JSON.stringify({ ...methodsHeader, names })}\n${JSON.stringify(methodRows)}`) : undefined;
  return { skillHandles, needsBindings, methodsEntry };
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** The day of the week in the round's zone, and the day the person's language starts its week on (unknown without one). */
function dayOfWeek(now: Date, zone: string, locale: WebLocale | undefined): { weekday: string; week_starts_on?: string } {
  const today = new Date(`${localDate(now, zone)}T00:00:00Z`).getUTCDay() || 7;
  return { weekday: WEEKDAYS[today - 1]!, ...(locale ? { week_starts_on: WEEKDAYS[firstDayOfWeek(webLanguage(locale)?.intl ?? locale) - 1]! } : {}) };
}

type AssistantRoundMaterialsLinks = Pick<AssistantWorkReads, "workObjects" | "related" | "methods" | "readRole" | "readSkills"> & Pick<AssistantMemoryBridge, "memoryTools"> & { jobs: Pick<AssistantJobs, "material">; delegations: Pick<AssistantDelegations, "material"> };

/**
 * What a round is given and what the person brings: the round's situation as marked data, objects read again from
 * their owners, “@” references and “/” methods, attachments and pictures. Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantRoundMaterials {
  constructor(private readonly store: Pick<AssistantStore, "preferences" | "cards" | "confirmAlways" | "delegatedBy" | "get" | "relations" | "rounds" | "undos" | "unsettled">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly starting: Map<string, string>, private readonly link: AssistantRoundMaterialsLinks) {}

  chosenMethods(work: StoredWork, materials: AssistantMaterial[]) {
    return chooseAssistantMethods(this.link, work, materials);
  }

  /** The round's situation and the person's materials, as marked data. Changing facts travel here, not in the role. */
  async roundMaterials(work: StoredWork, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, offered: readonly ActionView[], unavailable: readonly ActionView[], previousWaitWithdrawn: boolean,
    /** False for 「这次不用技能」: the automatic Skills are not listed, as the catalog would refuse them. */
    autoSkills = true, bindings?: string, folder?: AssistantFolder | { unavailable: string }): Promise<RoundMaterials> {
    const budgets = this.store.preferences.budgets(this.actorId);
    const zone = this.ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const now = this.now();
    // Minute-level local time avoids per-second/ms cache churn across rounds within the same minute.
    const timestamp = zonedTimestamp(now.getTime(), zone);
    const project = work.scope.project_id;
    const where = project === PERSONAL_SPACE_PROJECT_ID ? { kind: "personal" }
      : { kind: "project", project: (await this.ports.projectTitle?.(project).catch(() => null)) ?? project };
    // The first title is the request itself until a title is written. The SDK
    // already delivers the request in full, including its on-demand reference.
    const request = this.starting.get(work.work_id);
    const title = request === work.title ? undefined : work.title;
    // Pictures are only visible in the round they were attached to.
    const history = this.store.rounds(work.work_id);
    const pictured = [...new Set(history.flatMap(round => round.materials.filter(item => item.kind === "image").map(item => item.title)))];
    // The day and where the week starts are said, not worked out: a model that counts them wrong reports on the wrong week.
    const situation = { timestamp, zone, ...dayOfWeek(now, zone, this.ports.lastLocale?.()), work: title, scope: where, page: work.delegated_by ? undefined : work.origin?.title ?? work.origin?.surface,
      ...(folder && { folder: "unavailable" in folder ? folder : { name: folder.name, access: folder.access, chosen_by: folder.default ? "nobody: the default folder" : "the person",
        ...(folder.before && { before: folder.before }) } }),
      previous_images: pictured, knowledge: knowledgeFact(this.ports, project, offered) };
    const situationMaterial = planTextMaterial({ material_id: "situation", title: "Current round", text: JSON.stringify(situation) }, budgets.untrustedChars);
    const semiStatic: AgentTextMaterial[] = [], dynamic: AgentTextMaterial[] = [];
    // Text is listed by title and read when needed; an old attachment never goes whole into a later round.
    const earlier = earlierAttachments(this.store, this.ports.attachments, this.actorId, work.work_id, zone);
    if (earlier) dynamic.push(planTextMaterial(earlier.material, budgets.untrustedChars));
    if (work.handoff?.checks.length) {
      dynamic.push(planTextMaterial({ material_id: "handoff-checks", title: "Original writes from the previous conversation",
        text: JSON.stringify(await handoffChecks(work, await this.ports.host())) }, budgets.untrustedChars));
    }
    if (work.handoff && !this.store.rounds(work.work_id).length) {
      dynamic.push(planTextMaterial({ material_id: "handoff", title: "Selected conversation facts",
        text: JSON.stringify(work.handoff.facts) }, budgets.untrustedChars));
    }
    const setup = this.ports.setupMaterial?.(work, offered, previousWaitWithdrawn);
    if (setup) dynamic.push(setup);
    if (work.work_item_id && this.ports.scopeActions) {
      const workItemBlock = await readWorkItemContextMaterial(work, this.ports.scopeActions);
      dynamic.push(...workItemBlock);
    }
    // What this round tells that is told only once: marked after the round has started, not before (a start that fails tells nothing).
    const told = { undos: [] as string[], unsettled: [] as string[] };
    // What the person did with earlier suggestions since the last round: the next round goes on from there.
    const since = history.at(-1)?.started_at ?? "";
    const handled = this.store.cards(work.work_id).filter(card => card.updated_at > since && ["done", "failed", "unknown", "dismissed", "stale"].includes(card.status));
    if (handled.length) dynamic.push(...chunked({ title: "Suggestion outcomes" }, "cards",
      JSON.stringify(handled.map(({ title, status, outcome }) => ({ title, status, outcome })))));
    // Changes the person took back since (the base says what follows from that).
    const undone = this.store.undos(this.actorId, work.work_id).filter(item => item.state === "undone" && !item.told);
    if (undone.length) {
      dynamic.push(...chunked({ title: "Changes undone by the person" }, "undone",
        JSON.stringify(undone.map(({ action, undone_at }) => ({ action, undone_at })))));
      told.undos = undone.map(item => item.undo_id);
    }
    // Sub-tasks the person took back since the last round (the work layer says this work finishes those parts itself).
    const takenBack = this.store.delegatedBy(this.actorId, work).filter(child => (child.delegated_by?.taken_back_at ?? "") > since);
    if (takenBack.length) {
      const taken = takenBack.map(child => ({
        title: child.title, acceptance: child.delegated_by!.acceptance, stopped: true,
        retained_results: this.store.relations.forWork(identity(child)).filter(row => row.relation === "result")
          .map(({ object: { kind, id } }) => ({ kind, id })),
      }));
      dynamic.push(...chunked({ title: "Tasks taken back by the person" }, "taken-back", JSON.stringify(taken)));
    }
    // Background work it started and any ending not delivered in a started round.
    const deliveredJobs: string[] = [], delegations: ToldDelegations = { delivered: [], unread: [] }, resultChecks: Array<() => void> = [];
    // What its sub-tasks handed back that it has not had yet (marked with the rest once the round has started). The two are read at once (B-08).
    const [jobs, handed] = await Promise.all([this.link.jobs.material(work, deliveredJobs).catch(() => undefined), this.link.delegations.material(work, resultChecks, delegations)]);
    if (jobs) dynamic.push(...chunked({ title: "Background jobs" }, "jobs", jobs));
    dynamic.push(...handed);
    // Professional roles this work may hand a part to (choosable here now): semi-static per scope, so it sits before `situation`.
    const rolesText = !work.delegated_by && !work.arrangement && this.ports.characters && work.executor.kind !== "plugin"
      ? (() => this.ports.characters!(workReference(work)).catch(() => null))() : Promise.resolve(null);
    // What the person selected on a page when it prepared a card here: kept for the rounds that follow.
    const selected = this.store.cards(work.work_id).filter(card => card.from && card.materials?.length);
    if (selected.length) dynamic.push(planTextMaterial({ material_id: "page-selection", title: "Selections for action cards",
      text: JSON.stringify(selected.map(card => ({ source: card.from!.title ?? card.from!.surface, card: card.title,
        materials: card.materials!.map(({ title, text }) => ({ title, text })) }))) }, budgets.untrustedChars));
    if (!work.delegated_by && !work.arrangement && this.ports.memory?.() && !this.link.memoryTools(work)?.remember) {
      dynamic.push(planTextMaterial({ material_id: "memory-off", title: "Memory settings", text: JSON.stringify({ formation: false, suggestions: false }) }, budgets.untrustedChars));
    }
    // Changes a stopped round left running, and how each ended (the base says not to submit an unsettled one again blindly).
    const unsettled = this.store.unsettled(this.actorId, work.work_id, true);
    if (unsettled.length) {
      dynamic.push(...chunked({ title: "Changes in progress when the round stopped" }, "unsettled",
        JSON.stringify(unsettled.map(({ action, state, failure_code }) => ({ action, state, error_code: failure_code })))));
      told.unsettled = unsettled.filter(change => change.state !== "pending").map(change => change.change_id);
    }
    const objects = await this.link.workObjects(work);
    if (objects.length) dynamic.push(...chunked({ title: "Work objects" }, "objects", describeObjects(objects)));
    // Work a professional Agent did for this work comes back here: its session, as its owner reports it.
    for (const object of objects.filter(item => item.relation === "session" && item.state !== "missing")) {
      const progress = await this.objectBackground(work, { kind: object.subject.kind, id: object.subject.id });
      if (progress) dynamic.push(...chunked({ title: "Session progress" }, roundMaterialId("session", object.subject.id), progress));
    }
    const directory = await knowledgeDirectory(this.ports, workPartition(work), offered, [title, request].filter(Boolean).join("\n"));
    try {
      // Catalogs precede the current situation so the prompt cache prefix stays stable across rounds. The capability, method and
      // delegate catalogs go by pointer and the round reads one when it needs it; whether an entry can still be used is checked
      // when it is used. The knowledge directory carries the person's material titles and briefs, so it stays a round material:
      // read through a tool it would live on in the conversation history after its source is archived.
      // The space's own list comes in full: it is short, and it is what the model needs to choose where to look. A conversation that arranges
      // a space reads that space through its own tool: a new project runs in the personal space, whose plugins are not the ones being arranged.
      const space = work.arrangement ? undefined : spaceText(this.ports, workPartition(work), offered);
      if (space) semiStatic.push(...chunked({ title: "What this space has" }, "space", space));
      const capabilities = capabilityDirectory(offered, unavailable, this.store.confirmAlways(this.actorId));
      if (capabilities) semiStatic.push(roundDirectory("capabilities", capabilities));
      const readers = subjectReaderDirectory(offered);
      if (readers) semiStatic.push(roundDirectory("readers", readers));
      if (directory.text) semiStatic.push(...chunked({ title: "Knowledge directory" }, "knowledge", directory.text));
      const methods = work.executor.kind === "plugin" || work.arrangement ? [] : await this.link.methods(work.project_ref, "model").catch(() => [] as AssistantMethod[]);
      const { skillHandles, needsBindings, methodsEntry } = buildMethodsDirectory(methods, materials, autoSkills, Boolean(bindings));
      if (methodsEntry) semiStatic.push(methodsEntry);
      const rolesCatalog = await rolesText, choosable = rolesCatalog ? choosableRoles(rolesCatalog) : [];
      if (choosable.length) semiStatic.push(roundDirectory("roles", JSON.stringify(choosable.map(item => ({ id: roleKey(item.ref), title: item.title })))));
      // The object the person is on, as its owner has it: where it stands and what it belongs to. The page's claim is
      // only a pointer; this is read again from the owner, so a work started in the plugin continues with its background.
      if (context?.object) {
        const background = await this.objectBackground(work, context.object);
        if (background) dynamic.push(...chunked({ title: "Current object" }, "object", background));
      }
      if (context) {
        const page = formatPageContextLines(context);
        dynamic.push(planTextMaterial({ material_id: "page", ...page }, budgets.untrustedChars), ...await landingMaterials(this.ports, workPartition(work), context));
      }
      const roles = materials.filter(material => material.method?.kind === "role").map(item => rolePart(item, budgets.untrustedChars));
      // What holds for every round stands with the role (assistant-round.md). Only what this one round needs is said here.
      const instructions = needsBindings ? [SKILL_BINDINGS] : [];
      if (bindings) dynamic.push(planTextMaterial({ material_id: "skill-bindings", title: "Skill connections", text: bindings }, budgets.untrustedChars));
      return { instructions, deliveredJobs, delegations, ...(earlier ? { earlierText: earlier.read } : {}), ...(resultChecks.length ? { assertResults: () => resultChecks.forEach(check => check()) } : {}), materials: [...semiStatic, situationMaterial, ...dynamic, ...sentMaterialParts(materials, budgets), ...roles], told,
        ...(directory.control ? { knowledgeDispatch: directory.control } : {}), ...(skillHandles.size ? { skillHandles } : {}) };
    } catch (error) { directory.control?.dispose(); throw error; }
  }

  private async scopeDiscovery(work: StoredWork): Promise<{ actions: PersonActions; views: readonly ActionView[] } | null> {
    let actions: PersonActions | null = null;
    try { actions = await this.ports.scopeActions?.(work) ?? null; } catch { return null; }
    if (!actions) return null;
    return { actions, views: await actions.discover().catch(() => [] as ActionView[]) };
  }

  /** One object as its owner has it now: its context, "missing" when the owner says it is gone, null when unreadable. */
  async readSubject(work: StoredWork, subject: { kind: string; id: string }): Promise<ActionSubjectContext | "missing" | null> {
    const scope = await this.scopeDiscovery(work);
    if (!scope) return null;
    const found = await readWorkSubject(workPartition(work), scope.actions, scope.views, subject.kind, subject.id);
    return found === "missing" ? found : !found || found === "moved" ? null : found.context;
  }

  /** One object as its owner has it now, with the Goals and other works it belongs to; null when it cannot be read. */
  private async objectBackground(work: StoredWork, object: { kind: string; id: string; version?: string | number }): Promise<string | null> {
    const scope = await this.scopeDiscovery(work);
    if (!scope) return null;
    const { actions, views: offered } = scope;
    const read = async (kind: string, id: string): Promise<ActionSubjectContext | null> => {
      const outcome = await readWorkSubject(workPartition(work), actions!, offered, kind, id);
      return typeof outcome === "string" ? null : outcome?.context ?? null;
    };
    const context = await read(object.kind, object.id);
    if (isExternalSessionObject(object)) return context ? JSON.stringify({ source: "external-session", content: context.content, truncated: context.truncated }) : null;
    if (!context) {
      const moved = await whereNow(work, actions, object);
      return moved ? JSON.stringify({ title: moved.title, moved_to: moved.to }) : null;
    }
    const attached = (await Promise.all((context.attached_to ?? []).map(async item => (await read(item.kind, item.id))?.title ?? item.id)));
    const others = (await this.link.related(identity(work).project_id, { kind: object.kind, id: object.id })).filter(row => row.work_id !== work.work_id);
    const claimed = object.version === undefined ? null : String(object.version);
    return JSON.stringify({ title: context.title, kind: object.kind, id: object.id, revision: context.revision,
      page_revision: claimed && claimed !== context.revision ? claimed : undefined, attached,
      related: others.map(({ title, relation, state }) => ({ title, relation, state })),
      truncated: context.truncated, content: context.content });
  }

  /**
   * Objects the person picked with “@”. Each hit is checked again with its owner (search.open: still there, still
   * readable, its current version), then read through the owner's reader when it has one. Without a reader only the
   * title and the search snippet go, said as such. The person's explicit pick is what lets it in: a source the
   * Assistant's own search could not reach (the local person's clipboard) is carried only this way.
   */
  async readReferences(work: StoredWork, materials: AssistantMaterial[]): Promise<AssistantMaterial[]> {
    let actions: PersonActions | null = null;
    try { actions = await this.ports.scopeActions?.(work) ?? null; } catch { actions = null; }
    if (!actions) throw assistantErrors.unsupported("No reference reader available", { key: "workbench.assistant-reference.unavailable" });
    const views = await actions.discover().catch(() => [] as ActionView[]);
    const opener = views.find(view => view.capability_id === "search.open" && view.availability.available);
    const out: ReadMaterial[] = [];
    for (const material of materials) {
      if (!material.reference || !material.object || "material" in material.reference || "subject" in material.reference) { out.push(material.reference && "subject" in material.reference ? await readPickedPiece(actions, views, { ...material, reference: material.reference }) : material); continue; }
      const title = material.title;
      if (!opener) throw assistantErrors.unsupported("Cannot verify reference", { key: "workbench.assistant-reference.cannot-check", args: { title } });
      const opened = await actions.invoke({ capability_id: opener.capability_id, provider_id: opener.provider.provider_id }, { hit_id: material.reference.hit_id })
        .catch(() => ({ state: "unavailable" as const })) as
        { state: "ok"; subject: { kind: string; id: string }; title: string; revision: string } | { state: "missing" | "unavailable" };
      if (opened.state !== "ok") {
        const moved = opened.state === "missing" ? await whereNow(work, actions, material.object) : null;
        if (moved) {
          throw assistantErrors.invalid("Referenced object moved", moved.to.kind === "personal" ? { key: "workbench.assistant-reference.moved-personal", args: { title } }
              : { key: "workbench.assistant-reference.moved-project", args: { title, project: moved.to.title } });
        }
        const missing = opened.state === "missing";
        throw assistantErrors.invalid("Referenced object missing or unreadable", { key: missing ? "workbench.assistant-reference.missing" : "workbench.assistant-reference.unreadable", args: { title } });
      }
      const subject = opened.subject;
      const owner = material.source?.plugin_id ? { plugin_id: material.source.plugin_id } : undefined;
      const readOutcome = await readWorkSubject(workPartition(work), actions, views, subject.kind, subject.id, owner);
      if (readOutcome === "moved") {
        throw assistantErrors.invalid("Cannot verify reference", { key: "workbench.assistant-reference.cannot-check", args: { title } });
      }
      const source = readOutcome === "missing" ? null : readOutcome, context = source?.context;
      out.push({ ...material, title: opened.title || material.title,
        object: { kind: subject.kind, id: subject.id, version: context?.revision ?? opened.revision, title: opened.title || material.title },
        reading: source ? { source: "subject-owner", reader: source.reader, excerpt: source.context.truncated }
          : { source: "search-snippet", excerpt: true },
        text: context?.content ?? material.text ?? "" });
    }
    return out;
  }
}

/** Capabilities named as not usable now are capped; the rest are counted, so the directory stays short. */
const UNAVAILABLE_SHOWN = 12;

/**
 * Every action this scope offers to agents, split by whether it can run now. What cannot run stays in the round's
 * directory with its owner's reason (handbook 13.4), so the round can tell the person what is missing and where to fix it;
 * it is never given to the round as a tool, and the action service still refuses it.
 */
export function agentActions(views: readonly ActionView[]): { offered: ActionView[]; unavailable: ActionView[] } {
  const agent = views.filter(view => view.action.audiences.includes("agent") && view.provider.provider_id);
  return { offered: agent.filter(view => view.availability.available), unavailable: agent.filter(view => !view.availability.available) };
}

/**
 * What this round can choose from. A plugin's provider id says nothing about it, so its entries carry the name its author gave it; a
 * system provider's id already is its name. Each read says what it reads, in the owner's own description, because an id such as
 * `changes.recent` cannot tell the model whether it holds what the person asked about. Changes list ids only. Schemas stay deferred.
 */
export function capabilityDirectory(offered: readonly ActionView[], unavailable: readonly ActionView[], confirm: ReadonlySet<string>): string {
  // A full directory can contain hundreds of actions. Keep every id, but send a given provider,
  // effect and permission outcome just once. A large repeated index can force compaction on the first lookup.
  const groups = new Map<string, { provider_id: string; name?: string; summary?: string; effect: ActionView["action"]["effect"]; irreversible: boolean;
    direct_with_undo?: boolean; capability_ids?: string[]; reads?: Record<string, string> }>();
  for (const view of offered) {
    const { provider_id, kind, title, summary } = view.provider, effect = view.action.effect, reads = effect === "read";
    const direct = !reads && directEligible(view, offered, confirm);
    const key = JSON.stringify([provider_id, effect, direct]);
    let group = groups.get(key);
    if (!group) {
      group = { provider_id, ...(kind === "system" ? {} : { name: title, ...(summary ? { summary } : {}) }), effect, irreversible: isIrreversible(effect),
        ...(reads ? { reads: {} } : { direct_with_undo: direct, capability_ids: [] }) };
      groups.set(key, group);
    }
    if (group.reads) group.reads[view.capability_id] = view.action.description;
    else group.capability_ids!.push(view.capability_id);
  }
  const blocked = unavailable.slice(0, UNAVAILABLE_SHOWN).map(view => ({
    provider_id: view.provider.provider_id, capability_id: view.capability_id,
    reason: view.availability.available ? undefined : actionReasonForModel(view.provider, view.availability),
  }));
  return JSON.stringify({ available: [...groups.values()], unavailable: blocked, omitted: unavailable.length - blocked.length });
}

/** A reference in prose is for the model to recognise. Give it a direct lookup by the declared kind
 * without paging through every action schema. Two owners of the same kind must remain distinguishable. */
export function subjectReaderDirectory(offered: readonly ActionView[]) {
  const readers = offered.filter(view => view.action.effect === "read" && isSubjectReader(view.action))
    .map(view => ({ kinds: view.action.subject_kinds, provider_id: view.provider.provider_id, capability_id: view.capability_id }));
  if (readers.length) return JSON.stringify(readers);
}

/** What the Host reads for a round's situation besides the directory itself. */
export interface AssistantRoundFactPorts {
  /** How many pieces of project knowledge a round whose directory is `views` would see listed in a project, by source. */
  knowledgeTally?(projectId: string, views: readonly ActionView[]): { total: number; sources: Array<{ plugin_title: string; count: number }> } | null;
  /** The project's catalog for that round (specs/project-knowledge §6.4): whole when small, otherwise the pieces related to `words`. */
  knowledgeCatalog?(projectId: string, views: readonly ActionView[], words: string): Promise<PreparedKnowledgeCatalog | null>;
  /** The plugins on in the space and the ones the person could add, each with its author's one-line summary. */
  spacePlugins?(projectId: string): SpacePlugins;
  /** The services the person has a working account of, by service id. */
  connectedServices?(): ReadonlySet<string>;
}

/**
 * 「What this space has」, as data: what each plugin is for, and the provider id that lists its exact actions, for the plugins, for whatever
 * else is here without a page of its own (a service the person connected, a plugin that only offers actions), and for the platform's own services.
 * A service with no connected account is left out: its actions are in the directory, and naming it here would say it is connected.
 * With the id one lookup is enough; without it the model pages the whole capability directory to find one action, and what a list that
 * reads as complete leaves out is taken for missing. None when nothing is on or could be added. One that cannot be read now costs this list, not the round: the capability directory still
 * names what works.
 */
export function spaceText(ports: AssistantRoundFactPorts, projectId: PartitionId, offered: readonly ActionView[]): string | undefined {
  try {
    const space = ports.spacePlugins?.(projectId);
    if (!space) return;
    const providers = new Map(offered.map(({ provider }) => [provider.plugin_id, provider.provider_id])), listed = new Set(space.in_use.map(row => row.plugin_id));
    // A service the person connected in settings is registered by the platform, under the name they gave it.
    const own = ({ kind, provider_id }: ActionView["provider"]) => kind === "system" && !provider_id.startsWith(CONNECTOR_MCP_PROVIDER_PREFIX);
    let connected: ReadonlySet<string> | undefined;
    const usable = ({ action: { account } }: ActionView) => !account || (connected ??= ports.connectedServices?.() ?? new Set()).has(account.service_id);
    const others = new Map(offered.flatMap(view => own(view.provider) || view.provider.plugin_id && listed.has(view.provider.plugin_id) || !usable(view) ? []
      : [[view.provider.provider_id, view.provider.title] as const]));
    if (!(space.in_use.length || others.size || space.can_be_added.length)) return;
    return JSON.stringify({ in_use: space.in_use.map(({ plugin_id, name, summary }) => ({ name, summary, provider_id: providers.get(plugin_id) })),
      ...(others.size ? { also_here: [...others].sort(([a], [b]) => compareCodeUnits(a, b)).map(([provider_id, name]) => ({ name, provider_id })) } : {}),
      can_be_added: space.can_be_added.map(({ name, summary }) => ({ name, summary })),
      platform: [...new Set(offered.flatMap(({ provider }) => own(provider) ? [provider.provider_id] : []))].sort(compareCodeUnits) });
  } catch (error) { hostLog.warn("assistant", "space_plugins_unreadable", error, { project_id: projectId }); return; }
}

/**
 * The line 「本轮情况」 gives about the project's knowledge when the round may list it (specs/project-knowledge PMAT-33): a fact,
 * so a question that sounds general is not answered from general knowledge only because nothing said the project holds documents.
 * Empty for a round without 「列出项目资料」 (the personal space has its own knowledge, read like a project's), a count the Host cannot read now, and none counted: a project whose
 * sources are still being listed would otherwise be said to hold nothing.
 */
export function knowledgeFact(ports: AssistantRoundFactPorts, projectId: PartitionId, offered: readonly ActionView[]) {
  if (!ports.knowledgeTally || !offered.some(view => view.capability_id === knowledgeActions.list.capability_id && view.provider.provider_id === KNOWLEDGE_PROVIDER_ID)) return;
  try {
    const tally = ports.knowledgeTally(projectId, offered);
    return tally?.total ? tally : undefined;
  } catch { return; }
}

/**
 * 「项目资料目录」(specs/project-knowledge §6.4, PMAT-35): titles and briefs for the model to choose from, then pull the text with
 * tools, and each knowledge action's exact identity and input so it is called without looking it up. Empty when the round may
 * not list the partition's knowledge, or its catalog is unavailable or empty.
 */
export async function knowledgeDirectory(ports: AssistantRoundFactPorts, projectId: PartitionId, offered: readonly ActionView[], words: string): Promise<{ text: string; control?: KnowledgeDispatchControl }> {
  const tools = offered.filter(view => view.provider.provider_id === KNOWLEDGE_PROVIDER_ID && view.action.audiences.includes("agent"));
  if (!ports.knowledgeCatalog || !tools.some(view => view.capability_id === knowledgeActions.list.capability_id)) return { text: "" };
  let catalog: Awaited<ReturnType<NonNullable<AssistantRoundFactPorts["knowledgeCatalog"]>>>;
  try { catalog = await ports.knowledgeCatalog(projectId, offered, words); } catch { return { text: "" }; }
  if (!catalog?.catalog.pieces.length) { catalog?.control?.dispose(); return { text: "" }; }
  const actions = tools.map(view => {
    const schema = view.action.input_schema as { properties?: Record<string, unknown>; required?: string[] };
    return { capability_id: view.capability_id, properties: Object.keys(schema.properties ?? {}), required: schema.required ?? [] };
  });
  const header = JSON.stringify({ provider_id: KNOWLEDGE_PROVIDER_ID, actions });
  return { ...(catalog.control ? { control: catalog.control } : {}), text: [header, knowledgeCatalogText(catalog.catalog)].join("\n") };
}

/**
 * 「请 AI 重新问」 on one of the Assistant's closed question cards (specs/ai-interaction-experience D5): the person's Send
 * names the question (`reask: { run_id, pending_id }`), and the round carries one material that states only facts: the
 * question, why it ended, and the draft the person wrote but did not send.
 * The page names only which question; the Host reads it from the work's own run, and the draft from the work, so a page
 * cannot hand the model words of its own as "the draft". Only a question that can no longer be answered is asked again:
 * an open one is answered, not re-asked. An executor plugin's work has questions of the plugin's own, asked again on its page.
 */
export async function reaskMaterial(work: StoredWork, reask: unknown, rounds: readonly { run_id: string | null }[],
  runtime: { read(ref: { session_id: string; run_id: string }): Promise<{ awaiting_input: readonly AgentPendingQuestion[] }> }): Promise<AssistantMaterial> {
  const { run_id: runId, pending_id: pendingId } = (reask && typeof reask === "object" ? reask : {}) as { run_id?: unknown; pending_id?: unknown };
  if (typeof runId !== "string" || typeof pendingId !== "string" || work.executor.kind === "plugin") throw assistantErrors.invalid("Reask requires the original question", { key: "common.error.invalid" });
  if (!work.session_id || !rounds.some(round => round.run_id === runId)) throw assistantErrors.scope("Question belongs to another work", { key: "workbench.assistant.error.question-scope" });
  const question = (await runtime.read({ session_id: work.session_id, run_id: runId })).awaiting_input.find(item => item.pending_id === pendingId);
  if (!question) throw assistantErrors.stale("Question no longer exists", { key: "workbench.assistant.error.question-gone" });
  if (question.answerable !== false) throw assistantErrors.state("Question is still open", { key: "workbench.assistant.error.question-open" });
  if (question.unavailable_code !== "closed") throw assistantErrors.state("The original question is not confirmed closed", { key: AGENT_QUESTION_UNAVAILABLE_KEYS[question.unavailable_code ?? "unreadable"] });
  const { title, text } = questionDraftMaterial(question, work.question_drafts?.[pendingId]);
  return { material_id: `reask-${pendingId}`.slice(0, 80), kind: "text", title, explicit: true, text, draft: true };
}

/** Current owner facts for unfinished connector setups owned by this work. */
export function assistantSetupMaterial(home: string, work: StoredWork, offered: readonly ActionView[], previousWaitWithdrawn: boolean): AgentTextMaterial | undefined {
  const action = connectorManagementActions.authorization;
  if (!work.session_id || !offered.some(view => view.capability_id === action.capability_id
    && view.provider.provider_id === "system.connectors" && view.availability.available)) return undefined;
  const requests = pendingConnectorAuthorizationsForSession(home, work.session_id, work.actor_id).flatMap(({ id }) => {
    const initiator = connectorAuthorizationInitiator(home, id);
    if (initiator?.project_id !== work.scope.project_id) return [];
    const status = connectorAuthorizationStatus(home, id);
    if (!status || !["prepared", "pending"].includes(status.status)) return [];
    return [{ authorization_id: id, display_name: status.setup?.display_name, status: status.status }];
  });
  if (!requests.length) return undefined;
  return { material_id: "connector-setups",
    title: "Unfinished connector setups in this session (current state)", text: JSON.stringify({ previous_wait_withdrawn: previousWaitWithdrawn, requests }) };
}
