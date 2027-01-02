import { catalogueRoles, outsideRole, toolOfRole, HOST_MATERIALS, isSkillSource, pickedTextMaterial, promptBody, saysArchived, saysNothing, roundCapabilities, roundMethods, rolesFor, namesRole, roundRoles, spaceText, unreadDirectory, type PromptMaterial, SKILL_BINDINGS, skillSource, skillStands, type SpacePlugins } from "@molis-ai/molis-work-service-agent-host";
import type { ChangeWaits } from "./assistant-change-waits.js";
import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { YOU_AND_THE_PERSON } from "./assistant-agent.js";
import { type AssistantServicePorts, conversationOf, givenWith, keptFromAi, readWorkSubject, type RoundMaterials, whereNow, workPartition } from "./assistant-service-shared.js";
import { earlierAttachments } from "./assistant-earlier-attachments.js";
import { firstDayOfWeek, localDate, zonedTimestamp, questionDraftMaterial, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { methodKey, roundMaterialId, type MethodHandoff, landingMaterials, formatPageContextLines, formatSentMaterialBlock, afterItsPage, afterItsRound, type Stood, isExternalSessionObject, type ReadMaterial, chunked, quoting } from "./assistant-external-sessions.js";
import { agentPickReadsMaterials, agentTextMaterialContent, planTextMaterial, unreadMaterial, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { findSubjectReaders, PERSONAL_SPACE_PROJECT_ID, readsWithout, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import type { HandedBackNow } from "@molis-ai/molis-work-service-agent-host";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/characters";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { OwnWait } from "./assistant-continuations.js";
import type { AssistantFolder, AssistantMethod, AssistantContextSnapshot, AssistantMaterial, AssistantNamed } from "@molis-ai/molis-work-contracts/services/assistant";
import { ASSISTANT_METHOD_ACTIONS } from "./assistant-line-actions.js";
import { workItemOf } from "./assistant-work-line.js";
import { MAINLINE_PROVIDER_ID, mainlineItemActions, type MainlineContentsResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { identity } from "./assistant-relations.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import { assistantErrors } from "./assistant-errors.js";
import { handoffChecks } from "./assistant-handoff.js";
import type { PersonActions } from "./assistant-executor.js";
import { readPickedPiece, sourceStands, unreadPick } from "./assistant-attachments.js";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { describeObjects } from "./assistant-present.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import { hostLog, platformLanguage } from "@molis-ai/molis-work-host-base";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions, knowledgeCatalogText, type KnowledgeDispatchControl, type KnowledgeTally, type PreparedKnowledgeCatalog } from "@molis-ai/molis-work-contracts/services/knowledge";
import { directEligible, UNDONE_TITLE, undoneSince, undoneText } from "./change-undos.js";
import { AGENT_QUESTION_UNAVAILABLE_KEYS, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import {
  connectorAuthorizationInitiator, connectorAuthorizationStatus, connectorManagementActions, pendingConnectorAuthorizationsForSession,
} from "@molis-ai/molis-work-service-connectors";

/**
 * The person's materials in send order, within the person's own budget (one per material, one for the send). Long text travels by
 * reference, and plugin roles travel separately. A pick brought with “+” goes in the platform's envelope for picks, as every caller's
 * picks do, with the same room and where the model cites its lines; anything else in the Assistant's own block.
 */
function sentMaterialParts(materials: readonly ReadMaterial[], budgets: AssistantBudgets, stood: Stood): AgentTextMaterial[] {
  let remaining = budgets.materialCharsPerSend;
  return materials.filter(material => material.method?.kind !== "role").map(material => {
    const material_id = roundMaterialId("material", material.material_id), room = Math.min(remaining, budgets.materialChars, budgets.untrustedChars);
    const { citation } = material;
    const item = material.reading?.source === "picked"
      // A pick does not pin the Assistant's round: a round that changes a picked note reads it again as it is then.
      ? pickedTextMaterial({ ...material.reading.read, text: material.text ?? "" }, { material_id, material_chars: room, pins_round: false,
        ...(citation ? { cite: citation.anchor } : {}) })
      : planTextMaterial({ material_id, ...formatSentMaterialBlock(material), ...afterItsRound(material, stood), ...(material.method?.kind === "skill" ? { quotes: [skillSource(material.method.ref)] } : {}) }, room);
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

/** A role is a scoped material, for the message it was picked with. Keep its original intact even when it needs the range reader. */
function rolePart(material: AssistantMaterial, maxChars: number): AgentTextMaterial {
  const part = { material_id: roundMaterialId("role", material.material_id), title: material.title, text: material.text ?? "" };
  if (!part.text) throw assistantErrors.invalid("Selected role has no instructions", { key: "workbench.brought-text.empty-role" });
  return planTextMaterial(part, maxChars);
}

/**
 * Reads the title and held/related references of the work item this conversation is done for, under the caller's own authority (MLN-16):
 * the one it was opened in, or the one it was put in since.
 * Degrades cleanly to `null` when the mainline or item is unreadable so conversation is never blocked or leaked.
 */
async function readWorkItemContextMaterial(
  work: StoredWork,
  scopeActions: NonNullable<AssistantServicePorts["scopeActions"]>,
): Promise<AgentTextMaterial[]> {
  try {
    const actions = await scopeActions(work), item = await workItemOf(work, actions);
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

/** What the work may follow: the Skills the round may take up itself or was given with their files still to read, and the role material of the space's plugins. */
function assistantMethods(methods: readonly AssistantMethod[], materials: readonly AssistantMaterial[], autoSkills: boolean) {
  const chosen = new Map(materials.flatMap(item => item.kind === "method" && item.method
    ? [[methodKey(item.method), roundMaterialId("material", item.material_id)] as const] : []));
  return roundMethods(methods.flatMap(method => method.kind === "skill" ? [method.skill] : []), skill => {
    const material_id = chosen.get(methodKey({ kind: "skill", ref: skill.ref }));
    return material_id ? skill.resources.length > 0 && { selected: true, material_id } : autoSkills && skill.state === "auto" && {};
  }, {
    reading: { role: { provider_id: ASSISTANT_METHOD_ACTIONS.read.provider_id, read: ASSISTANT_METHOD_ACTIONS.read.capability_id, read_input: { plugin_id: "<plugin_id>", role_id: "<role_id>" } } },
    rows: methods.flatMap(method => method.kind === "role" && !chosen.has(methodKey(method))
      ? [{ kind: method.kind, plugin_id: method.plugin_id, role_id: method.role_id, name: method.name, purpose: method.summary }] : []),
  });
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** The day of the week in the round's zone, and the day the person's language starts its week on (unknown without one). */
function dayOfWeek(now: Date, zone: string, locale: UiLanguageTag | undefined): { weekday: string; week_starts_on?: string } {
  const today = new Date(`${localDate(now, zone)}T00:00:00Z`).getUTCDay() || 7;
  return { weekday: WEEKDAYS[today - 1]!, ...(locale ? { week_starts_on: WEEKDAYS[firstDayOfWeek(platformLanguage(locale)?.intl ?? locale) - 1]! } : {}) };
}

type AssistantRoundMaterialsLinks = Pick<AssistantWorkReads, "workObjects" | "related" | "methods" | "readRole" | "readSkills"> & Pick<AssistantMemoryBridge, "memoryTools" | "memoryUnread" | "remembering"> & { changeWaits: Pick<ChangeWaits, "arrivedMaterial" | "arrived">; jobs: Pick<AssistantJobs, "material">; delegations: Pick<AssistantDelegations, "dispatches"> };

/**
 * What a round is given and what the person brings: the round's situation as marked data, objects read again from
 * their owners, “@” references and “/” methods, attachments and pictures. Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantRoundMaterials {
  constructor(private readonly store: Pick<AssistantStore, "preferences" | "cards" | "policies" | "delegatedBy" | "get" | "relations" | "round" | "rounds" | "undos" | "unsettled">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly starting: Map<string, string>, private readonly link: AssistantRoundMaterialsLinks) {}

  chosenMethods(work: StoredWork, materials: AssistantMaterial[]) {
    return chooseAssistantMethods(this.link, work, materials);
  }

  /** The round's situation and the person's materials, as marked data. Changing facts travel here, not in the role. */
  async roundMaterials(work: StoredWork, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, offered: readonly ActionView[], unavailable: readonly ActionView[],
    /** What this conversation waits for, and what of it was over and held for the person until they spoke. */
    waits: { readonly open: readonly OwnWait[]; readonly over: readonly OwnWait[]; /** It is for the person, or goes on from what came: it is told of that. */ readonly here: boolean },
    /** False for 「这次不用技能」: the automatic Skills are not listed, as the catalog would refuse them. */
    autoSkills = true, bindings?: string, folder?: AssistantFolder | { unavailable: string }, named?: readonly AssistantNamed[],
    /** The one plugin the round may hand work to (`chosenAt`): only its roles are listed. */
    chosen?: string): Promise<RoundMaterials> {
    const budgets = this.store.preferences.budgets(this.actorId);
    const zone = this.ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const now = this.now();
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
      previous_images: pictured };
    const semiStatic: AgentTextMaterial[] = [], dynamic: AgentTextMaterial[] = [];
    // A part of other work answers to that work, and a reply in comments is read by others: neither speaks as the person's own.
    // What comes of a conversation opened for other plugins goes to them too (decision 137): it is not told the person's name there.
    const acquaintance = work.delegated_by || work.reply_target ? null : this.ports.acquaintance?.();
    if (acquaintance) semiStatic.push(planTextMaterial({ material_id: "you-two", title: "You and the person",
      text: JSON.stringify(work.opened_with?.plugins?.length ? { ...acquaintance, call_the_person: undefined } : acquaintance) }, budgets.untrustedChars));
    // Listed by title, to be read again once the conversation was compacted: an old attachment is not given a second time.
    const earlier = earlierAttachments(this.store, this.ports.attachments, this.actorId, work.work_id, history, zone);
    if (earlier) dynamic.push(planTextMaterial(earlier.material, budgets.untrustedChars));
    if (work.handoff?.checks.length) {
      dynamic.push(planTextMaterial({ material_id: "handoff-checks", title: "Original writes from the previous conversation",
        text: JSON.stringify(await handoffChecks(work, await this.ports.host())) }, budgets.untrustedChars));
    }
    if (work.handoff && !history.length) {
      dynamic.push(planTextMaterial({ told_once: true, material_id: "handoff", title: "Selected conversation facts",
        text: JSON.stringify(work.handoff.facts) }, budgets.untrustedChars));
    }
    const setup = this.ports.setupMaterial?.(work, offered);
    if (setup) dynamic.push(setup);
    const waiting = waitsMaterial(waits);
    if (waiting) dynamic.push(planTextMaterial(waiting, budgets.untrustedChars));
    // A round that began for something else, with nobody there, leaves it to the one that goes on from it: that may be held back for the person.
    const here = waits.here && this.link.changeWaits.arrivedMaterial(work);
    if (here) dynamic.push(planTextMaterial(here, budgets.untrustedChars));
    if (this.ports.scopeActions) {
      const workItemBlock = await readWorkItemContextMaterial(work, this.ports.scopeActions);
      dynamic.push(...workItemBlock);
    }
    // What this round tells that is told only once: marked after the round has started, not before (a start that fails tells nothing).
    const told = { undos: [] as string[], unsettled: [] as string[] };
    // A click may land while this round opens. Only the materials in a started round count as delivered.
    const receipts: NonNullable<RoundMaterials["receipts"]> = {};
    const arrived = here ? this.link.changeWaits.arrived(work, new Set(history.flatMap(round => (round.arrived ?? []).map(({ change_id }) => change_id)))) : [];
    if (arrived.length) receipts.arrived = arrived;
    const cards = new Map(history.flatMap(round => (round.delivered_cards ?? []).map(card => [card.card_id, card.revision] as const)));
    const handled = this.store.cards(work.work_id).filter(card => cards.get(card.card_id) !== card.revision && ["done", "failed", "unknown", "dismissed", "stale"].includes(card.status));
    if (handled.length) {
      dynamic.push(...chunked({ title: "Suggestion outcomes", told_once: true }, "cards",
        JSON.stringify(handled.map(({ title, status, outcome, updated_at }) => ({ title, status, outcome, at: updated_at })))));
      receipts.delivered_cards = handled.map(({ card_id, revision }) => ({ card_id, revision }));
    }
    // Changes the person took back since (the base says what follows from that).
    const undone = undoneSince(this.store.undos(this.actorId, work.work_id), work.work_id);
    if (undone.length) {
      dynamic.push(...chunked({ title: UNDONE_TITLE, told_once: true }, "undone", undoneText(undone)));
      told.undos = undone.map(item => item.undo_id);
    }
    const returned = new Set(history.flatMap(round => round.delivered_takebacks ?? []));
    const takenBack = this.store.delegatedBy(this.actorId, work).filter(child => child.delegated_by?.taken_back_at && !returned.has(child.work_id));
    if (takenBack.length) {
      receipts.delivered_takebacks = takenBack.map(child => child.work_id);
      const taken = takenBack.map(child => ({
        title: child.title, acceptance: child.delegated_by!.acceptance, stopped: true,
        retained_results: this.store.relations.forWork(identity(child)).filter(row => row.relation === "result")
          .map(({ object: { kind, id } }) => ({ kind, id })),
      }));
      dynamic.push(...chunked({ title: "Tasks taken back by the person", told_once: true }, "taken-back", JSON.stringify(taken)));
    }
    // Background work it started and any ending not delivered in a started round.
    const seenJobs = new Set(history.flatMap(round => round.delivered_jobs ?? []));
    const handedBack: HandedBackNow = { delivered: [], unread: [], returned: [] }, resultChecks: Array<() => void> = [];
    // What its sub-tasks handed back that it has not had yet (marked with the rest once the round has started). The two are read at once (B-08).
    const [jobs, handed] = await Promise.all([this.link.jobs.material(work, seenJobs).catch(() => undefined), this.link.delegations.dispatches.returns.material(conversationOf(work), resultChecks, handedBack)]);
    if (!jobs) dynamic.push(unreadMaterial("jobs-running", "Background jobs under way"));
    if (jobs?.running) dynamic.push(...chunked({ title: "Background jobs under way" }, "jobs-running", jobs.running));
    if (jobs?.ended) {
      dynamic.push(...chunked({ title: "Background jobs that ended", told_once: true }, "jobs", jobs.ended.text));
      receipts.delivered_jobs = jobs.ended.nodes;
    }
    dynamic.push(...handed);
    // Roles this work may hand a part to: semi-static per scope, so it sits before `situation`.
    const roles = !work.delegated_by && work.executor.kind !== "plugin"
      ? rolesFor(this.link.delegations.dispatches.scene, conversationOf(work)).then(read => read ?? null, () => undefined) : Promise.resolve(null);
    // What the person selected on a page when it prepared a card here: kept for the rounds that follow.
    const selected = this.store.cards(work.work_id).filter(card => card.from && card.materials?.length);
    if (selected.length) dynamic.push(planTextMaterial({ material_id: "page-selection", title: "Selections for action cards",
      text: JSON.stringify(selected.map(card => ({ source: card.from!.title ?? card.from!.surface, card: card.title,
        materials: card.materials!.map(({ title, text }) => ({ title, text })) }))) }, budgets.untrustedChars));
    if (this.link.memoryUnread(work)) dynamic.push(unreadMaterial(HOST_MATERIALS.memory, "Memory cards"));
    else if (!work.delegated_by && this.ports.memory?.() && !this.link.memoryTools(work)?.remember) {
      const quiet = this.link.remembering(work);
      // Not a switch of theirs (`memoryForRound`): there is nothing to turn on.
      const why = work.opened_with?.plugins?.length ? { for_other_plugins: "What comes of this conversation goes to other plugins as well, so the person's memory is neither given nor kept in it. No setting changes that; if they ask you to remember something, say they can say it in another conversation." } : {};
      dynamic.push(planTextMaterial({ material_id: "memory-off", title: "Memory settings", text: JSON.stringify({ formation: false, suggestions: false, ...why, ...(quiet?.incognito ? quiet : {}) }) }, budgets.untrustedChars));
    }
    // Changes a stopped round left running, and how each ended (the base says not to submit an unsettled one again blindly).
    const unsettled = this.store.unsettled(this.actorId, work.work_id, true);
    const pending = unsettled.filter(change => change.state === "pending"), settled = unsettled.filter(change => change.state !== "pending");
    const changes = (some: typeof unsettled) => JSON.stringify(some.map(({ action, state, failure_code }) => ({ action, state, error_code: failure_code })));
    if (pending.length) dynamic.push(...chunked({ title: "Changes still in progress" }, "unsettled-pending", changes(pending)));
    if (settled.length) dynamic.push(...chunked({ title: "How changes in progress when the round stopped ended", told_once: true }, "unsettled", changes(settled)));
    told.unsettled = settled.map(change => change.change_id);
    const stood = await this.howTheyStand(work, [...(context?.object ? [context.object] : []), ...materials.flatMap(({ object }) => object ? [object] : [])], offered);
    // Read as the person, whose list has what they keep from AI too.
    const objects = (await this.link.workObjects(work)).filter(({ subject }) => !this.ports.keptFromAi?.(project, subject));
    if (objects.length) dynamic.push(...chunked({ title: "Work objects", during_round: "never", lists: true, ...quoting(objects.filter(({ state }) => state === "current" || state === "changed").map(({ subject }) => subject)) }, "objects", describeObjects(objects)));
    const directory = await knowledgeDirectory(this.ports, project, offered, [title, request].filter(Boolean).join("\n"), givenWith(work).reads_without);
    try {
      const situationMaterial = planTextMaterial({ material_id: "situation", title: "Current round", text: JSON.stringify({ ...situation, knowledge: directory.tally }) }, budgets.untrustedChars);
      // The capability, method and delegate catalogs go by pointer and the round reads one when it needs it; whether an entry can still
      // be used is checked when it is used. The knowledge directory carries the person's material titles and briefs, so it is a round
      // material that names each source: read through a tool it would live on in the conversation after its source is archived.
      // The space's own list comes in full: it is short, and it is what the model needs to choose where to look.
      semiStatic.push(...spaceOf(this.ports, workPartition(work), offered));
      const runsUnasked = (view: ActionView) => this.store.policies.runsUnasked(view, { kind: "assistant" }, workPartition(work));
      semiStatic.push(...roundCapabilities(offered, unavailable, view => directEligible(view, offered, runsUnasked)));
      if (directory.text) semiStatic.push(...chunked({ title: "Knowledge directory", during_round: "never", lists: true, ...quoting(directory.pieces) }, "knowledge", directory.text));
      if (directory.unread) semiStatic.push(unreadMaterial("knowledge", "Knowledge directory"));
      const methods = work.executor.kind === "plugin" ? [] : await this.link.methods(work.project_ref, "model").catch(() => undefined);
      const { directory: methodsDirectory, handles: skillHandles, bindings: needsBindings } = assistantMethods(methods ?? [], materials, autoSkills);
      if (methodsDirectory) semiStatic.push(methodsDirectory);
      const listed = await roles, delegates = roundRoles(listed ?? undefined, chosen);
      if (delegates) semiStatic.push(delegates);
      if (named?.length) {
        const rows = listed?.catalog && catalogueRoles(listed.catalog, listed.places), parts = await this.link.delegations.dispatches.parts(conversationOf(work));
        // Another tool is named as itself. One that is not on the list now can take nothing here, and nothing says more of it.
        const tools = listed?.places?.tools ?? [], inTools = work.session_id && named.some(({ id }) => toolOfRole(id)) ? await this.ports.outside?.parts(work.session_id) ?? [] : [];
        // Why one can take nothing now is asked for only where there is such a one.
        const idle = rows && named.some(({ id }) => !rows.some(({ role, available }) => available && namesRole(id, characterRefKey(role.ref)))) ? await this.ports.takers?.list(workPartition(work), true).catch(() => undefined) : undefined;
        dynamic.push(planTextMaterial({ told_once: true, material_id: "named", title: "Whom the person named", text: JSON.stringify({ source: "named", named: named.map(({ id, title }) => {
          const roles = rows && rows.flatMap(({ role, available, changes_files, read_only }) => available && namesRole(id, characterRefKey(role.ref)) ? [{ id: characterRefKey(role.ref), title: role.title, ...(changes_files ? { changes_files } : {}), ...(read_only ? { read_only } : {}) }] : []);
          const problem = roles?.length === 0 && idle?.find(({ plugin_id }) => id === `plugin:${plugin_id}`)?.idle?.problem;
          const takes_over = (materials as readonly ReadMaterial[]).some(({ handed_over }) => handed_over?.plugin_id && id === `plugin:${handed_over.plugin_id}`);
          if (toolOfRole(id)) return { title, roles: tools.filter(({ tool }) => outsideRole(tool) === id).map(({ title: name }) => ({ id, title: name, changes_files: true })), parts: inTools.flatMap(({ handout, state }) => handout.role === id ? [{ work_id: handout.part_id, title: handout.title, role: id, state }] : []) };
          return { title, ...(takes_over ? { takes_over } : {}), ...(roles ? { roles } : {}), ...(problem ? { problem } : {}), parts: parts.flatMap(({ part, handout, state }) => namesRole(id, handout.role) && !part.taken_back && !part.archived ? [{ work_id: part.id, title: part.title, role: handout.role, state }] : []) };
        }) }) }));
      }
      semiStatic.push(...(methods ? [] : [unreadDirectory("methods")]), ...(listed === undefined ? [unreadDirectory("roles")] : []));
      // The object the person is on, as its owner has it: where it stands and what it belongs to. The page's claim is
      // only a pointer; this is read again from the owner, so a work started in the plugin continues with its background.
      if (context?.object) dynamic.push(...await this.objectMaterials(work, context.object, { title: "Current object", ...(isExternalSessionObject(context.object) ? { this_round_only: true } : { ...quoting([context.object]), ...stood(context.object) }) }));
      if (context) {
        const page = formatPageContextLines(context);
        dynamic.push(planTextMaterial({ material_id: "page", ...page, ...afterItsPage(context, stood) }, budgets.untrustedChars), ...await landingMaterials(this.ports, workPartition(work), context, stood));
      }
      const chosenRoles = materials.filter(material => material.method?.kind === "role").map(item => rolePart(item, budgets.untrustedChars));
      // What holds for every round stands with the role (assistant-round.md). Only what this one round needs is said here.
      const instructions = [...(acquaintance ? [YOU_AND_THE_PERSON] : []), ...(needsBindings || bindings ? [SKILL_BINDINGS] : [])];
      if (bindings) dynamic.push(planTextMaterial({ material_id: "skill-bindings", title: "Skill connections", text: bindings }, budgets.untrustedChars));
      return { instructions, receipts, handedBack, ...(earlier ? { earlierText: earlier.read } : {}), ...(resultChecks.length ? { assertResults: () => resultChecks.forEach(check => check()) } : {}), sourceStands: this.stands(work), materials: [...semiStatic, situationMaterial, ...dynamic, ...sentMaterialParts(materials, budgets, stood), ...chosenRoles], told,
        ...(directory.control ? { knowledgeDispatch: directory.control } : {}), ...(skillHandles.size ? { skillHandles } : {}) };
    } catch (error) { directory.control?.dispose(); throw error; }
  }

  /** `sourceStands`, with the Skills the person picked: each as the catalog lists it to them now. */
  private stands(work: StoredWork): NonNullable<RoundMaterials["sourceStands"]> {
    const owned = sourceStands(work, this.ports);
    return async ref => {
      if (!isSkillSource(ref)) return owned(ref);
      if (!skillStands(ref, await this.ports.methods?.skills(work.project_ref))) throw assistantErrors.not_found("The Skill is off or gone", { key: "workbench.assistant-source.unavailable" });
      return ref;
    };
  }

  /**
   * The text of what the person sent, to go along with a part now: a file's as it is kept. None for one that is kept from AI, archived or gone, or
   * that nobody can vouch for just now: given to somebody else, it could not be taken back. An object no plugin reads again stands as they sent it.
   */
  async givenText(work: StoredWork, material: ReadMaterial): Promise<string | undefined> {
    const { object, file_attachment, text, handed_over } = material;
    if (handed_over) return this.ports.handedSession?.(work.work_id, material);
    if (object && this.ports.keptFromAi?.(workPartition(work), object)) return undefined;
    const [ref] = file_attachment ? [file_attachment] : object ? quoting([object]).quotes! : [];
    if (ref) try { await this.stands(work)(ref); } catch (error) {
      if (saysNothing(error) || file_attachment || agentPickReadsMaterials(ref) || ref.subject.kind === CONVERSATION_ATTACHMENT_SUBJECT_KIND) return undefined;
      const offered = (await this.scopeDiscovery(work))?.views ?? [];
      if (!offered.length || findSubjectReaders(offered, ref.subject.kind).length) return undefined;
    }
    return text || file_attachment && await this.ports.attachments?.read(file_attachment, { as: "text" }).then(kept => kept?.text || undefined, () => undefined);
  }

  /** `offered`: what can be read here now, empty when that could not be found out. */
  private async howTheyStand(work: StoredWork, objects: readonly { kind: string; id: string; version?: string | number }[], offered: readonly ActionView[]): Promise<Stood> {
    const stands = this.stands(work), key = ({ kind, id }: { kind: string; id: string }) => JSON.stringify([kind, id]), how = new Map<string, ReturnType<Stood>>();
    await Promise.all([...new Map(objects.map(object => [key(object), object])).values()].map(async object => {
      const ref = quoting([object]).quotes![0]!;
      try { await stands(ref); }
      catch (error) {
        const unread = offered.length && !agentPickReadsMaterials(ref) && ref.subject.kind !== CONVERSATION_ATTACHMENT_SUBJECT_KIND && !findSubjectReaders(offered, object.kind).length;
        if (unread || !saysNothing(error)) how.set(key(object), { during_round: saysArchived(error) ? "archived" : "never" });
      }
    }));
    return object => how.get(key(object)) ?? {};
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
    const found = await readWorkSubject(workPartition(work), scope.actions, scope.views, subject.kind, subject.id, "person");
    return found === "missing" ? found : !found || found === "moved" ? null : found.context;
  }

  /**
   * An object's background, under a name of its own: the page's next object does not take its place, and one that cannot be read now has not
   * ended. What was only lent leaves nothing to say that of.
   */
  private async objectMaterials(work: StoredWork, object: { kind: string; id: string; version?: string | number }, base: Parameters<typeof chunked>[0]): Promise<AgentTextMaterial[]> {
    const id = roundMaterialId("object", object.id), background = await this.objectBackground(work, object);
    // That it is kept from AI holds nothing of it, and is what the round has to go by.
    if (background && typeof background === "object") return chunked({ title: base.title }, id, background.kept);
    return background ? chunked(base, id, background) : background === undefined && !base.this_round_only ? [unreadMaterial(id, base.title)] : [];
  }

  /** One object as its owner has it now, with the Goals and other works it belongs to; null when there is nothing to say of it (it is gone, or nobody reads its kind), undefined when it could not be read; `kept`: that the person keeps it from AI. */
  private async objectBackground(work: StoredWork, object: { kind: string; id: string; version?: string | number }): Promise<string | { kept: string } | null | undefined> {
    const scope = await this.scopeDiscovery(work);
    if (!scope) return undefined;
    // Read as the person, and told to the plugin that opened the conversation: only what that plugin may read.
    const { actions } = scope, given = givenWith(work), offered = scope.views.filter(view => !readsWithout(given, view.action) && (given.answers_plugins ?? []).every(plugin => this.ports.mayBeGiven?.(plugin, workPartition(work), view) === true));
    const outcomeOf = (kind: string, id: string, name_only?: true) => readWorkSubject(workPartition(work), actions, offered, kind, id, { work_id: work.work_id, ...(name_only ? { name_only } : {}) })
      .catch((error: unknown) => { if (keptFromAi(error)) return "kept" as const; throw error; });
    const contextOf = (outcome: Awaited<ReturnType<typeof outcomeOf>>): ActionSubjectContext | null => typeof outcome === "string" ? null : outcome?.context ?? null;
    const outcome = await outcomeOf(object.kind, object.id), context = contextOf(outcome);
    // Said, so that the round neither takes the page for empty nor goes looking for its text another way.
    if (outcome === "kept") return { kept: JSON.stringify({ kind: object.kind, id: object.id, kept_from_ai: "The person keeps this from AI. Nothing of it is given here, and no action will read it for you." }) };
    if (isExternalSessionObject(object)) return context ? JSON.stringify({ source: "external-session", content: context.content, truncated: context.truncated }) : null;
    if (!context) {
      const moved = await whereNow(work, actions, object);
      if (moved) return JSON.stringify({ title: moved.title, moved_to: moved.to });
      return outcome === null && (!scope.views.length || findSubjectReaders(scope.views, object.kind).length) ? undefined : null;
    }
    const attached = (await Promise.all((context.attached_to ?? []).map(async item => contextOf(await outcomeOf(item.kind, item.id, true))?.title ?? item.id)));
    const others = (await this.link.related(identity(work).project_id, { kind: object.kind, id: object.id })).filter(row => row.work_id !== work.work_id);
    const claimed = object.version === undefined ? null : String(object.version);
    return JSON.stringify({ title: context.title, kind: object.kind, id: object.id, revision: context.revision,
      page_revision: claimed && claimed !== context.revision ? claimed : undefined, attached, attached_unread: context.attached_unread,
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
      const as = { for_model: true as const, audit_actor_id: `assistant:${work.work_id}` };
      const opened = await actions.invoke(actionReferenceOf(opener), { hit_id: material.reference.hit_id }, as)
        .catch((error: unknown) => {
          if (keptFromAi(error)) throw unreadPick(title, error);
          return { state: "unavailable" as const };
        }) as
        { state: "ok"; subject: { kind: string; id: string }; title: string; revision: string } | { state: "missing" | "unavailable" };
      if (opened.state !== "ok") {
        // When `search.open` refuses under `for_model`, check whether the subject itself is kept from AI so the person gets the clear refusal.
        const owner = material.source?.plugin_id ? { plugin_id: material.source.plugin_id } : undefined;
        await readWorkSubject(workPartition(work), actions, views, material.object.kind, material.object.id, { work_id: work.work_id }, owner)
          .catch((error: unknown) => { if (keptFromAi(error)) throw unreadPick(title, error); });
        if (!findSubjectReaders(views, material.object.kind, owner).length) {
          const outline = views.find(view => view.capability_id === knowledgeActions.outline.capability_id && view.provider.provider_id === KNOWLEDGE_PROVIDER_ID && view.availability.available);
          if (outline) {
            await actions.invoke({ capability_id: outline.capability_id, provider_id: KNOWLEDGE_PROVIDER_ID }, { subject: { kind: material.object.kind, id: material.object.id } }, as)
              .catch((error: unknown) => { if (keptFromAi(error)) throw unreadPick(title, error); });
          }
        }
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
      const readOutcome = await readWorkSubject(workPartition(work), actions, views, subject.kind, subject.id, { work_id: work.work_id }, owner)
        .catch((error: unknown) => { throw keptFromAi(error) ? unreadPick(title, error) : error; });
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

/** What the Host reads for a round's situation besides the directory itself. */
export interface AssistantRoundFactPorts {
  /** How many pieces of project knowledge a round whose directory is `views` would see listed in a project, by source. */
  /** `without`, here and below: nothing that tells of these is counted or listed (`reads_without`). */
  knowledgeTally?(projectId: string, views: readonly ActionView[], without?: readonly string[]): KnowledgeTally | null;
  /** Whether the person keeps an object of that project from AI, or what it is part of. */
  keptFromAi?(projectId: string, subject: { readonly kind: string; readonly id: string }): boolean;
  /** The project's catalog for that round (specs/project-knowledge §6.4): whole when small, otherwise the pieces related to `words`. */
  knowledgeCatalog?(projectId: string, views: readonly ActionView[], words: string, without?: readonly string[]): Promise<PreparedKnowledgeCatalog | null>;
  /** The plugins on in the space and the ones the person could add, each with its author's one-line summary. */
  spacePlugins?(projectId: string): SpacePlugins;
  /** The services the person has a working account of, by service id. */
  connectedServices?(): ReadonlySet<string>;
}

/** The space's plugins as the round is told them. A list that cannot be read now costs this list, not the round: the capability directory still names what works, and what was told of it stands. */
function spaceOf(ports: AssistantRoundFactPorts, projectId: PartitionId, offered: readonly ActionView[]): AgentTextMaterial[] {
  const title = "What this space has";
  try {
    const space = spaceText(ports.spacePlugins?.(projectId), offered, () => ports.connectedServices?.() ?? new Set());
    return space ? chunked({ title }, "space", space) : [];
  } catch (error) {
    hostLog.warn("assistant", "space_plugins_unreadable", error, { project_id: projectId });
    return [unreadMaterial("space", title)];
  }
}

/**
 * 「项目资料目录」(specs/project-knowledge §6.4, PMAT-35): titles and briefs for the model to choose from, then pull the text with
 * tools, and each knowledge action's exact identity and input so it is called without looking it up. Empty when the round may
 * not list the partition's knowledge, or its catalog is unavailable or empty.
 */
async function knowledgeDirectory(ports: AssistantRoundFactPorts, projectId: PartitionId, offered: readonly ActionView[], words: string, without?: readonly string[]): Promise<{ text: string; pieces: readonly { kind: string; id: string; version: string }[]; control?: KnowledgeDispatchControl; tally?: KnowledgeTally; /** It could not be read. */ unread?: true }> {
  const none = { text: "", pieces: [] };
  const tools = offered.filter(view => view.provider.provider_id === KNOWLEDGE_PROVIDER_ID && view.action.audiences.includes("agent"));
  if (!tools.some(view => view.capability_id === knowledgeActions.list.capability_id)) return none;
  // PMAT-33: only read counts separately if the directory is unavailable. Zero during initial listing is inconclusive.
  const countsOnly = () => {
    try {
      const tally = ports.knowledgeTally?.(projectId, offered, without);
      return tally?.total ? { ...none, tally } : none;
    } catch { return none; }
  };
  if (!ports.knowledgeCatalog) return countsOnly();
  let catalog: PreparedKnowledgeCatalog | null;
  try { catalog = await ports.knowledgeCatalog(projectId, offered, words, without); } catch { return { ...countsOnly(), unread: true }; }
  if (!catalog) return countsOnly();
  const { total, sources, pieces } = catalog.catalog;
  const tally = total ? { total, sources } : undefined;
  if (!pieces.length) { catalog.control?.dispose(); return { ...none, tally }; }
  const actions = tools.map(view => {
    const schema = view.action.input_schema as { properties?: Record<string, unknown>; required?: string[] };
    return { capability_id: view.capability_id, properties: Object.keys(schema.properties ?? {}), required: schema.required ?? [] };
  });
  const header = JSON.stringify({ provider_id: KNOWLEDGE_PROVIDER_ID, actions });
  return { tally, control: catalog.control, pieces: pieces.map(({ subject: { kind, id }, revision }) => ({ kind, id, version: revision })), text: [header, knowledgeCatalogText(catalog.catalog)].join("\n") };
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
export function assistantSetupMaterial(home: string, work: StoredWork, offered: readonly ActionView[]): AgentTextMaterial | undefined {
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
    title: "Unfinished connector setups in this session (current state)", text: JSON.stringify({ requests }) };
}

/** What the conversation still waits for as this round starts, each by the id it is given up with, and what of it ended and was left to the person. */
function waitsMaterial({ open, over }: { readonly open: readonly OwnWait[]; readonly over: readonly OwnWait[] }): AgentTextMaterial | undefined {
  // Of its helpers the round is told by the runtime; what is here by now is what this very round goes on from.
  const own = (some: readonly OwnWait[]) => some.filter(({ wait }) => !wait.background_subtasks);
  const waits = own(open).filter(({ wait }) => wait.state === "waiting").map(({ wait }) => ({ wait_id: wait.wait_id, for: wait.reason, since: wait.created_at, ...(wait.deadline_at ? { until: wait.deadline_at } : {}) }));
  const ended = own(over).map(({ wait }) => ({ for: wait.reason, ended: wait.state, ...(wait.note ? { note: wait.note } : {}) }));
  if (!waits.length && !ended.length) return undefined;
  return { material_id: "waits", title: "What this conversation waits for", text: JSON.stringify({ ...(waits.length ? { waiting: waits } : {}), ...(ended.length ? { no_longer: ended } : {}) }) };
}
