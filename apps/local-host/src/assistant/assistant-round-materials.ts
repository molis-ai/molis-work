import { SKILL_BINDINGS } from "@molis-ai/molis-work-service-agent-host";
import { HANDBACK, ROUND_CONTEXT, ROUND_KNOWLEDGE, ROUND_METHODS } from "./assistant-round-prompts.js";
import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { choosableRoles, roleKey } from "./assistant-characters.js";
import { zonedTimestamp } from "@molis-ai/molis-work-plugin-sdk";
import { contextWords } from "./assistant-context-words.js";
import { methodKey, roleData, type MethodHandoff } from "./assistant-method-materials.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { agentTextMaterialContent, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PERSONAL_SPACE_PROJECT_ID, findSubjectReader, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { AssistantMethod, AssistantContextSnapshot, AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { ASSISTANT_METHOD_ACTIONS } from "./assistant-rule-actions.js";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { MAINLINE_PROVIDER_ID, mainlineItemActions, type MainlineContentsResult, type MainlineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { capabilityDirectory, knowledgeDirectory, knowledgeFact } from "./assistant-directory.js";
import { identity } from "./assistant-relations.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import { assistantErrors } from "./assistant-errors.js";
import type { MemoryService } from "@molis-ai/molis-work-service-memory";
import type { PersonActions } from "./assistant-executor.js";
import { landingMaterials } from "./assistant-landing.js";
import { formatPageContextLines, formatSentMaterialBlock, isExternalSessionObject, type ReadMaterial } from "./assistant-external-sessions.js";
import { readPickedPiece } from "./assistant-send-materials.js";
import { skillChoiceRow, skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { belongsElsewhere, whereNow, workPartition, workReference, type AssistantServicePorts, type RoundMaterials } from "./assistant-service-shared.js";
import { describeObjects } from "./assistant-present.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import { MATERIAL_PART_UNITS, chunked, roundTextMaterial } from "./assistant-material-parts.js";

/** The person's materials in send order. Long text travels by reference, and plugin roles travel separately. */
function sentMaterialParts(materials: readonly AssistantMaterial[], budgets: AssistantBudgets): AgentTextMaterial[] {
  let remaining = budgets.materialCharsPerSend;
  return materials.filter(material => material.method?.kind !== "role").map(material => {
    const formatted = formatSentMaterialBlock(material);
    const item = roundTextMaterial(`material-${material.material_id}`, formatted.title, formatted.text, Math.min(remaining, budgets.materialChars, budgets.untrustedChars));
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
  const part = { material_id: `role-${material.material_id}`, title: material.title, text: material.text ?? "" };
  if (!part.text) throw assistantErrors.invalid("Selected role has no instructions", undefined, { key: "workbench.brought-text.empty-role" });
  return roundTextMaterial(part.material_id, part.title, part.text, maxChars);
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
async function chooseAssistantMethods(reads: Pick<AssistantWorkReads, "readRole" | "readSkills">, work: StoredWork, materials: AssistantMaterial[]): Promise<{ chosen: AssistantMaterial[]; handoffs: MethodHandoff[]; categories: Set<string>; bindings?: string }> {
  const handoffs: MethodHandoff[] = [], categories = new Set<string>();
  if (!materials.some(item => item.kind === "method")) return { chosen: [...materials], handoffs, categories };
  // A work an executor carries hands its Skills over by reference (§2.3): the executor's round reads them, as itself, not this one.
  const handedOver = work.executor.kind === "plugin";
  const refs = handedOver ? [] : [...new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" ? [[methodKey(item.method), item.method.ref] as const] : [])).values()];
  const names = new Map(materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill" && item.method.name ? [[skillSelectionKey(item.method.ref), item.method.name] as const] : []));
  const read = refs.length ? await reads.readSkills(work, refs, names, categories) : undefined;
  if (read) handoffs.push(read.handoff);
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
    handoffs.push(role.handoff);
    out.push({ ...material, title: "Selected plugin role", method: { kind: "role", plugin_id: role.plugin_id, role_id: role.role_id, name: role.name, plugin_title: role.plugin_title,
      effective: role.effective, user_revision: role.user_revision }, text: roleData(role) });
  }
  const bindings = read?.skills.flatMap(({ ref, connections }) => connections ? [{ ref, connections }] : []) ?? [];
  return { chosen: out, handoffs, categories,
    ...(bindings.length ? { bindings: JSON.stringify({ source: "skill-bindings", bindings }) } : {}) };
}

type AssistantRoundMaterialsLinks = Pick<AssistantWorkReads, "workObjects" | "related" | "methods" | "readRole" | "readSkills"> & Pick<AssistantMemoryBridge, "memoryTools"> & { jobs: Pick<AssistantJobs, "material">; delegations: Pick<AssistantDelegations, "material"> };

/**
 * What a round is given and what the person brings: the round's situation as marked data, objects read again from
 * their owners, “@” references and “/” methods, attachments and pictures. Only its ports reach the Host; the other
 * collaborators come through `link`.
 */
export class AssistantRoundMaterials {
  constructor(private readonly store: Pick<AssistantStore, "preferences" | "cards" | "confirmAlways" | "delegatedBy" | "get" | "relations" | "rounds" | "undos" | "unsettled">, private readonly ports: AssistantServicePorts, private readonly actorId: string, private readonly now: () => Date, private readonly starting: Map<string, string>, private readonly chosenMemory: Map<string, Awaited<ReturnType<MemoryService["forRun"]>>>, private readonly link: AssistantRoundMaterialsLinks) {}

  chosenMethods(work: StoredWork, materials: AssistantMaterial[]) {
    return chooseAssistantMethods(this.link, work, materials);
  }

  /** The round's situation and the person's materials, as marked data. Changing facts travel here, not in the role. */
  async roundMaterials(work: StoredWork, materials: AssistantMaterial[], context: AssistantContextSnapshot | null, offered: readonly ActionView[], unavailable: readonly ActionView[], previousWaitWithdrawn: boolean,
    /** False for 「这次不用技能」: the automatic Skills are not listed, as the catalog would refuse them. */
    autoSkills = true, bindings?: string): Promise<RoundMaterials> {
    const budgets = this.store.preferences.budgets(this.actorId);
    const zone = this.ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const now = this.now();
    // Minute-level local time avoids per-second/ms cache churn across rounds within the same minute.
    const timestamp = zonedTimestamp(now.getTime(), zone);
    const project = work.scope.project_id;
    const where = project === PERSONAL_SPACE_PROJECT_ID ? { kind: "personal" }
      : { kind: "project", project: (await this.ports.projectTitle?.(project).catch(() => null)) ?? project };
    // Pictures are only visible in the round they were attached to.
    const pictured = [...new Set(this.store.rounds(work.work_id).flatMap(round => round.materials.filter(item => item.kind === "image").map(item => item.title)))];
    const situation = { timestamp, zone, work: work.title, scope: where, page: work.origin?.title ?? work.origin?.surface,
      previous_images: pictured, knowledge: knowledgeFact(this.ports, project, offered) };
    const situationMaterial = roundTextMaterial("situation", "Current round", JSON.stringify(situation));
    const semiStatic: AgentTextMaterial[] = [], dynamic: AgentTextMaterial[] = [];
    const setup = this.ports.setupMaterial?.(work, offered, previousWaitWithdrawn);
    if (setup) dynamic.push(setup);
    if (work.work_item_id && this.ports.scopeActions) {
      const workItemBlock = await readWorkItemContextMaterial(work, this.ports.scopeActions);
      dynamic.push(...workItemBlock);
    }
    // What this round tells that is told only once: marked after the round has started, not before (a start that fails tells nothing).
    const told = { undos: [] as string[], unsettled: [] as string[] };
    // What the person did with earlier suggestions since the last round: the next round goes on from there.
    const since = this.store.rounds(work.work_id).at(-1)?.started_at ?? "";
    const handled = this.store.cards(work.work_id).filter(card => card.updated_at > since && ["done", "failed", "unknown", "dismissed", "stale"].includes(card.status));
    if (handled.length) dynamic.push(...chunked({ title: "Suggestion outcomes" }, "cards",
      JSON.stringify(handled.map(({ title, status, outcome }) => ({ title, status, outcome })))));
    // Changes the person took back since (the base says what follows from that).
    const undone = this.store.undos(this.actorId, work.work_id).filter(item => item.state === "undone" && !item.told);
    if (undone.length) {
      dynamic.push(...chunked({ title: "Changes undone by the person" }, "undone",
        JSON.stringify(undone.map(({ title, undone_at }) => ({ title, undone_at })))));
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
    // Background work it started: those still running, and those that ended since its latest round began.
    // What its sub-tasks handed back that it has not had yet (marked with the rest once the round has started). The two are read at once (B-08).
    const [jobs, handed] = await Promise.all([this.link.jobs.material(work).catch(() => undefined), this.link.delegations.material(work)]);
    if (jobs) dynamic.push(...chunked({ title: "Background jobs" }, "jobs", jobs));
    dynamic.push(...handed);
    // Professional roles this work may hand a part to (choosable here now): semi-static per scope, so it sits before `situation`.
    const rolesText = !work.delegated_by && this.ports.characters && work.executor.kind !== "plugin"
      ? (() => this.ports.characters!(workReference(work)).catch(() => null))() : Promise.resolve(null);
    // What the person selected on a page when it prepared a card here: kept for the rounds that follow.
    const selected = this.store.cards(work.work_id).filter(card => card.from && card.materials?.length);
    if (selected.length) dynamic.push(roundTextMaterial("page-selection", "Selections for action cards",
      JSON.stringify(selected.map(card => ({ source: card.from!.title ?? card.from!.surface, card: card.title,
        materials: card.materials!.map(({ title, text }) => ({ title, text })) }))), budgets.untrustedChars));
    // What the person asked to be remembered reaches the round as Prologue memory-recall data (memoryForRound), not here;
    // only what did not come along is said, so the round can tell the person honestly.
    const left = this.chosenMemory.get(work.work_id)?.omitted ?? [];
    if (left.length) {
      const budget = left.filter(item => item.reason !== "conflict").length, conflicts = left.length - budget;
      dynamic.push(...chunked({ title: "Omitted memories" }, "memory-left",
        JSON.stringify({ budget, conflicts, preferred: "person-stated" })));
    }
    if (!work.delegated_by && this.ports.memory?.() && !this.link.memoryTools(work)?.remember) {
      dynamic.push(roundTextMaterial("memory-off", "Memory settings", JSON.stringify({ formation: false, suggestions: false })));
    }
    // Changes a stopped round left running, and how each ended (the base says not to submit an unsettled one again blindly).
    const unsettled = this.store.unsettled(this.actorId, work.work_id, true);
    if (unsettled.length) {
      dynamic.push(...chunked({ title: "Changes in progress when the round stopped" }, "unsettled",
        JSON.stringify(unsettled.map(({ title, state, detail }) => ({ title, state, detail })))));
      told.unsettled = unsettled.filter(change => change.state !== "pending").map(change => change.change_id);
    }
    const objects = await this.link.workObjects(work);
    if (objects.length) dynamic.push(...chunked({ title: "Work objects" }, "objects", describeObjects(objects)));
    // Work a professional Agent did for this work comes back here: its session, as its owner reports it.
    for (const object of objects.filter(item => item.relation === "session" && item.state !== "missing")) {
      const progress = await this.objectBackground(work, { kind: object.subject.kind, id: object.subject.id });
      if (progress) dynamic.push(...chunked({ title: "Session progress" }, `session-${object.subject.id}`, progress));
    }
    const directory = await knowledgeDirectory(this.ports, workPartition(work), offered, `${work.title}\n${this.starting.get(work.work_id) ?? ""}`);
    try {
      // Catalogs precede the current situation so their prompt cache prefix stays stable across rounds.
      for (const [title, id, text] of [["Capability directory", "capabilities", capabilityDirectory(offered, unavailable, this.store.confirmAlways(this.actorId))], ["Knowledge directory", "knowledge", directory.text]] as const) {
        if (text) semiStatic.push(...chunked({ title }, id, text));
      }
      // Methods Plugins offer: listed, not loaded. A round that needs one reads it; one the person chose is already here.
      // A manual Skill nobody chose is not listed (the catalog refuses it unnamed); only an auto one is readable by this round.
      // Each catalog row gets a short handle. The Host/Gateway resolves it to the SkillSelection frozen for this round.
      const methods = work.executor.kind === "plugin" ? [] : await this.link.methods(work.project_ref, "model").catch(() => [] as AssistantMethod[]);
      const chosen = new Map(materials.flatMap(item => item.kind === "method" && item.method
        ? [[methodKey(item.method), `material-${item.material_id}`] as const] : []));
      const skillRead = skillCatalogActions.readBodies;
      const resourceRead = skillCatalogActions.readResource;
      const methodsHeader = JSON.stringify({
        source: "methods", skill: { provider_id: SKILLS_PROVIDER_ID, read: skillRead.capability_id, resource: resourceRead.capability_id },
        role: { provider_id: ASSISTANT_METHOD_ACTIONS.read.provider_id, read: ASSISTANT_METHOD_ACTIONS.read.capability_id },
      });
      const maxRowsUnits = Math.max(1000, MATERIAL_PART_UNITS - methodsHeader.length - 1);
      const methodChunks: object[][] = [];
      const skillHandles = new Map<string, SkillSelection>();
      let currentRows: object[] = [];
      const flushMethods = () => {
        if (!currentRows.length) return;
        methodChunks.push(currentRows);
        currentRows = [];
      };
      let needsBindings = Boolean(bindings);
      for (const method of methods) {
        const named = chosen.get(methodKey(method));
        if (named ? method.kind !== "skill" || !method.skill.resources.length
          : method.kind === "skill" && (!autoSkills || method.skill.state !== "auto")) continue;
        let row: object;
        let entryHandle: [string, SkillSelection] | undefined;
        if (method.kind === "skill") {
          const { ref: _ref, ...choice } = skillChoiceRow(method.skill);
          const handle = `s${skillHandles.size + 1}`;
          entryHandle = [handle, structuredClone(method.skill.ref)];
          needsBindings ||= Boolean(choice.resources || method.skill.connector_categories.length);
          row = { kind: "skill", handle, ...choice, provider_id: method.skill.pack.plugin_id,
            ...(named ? { selected: true, material_id: named } : {}) };
        } else {
          row = { kind: method.kind, plugin_id: method.plugin_id, role_id: method.role_id, name: method.name, purpose: method.summary };
        }
        if (currentRows.length && JSON.stringify([...currentRows, row]).length > maxRowsUnits) flushMethods();
        currentRows.push(row);
        if (entryHandle) skillHandles.set(...entryHandle);
      }
      flushMethods();
      for (const [index, rows] of methodChunks.entries()) {
        const id = methodChunks.length === 1 ? "methods" : `methods.${index + 1}`;
        const title = methodChunks.length === 1 ? "Methods" : `Methods (${index + 1}/${methodChunks.length})`;
        semiStatic.push(roundTextMaterial(id, title, `${methodsHeader}\n${JSON.stringify(rows)}`, budgets.untrustedChars));
      }
      const rolesCatalog = await rolesText, choosable = rolesCatalog ? choosableRoles(rolesCatalog) : [];
      if (choosable.length) semiStatic.push(...chunked({ title: "Available delegates" }, "roles",
        JSON.stringify(choosable.map(item => ({ id: roleKey(item.ref), title: item.title })))));
      // The object the person is on, as its owner has it: where it stands and what it belongs to. The page's claim is
      // only a pointer; this is read again from the owner, so a work started in the plugin continues with its background.
      if (context?.object) {
        const background = await this.objectBackground(work, context.object);
        if (background) dynamic.push(...chunked({ title: "Current object" }, "object", background));
      }
      if (context) {
        const page = formatPageContextLines(context);
        dynamic.push(roundTextMaterial("page", page.title, page.text, budgets.untrustedChars), ...await landingMaterials(this.ports, workPartition(work), context));
      }
      const roles = materials.filter(material => material.method?.kind === "role").map(item => rolePart(item, budgets.untrustedChars));
      const instructions = [ROUND_CONTEXT];
      if (handed.length) instructions.push(HANDBACK);
      if (methodChunks.length || chosen.size) instructions.push(ROUND_METHODS);
      if (needsBindings) instructions.push(SKILL_BINDINGS);
      if (bindings) dynamic.push(roundTextMaterial("skill-bindings", "Skill connections", bindings, budgets.untrustedChars));
      if (directory.text) instructions.push(ROUND_KNOWLEDGE);
      return { instructions, materials: [...semiStatic, situationMaterial, ...dynamic, ...sentMaterialParts(materials, budgets), ...roles], told,
        ...(directory.control ? { knowledgeDispatch: directory.control } : {}), ...(skillHandles.size ? { skillHandles } : {}) };
    } catch (error) { directory.control?.dispose(); throw error; }
  }

  private async readSubjectFromViews(actions: PersonActions, views: readonly ActionView[], kind: string, id: string, owner?: { plugin_id?: string; provider_id?: string }): Promise<ActionSubjectContext | "missing" | null> {
    const lookup = findSubjectReader(views, kind, owner);
    if (lookup.found !== "one" && lookup.found !== "ambiguous") return null;
    const candidates = lookup.found === "one" ? [lookup.view] : lookup.views;
    const found: ActionSubjectContext[] = [];
    let allMissing = true;
    for (const reader of candidates) {
      try {
        const context = await actions.invoke({ capability_id: reader.capability_id, provider_id: reader.provider.provider_id }, { subject_id: id }) as ActionSubjectContext;
        if (context.subject.kind === kind && context.subject.id === id) found.push(context);
      } catch (error) {
        if (!/not_found|missing|deleted/.test((error as { code?: string }).code ?? "")) allMissing = false;
      }
    }
    if (found.length === 1) return found[0]!;
    return found.length === 0 && allMissing ? "missing" : null;
  }

  /** One object as its owner has it now: its context, "missing" when the owner says it is gone, null when unreadable. */
  async readSubject(work: StoredWork, subject: { kind: string; id: string }): Promise<ActionSubjectContext | "missing" | null> {
    let actions: PersonActions | null = null;
    try { actions = await this.ports.scopeActions?.(work) ?? null; } catch { return null; }
    if (!actions) return null;
    const views = await actions.discover().catch(() => [] as ActionView[]);
    return this.readSubjectFromViews(actions, views, subject.kind, subject.id);
  }

  /** One object as its owner has it now, with the Goals and other works it belongs to; null when it cannot be read. */
  private async objectBackground(work: StoredWork, object: { kind: string; id: string; version?: string | number }): Promise<string | null> {
    let actions: PersonActions | null = null;
    try { actions = await this.ports.scopeActions?.(work) ?? null; } catch { return null; }
    if (!actions) return null;
    const offered = await actions.discover().catch(() => [] as ActionView[]);
    const read = async (kind: string, id: string): Promise<ActionSubjectContext | null> => {
      const outcome = await this.readSubjectFromViews(actions!, offered, kind, id);
      return outcome === "missing" ? null : outcome;
    };
    const found = await read(object.kind, object.id);
    if (isExternalSessionObject(object)) return found ? JSON.stringify({ source: "external-session", content: found.content, truncated: found.truncated }) : null;
    const context = found && belongsElsewhere(workPartition(work), found) ? null : found;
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
  async readReferences(work: StoredWork, materials: AssistantMaterial[], locale?: string): Promise<AssistantMaterial[]> {
    const words = contextWords(locale);
    let actions: PersonActions | null = null;
    try { actions = await this.ports.scopeActions?.(work) ?? null; } catch { actions = null; }
    if (!actions) throw assistantErrors.unsupported(words.text("referencesUnavailable"), undefined, { key: "workbench.assistant-reference.unavailable" });
    const views = await actions.discover().catch(() => [] as ActionView[]);
    const opener = views.find(view => view.capability_id === "search.open" && view.availability.available);
    const out: ReadMaterial[] = [];
    for (const material of materials) {
      if (!material.reference || !material.object || "material" in material.reference || "subject" in material.reference) { out.push(material.reference && "subject" in material.reference ? await readPickedPiece(actions, views, { ...material, reference: material.reference }) : material); continue; }
      const title = material.title;
      if (!opener) throw assistantErrors.unsupported(words.text("referenceCannotCheck", { title }), undefined,
        { key: "workbench.assistant-reference.cannot-check", args: { title } });
      const opened = await actions.invoke({ capability_id: opener.capability_id, provider_id: opener.provider.provider_id }, { hit_id: material.reference.hit_id })
        .catch((error: unknown) => ({ state: "unavailable" as const, reason: error instanceof Error ? error.message : String(error) })) as
        { state: "ok"; subject: { kind: string; id: string }; title: string; revision: string } | { state: "missing" | "unavailable"; reason: string };
      if (opened.state !== "ok") {
        const moved = opened.state === "missing" ? await whereNow(work, actions, material.object) : null;
        if (moved) {
          throw assistantErrors.invalid(words.text("movedReference", { title, place: words.destination(moved.to) }), undefined,
            moved.to.kind === "personal" ? { key: "workbench.assistant-reference.moved-personal", args: { title } }
              : { key: "workbench.assistant-reference.moved-project", args: { title, project: moved.to.title } });
        }
        const missing = opened.state === "missing";
        throw assistantErrors.invalid(words.text(missing ? "referenceMissing" : "referenceUnavailable", { title, reason: opened.reason }), undefined,
          { key: missing ? "workbench.assistant-reference.missing" : "workbench.assistant-reference.unreadable", args: { title } });
      }
      const subject = opened.subject;
      const owner = material.source?.plugin_id ? { plugin_id: material.source.plugin_id } : undefined;
      const readOutcome = await this.readSubjectFromViews(actions, views, subject.kind, subject.id, owner);
      const context: ActionSubjectContext | null = readOutcome === "missing" ? null : readOutcome;
      out.push({ ...material, title: opened.title || material.title,
        object: { kind: subject.kind, id: subject.id, version: context?.revision ?? opened.revision, title: opened.title || material.title },
        reading: { source: context ? "subject-owner" : "search-snippet", excerpt: !context || Boolean(context.truncated) },
        text: context?.content ?? material.text ?? "" });
    }
    return out;
  }
}
