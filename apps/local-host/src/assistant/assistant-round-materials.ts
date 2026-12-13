import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { choosableRoles, roleKey } from "./assistant-characters.js";
import { zonedTimestamp } from "@molis-ai/molis-work-plugin-sdk";
import { DEFAULT_WEB_LOCALE } from "../web-locale.js";
import { formatDate, matchLocale, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { contextWords } from "./assistant-context-words.js";
import { roleData, PLUGIN_MATERIAL_NOTICE, type MethodHandoff } from "./assistant-method-materials.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { createHash } from "node:crypto";
import { AGENT_TEXT_MATERIAL_ID_CHARS, agentTextMaterialContent, type AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { PERSONAL_SPACE_PROJECT_ID, findSubjectReader, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { AssistantMethod, AssistantMethodSelection, AssistantContextSnapshot, AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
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
import { formatExternalSessionObjectBackground, formatExternalSessionReferenceText, formatPageContextLines, formatSentMaterialBlock, isExternalSessionObject } from "./assistant-external-sessions.js";
import { readPickedPiece } from "./assistant-send-materials.js";
import { skillChoiceRow, skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { belongsElsewhere, whereNow, workPartition, workReference, type AssistantServicePorts, type RoundMaterials } from "./assistant-service-shared.js";
import { describeObjects } from "./assistant-present.js";
import type { AssistantWorkReads } from "./assistant-work-reads.js";
import type { AssistantMemoryBridge } from "./assistant-memory-bridge.js";
import { MATERIAL_PART_UNITS, chunked, roundTextMaterial } from "./assistant-material-parts.js";

/** One chosen or listed method, whatever else the page sent with it: a Skill by its exact reference, a role by its Plugin id and role id. */
function methodKey(method: AssistantMethodSelection | AssistantMethod): string {
  if (method.kind === "role") return `role\0${method.plugin_id}\0${method.role_id}`;
  // The shared comparison key (`/skill-ref`): the same Skill can be selected from different installations or revisions.
  return `skill\0${skillSelectionKey("skill" in method ? method.skill.ref : method.ref)}`;
}

/** The round reader has a protocol limit on its key. Keep the original id in the work. A distinct separator
 * keeps derived keys disjoint from every short verbatim key, including ones that look like a digest. */
function roundMaterialId(kind: "material" | "role" | "session", id: string): string {
  const key = `${kind}-${id}`;
  return key.length <= AGENT_TEXT_MATERIAL_ID_CHARS ? key : `${kind}~${createHash("sha256").update(id, "utf16le").digest("hex")}`;
}

/** The person's materials in send order. Long text travels by reference, and plugin roles travel separately. */
function sentMaterialParts(materials: readonly AssistantMaterial[], budgets: AssistantBudgets): AgentTextMaterial[] {
  let remaining = budgets.materialCharsPerSend;
  return materials.filter(material => material.method?.kind !== "role").map(material => {
    const formatted = formatSentMaterialBlock(material);
    const item = roundTextMaterial(roundMaterialId("material", material.material_id), formatted.title, formatted.text, Math.min(remaining, budgets.materialChars, budgets.untrustedChars));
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
    const lines = [
      `本轮对话所属事项：${item.name ? `「${item.name}」` : `${item.source?.kind ?? "work_item"}:${item.source?.id ?? item.item_id}`}（id: ${item.item_id}）。`,
    ];
    if (contents) {
      const held = contents.held.map(ref => `- ${ref.kind}:${ref.id}`);
      const related = contents.related.flatMap(group => group.subjects.map(ref => `- ${ref.kind}:${ref.id}`));
      if (held.length) lines.push("事项内已放进的对象：", ...held);
      if (related.length) lines.push("来源关联的对象：", ...related);
    }
    return chunked({ title: "当前事项上下文" }, `work-item:${item.item_id}`, lines.join("\n"));
  } catch {
    return [];
  }
}

/**
 * What the person chose with “/”: each body goes with this round, said as their choice. The Skills they chose are this round's named
 * list, read together in one catalog read; role material is read from the Plugin that offers it.
 */
async function chooseAssistantMethods(reads: Pick<AssistantWorkReads, "readRole" | "readSkills">, work: StoredWork, materials: AssistantMaterial[]): Promise<{ chosen: AssistantMaterial[]; handoffs: MethodHandoff[]; categories: Set<string> }> {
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
        text: `用户为这一轮选定的方法「${skill.name}」。这一轮按它的步骤做：\n${skill.body}` });
      continue;
    }
    const role = await reads.readRole(work, chosen);
    handoffs.push(role.handoff);
    out.push({ ...material, title: "角色资料", method: { kind: "role", plugin_id: role.plugin_id, role_id: role.role_id, name: role.name, plugin_title: role.plugin_title,
      effective: role.effective, user_revision: role.user_revision }, text: roleData(role) });
  }
  return { chosen: out, handoffs, categories };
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
    autoSkills = true, locale?: string): Promise<RoundMaterials> {
    const budgets = this.store.preferences.budgets(this.actorId);
    const zone = this.ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const now = this.now();
    // Minute-level local time avoids per-second/ms cache churn across rounds within the same minute.
    const words = contextWords(locale);
    const timestamp = zonedTimestamp(now.getTime(), zone);
    const local = `${formatDate(timestamp, "datetime", words.language, { time_zone: zone })} [${timestamp}]`;
    const project = work.scope.project_id;
    const where = project === PERSONAL_SPACE_PROJECT_ID ? words.text("personalWork", { title: work.title })
      : words.text("projectWork", { title: work.title, project: (await this.ports.projectTitle?.(project).catch(() => null)) ?? project });
    // Pictures are only visible in the round they were attached to.
    const pictured = [...new Set(this.store.rounds(work.work_id).flatMap(round => round.materials.filter(item => item.kind === "image").map(item => item.title)))];
    const situation = [words.text("time", { local, zone }), where,
      work.origin ? words.text("originPage", { page: work.origin.title ?? work.origin.surface }) : "",
      pictured.length ? words.text("pictures", { titles: new Intl.ListFormat(words.language).format(pictured.map(title => words.text("quotedTitle", { title }))) }) : "",
      knowledgeFact(this.ports, project, offered, words)].filter(Boolean).join("\n");
    const situationMaterial = roundTextMaterial("situation", words.text("situation"), situation);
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
    if (handled.length) dynamic.push(...chunked({ title: "用户对建议的处理" }, "cards", handled.map(card => `- 「${card.title}」：${{ done: "已执行", failed: "执行失败", unknown: "结果未确认", dismissed: "用户忽略", stale: "已失效" }[card.status as "done"]}${card.outcome ? `（${say.text(card.outcome)}）` : ""}`).join("\n")));
    // Changes the person took back since (the base says what follows from that).
    const undone = this.store.undos(this.actorId, work.work_id).filter(item => item.state === "undone" && !item.told);
    if (undone.length) {
      dynamic.push(...chunked({ title: "用户撤销的修改" }, "undone", ["下面这些你做过的修改，用户已经撤销：",
        ...undone.map(item => `- 「${item.title}」（${item.undone_at ?? ""}）`)].join("\n")));
      told.undos = undone.map(item => item.undo_id);
    }
    // Sub-tasks the person took back since the last round (the work layer says this work finishes those parts itself).
    const takenBack = this.store.delegatedBy(this.actorId, work).filter(child => (child.delegated_by?.taken_back_at ?? "") > since);
    if (takenBack.length) {
      const lines = takenBack.map(child => {
        const made = this.store.relations.forWork(identity(child)).filter(row => row.relation === "result").map(row => `${row.object.kind} ${row.object.id}`);
        return `- 「${child.title}」（验收标准：${child.delegated_by!.acceptance}）${made.length ? `；它已产出：${made.join("、")}` : "；它还没有产出"}`;
      });
      dynamic.push(...chunked({ title: "用户收回的子任务" }, "taken-back", ["用户把下面的子任务收回到这项工作，它们已停下，已产出的成果保留：",
        ...lines].join("\n")));
    }
    // Background work it started and any ending not delivered in a started round.
    const deliveredJobs: string[] = [];
    // What its sub-tasks handed back that it has not had yet (marked with the rest once the round has started). The two are read at once (B-08).
    const [jobs, handed] = await Promise.all([this.link.jobs.material(work, deliveredJobs).catch(() => undefined), this.link.delegations.material(work)]);
    if (jobs) dynamic.push(...chunked({ title: "后台任务" }, "jobs", jobs));
    dynamic.push(...handed);
    // Professional roles this work may hand a part to (choosable here now): semi-static per scope, so it sits before `situation`.
    const rolesText = !work.delegated_by && this.ports.characters && work.executor.kind !== "plugin"
      ? (() => this.ports.characters!(workReference(work)).catch(() => null))() : Promise.resolve(null);
    // What the person selected on a page when it prepared a card here: kept for the rounds that follow.
    const selected = this.store.cards(work.work_id).filter(card => card.from && card.materials?.length);
    if (selected.length) dynamic.push(roundTextMaterial("page-selection", "用户在页面上选中的内容", selected.map(card =>
      [`「${card.from!.title ?? card.from!.surface}」页面为操作卡「${card.title}」带来的选中内容：`,
        ...card.materials!.map(item => `《${item.title}》\n${item.text}`)].join("\n")).join("\n\n"), budgets.untrustedChars));
    // What the person asked to be remembered reaches the round as Prologue memory-recall data (memoryForRound), not here;
    // only what did not come along is said, so the round can tell the person honestly.
    const left = this.chosenMemory.get(work.work_id)?.omitted ?? [];
    if (left.length) {
      const budget = left.filter(item => item.reason !== "conflict").length, conflicts = left.length - budget;
      dynamic.push(...chunked({ title: "没有带上的记忆" }, "memory-left",
        `和这一轮相关的记忆里，${budget ? `有 ${budget} 条因为篇幅没有带上` : ""}${budget && conflicts ? "，" : ""}${conflicts ? `有 ${conflicts} 条和另一条互相矛盾、带上的是用户明确说过的那条` : ""}。`));
    }
    // Forming memories switched off: the round is told without hardcoding a locale-specific Settings breadcrumb.
    if (!work.delegated_by && this.ports.memory?.() && !this.link.memoryTools(work)?.remember) {
      const MEMORY_OFF_NOTICE: Record<string, { title: string; text: string }> = {
        zh: { title: "记忆设置", text: "用户关闭了“允许记住”，这一轮不能保存长期记忆或留下建议。" },
        en: { title: "Memory setting", text: "The user turned off memory formation, so this round cannot save long-term memories or leave suggestions." },
        ja: { title: "メモリ設定", text: "ユーザーが記憶の保存をオフにしているため、このターンでは長期メモリを保存したり提案を残したりできません。" },
      };
      const notice = MEMORY_OFF_NOTICE[matchLocale(locale, Object.keys(MEMORY_OFF_NOTICE), DEFAULT_WEB_LOCALE)]!;
      dynamic.push(...chunked({ title: notice.title }, "memory-off", notice.text));
    }
    // Changes a stopped round left running, and how each ended (the base says not to submit an unsettled one again blindly).
    const unsettled = this.store.unsettled(this.actorId, work.work_id, true);
    if (unsettled.length) {
      const words = { pending: "还没有结果", completed: "停止后已完成", failed: "停止后失败", "not-run": "停止时还没开始，没有执行" };
      dynamic.push(...chunked({ title: "上一轮停止时仍在执行的修改" }, "unsettled", unsettled.map(change => `- 「${change.title}」：${words[change.state]}${change.detail ? `（${change.detail}）` : ""}`).join("\n")));
      told.unsettled = unsettled.filter(change => change.state !== "pending").map(change => change.change_id);
    }
    const objects = await this.link.workObjects(work);
    if (objects.length) dynamic.push(...chunked({ title: words.text("objects") }, "objects", describeObjects(objects, words)));
    // Work a professional Agent did for this work comes back here: its session, as its owner reports it.
    for (const object of objects.filter(item => item.relation === "session" && item.state !== "missing")) {
      const progress = await this.objectBackground(work, { kind: object.subject.kind, id: object.subject.id }, words);
      if (progress) dynamic.push(...chunked({ title: words.text("sessionProgress", { title: object.title }) }, roundMaterialId("session", object.subject.id), progress));
    }
    const directory = await knowledgeDirectory(this.ports, workPartition(work), offered, `${work.title}\n${this.starting.get(work.work_id) ?? ""}`);
    try {
      // Catalogs precede the current situation so their prompt cache prefix stays stable across rounds.
      for (const [title, id, text] of [["可用能力目录", "capabilities", capabilityDirectory(offered, unavailable, this.store.confirmAlways(this.actorId))], ["项目资料目录", "knowledge", directory.text]] as const) {
        if (text) semiStatic.push(...chunked({ title }, id, text));
      }
      // Methods Plugins offer: listed, not loaded. A round that needs one reads it; one the person chose is already here.
      // A manual Skill nobody chose is not listed (the catalog refuses it unnamed); only an auto one is readable by this round.
      // Each catalog row gets a short handle. The Host/Gateway resolves it to the SkillSelection frozen for this round.
      const methods = work.executor.kind === "plugin" ? [] : await this.link.methods(work.project_ref, "model").catch(() => [] as AssistantMethod[]);
      const chosen = new Set(materials.flatMap(item => item.kind === "method" && item.method ? [methodKey(item.method)] : []));
      const skillRead = skillCatalogActions.readBodies;
      const resourceRead = skillCatalogActions.readResource;
      const methodsHeader = [
        `目录说明：kind=skill 用 read-capability 调用 ${SKILLS_PROVIDER_ID} / ${skillRead.capability_id}（input {"refs":["sN"]}），资源用 ${resourceRead.capability_id}（input {"ref":"sN","path":"..."}），按相关度从高到低给出；自行选的技能合计占当前模型窗口的一部分篇幅，不限个数，超出的不读（over_limit），回答里的 cut 写明几个没读；kind=role 用 ${ASSISTANT_METHOD_ACTIONS.read.provider_id} / ${ASSISTANT_METHOD_ACTIONS.read.capability_id}（input {"plugin_id":"...","role_id":"..."}，取目录里该行的值）。`,
        PLUGIN_MATERIAL_NOTICE,
      ].join("\n");
      const maxRowsUnits = Math.max(1000, MATERIAL_PART_UNITS - methodsHeader.length - 1);
      const methodChunks: object[][] = [];
      const skillHandles = new Map<string, SkillSelection>();
      let currentRows: object[] = [];
      const flushMethods = () => {
        if (!currentRows.length) return;
        methodChunks.push(currentRows);
        currentRows = [];
      };
      for (const method of methods.filter(item => !chosen.has(methodKey(item)) && (item.kind !== "skill" || (autoSkills && item.skill.state === "auto")))) {
        let row: object;
        let entryHandle: [string, SkillSelection] | undefined;
        if (method.kind === "skill") {
          const { ref: _ref, ...choice } = skillChoiceRow(method.skill);
          const handle = `s${skillHandles.size + 1}`;
          entryHandle = [handle, structuredClone(method.skill.ref)];
          row = { kind: "skill", handle, ...choice, provider_id: method.skill.pack.plugin_id };
        } else {
          row = method;
        }
        if (currentRows.length && JSON.stringify([...currentRows, row]).length > maxRowsUnits) flushMethods();
        if (JSON.stringify([...currentRows, row]).length <= maxRowsUnits) {
          currentRows.push(row);
          if (entryHandle) skillHandles.set(...entryHandle);
        }
      }
      flushMethods();
      for (const [index, rows] of methodChunks.entries()) {
        const id = methodChunks.length === 1 ? "methods" : `methods.${index + 1}`;
        const title = methodChunks.length === 1 ? "可用角色资料与方法" : `可用角色资料与方法（${index + 1}/${methodChunks.length}）`;
        semiStatic.push({ material_id: id, title, text: `${methodsHeader}\n${JSON.stringify(rows)}` });
      }
      const rolesCatalog = await rolesText, choosable = rolesCatalog ? choosableRoles(rolesCatalog) : [];
      if (choosable.length) semiStatic.push(...chunked({ title: "可委托的专业角色" }, "roles",
        choosable.map(item => `- 「${item.title}」（id：${roleKey(item.ref)}）`).join("\n")));
      // The object the person is on, as its owner has it: where it stands and what it belongs to. The page's claim is
      // only a pointer; this is read again from the owner, so a work started in the plugin continues with its background.
      if (context?.object) {
        const background = await this.objectBackground(work, context.object, words);
        if (background) dynamic.push(...chunked({ title: words.text("background") }, "object", background));
      }
      if (context) {
        const page = formatPageContextLines(context);
        dynamic.push(roundTextMaterial("page", page.title, page.text, budgets.untrustedChars), ...await landingMaterials(this.ports, workPartition(work), context));
      }
      const roles = materials.filter(material => material.method?.kind === "role").map(item => rolePart(item, budgets.untrustedChars));
      return { deliveredJobs, materials: [...semiStatic, situationMaterial, ...dynamic, ...sentMaterialParts(materials, budgets), ...roles], told,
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
  private async objectBackground(work: StoredWork, object: { kind: string; id: string; version?: string | number }, words: ReturnType<typeof contextWords>): Promise<string | null> {
    let actions: PersonActions | null = null;
    try { actions = await this.ports.scopeActions?.(work) ?? null; } catch { return null; }
    if (!actions) return null;
    const offered = await actions.discover().catch(() => [] as ActionView[]);
    const read = async (kind: string, id: string): Promise<ActionSubjectContext | null> => {
      const outcome = await this.readSubjectFromViews(actions!, offered, kind, id);
      return outcome === "missing" ? null : outcome;
    };
    const found = await read(object.kind, object.id);
    if (isExternalSessionObject(object)) return formatExternalSessionObjectBackground(found, words);
    const context = found && belongsElsewhere(workPartition(work), found) ? null : found;
    if (!context) {
      const moved = await whereNow(work, actions, object);
      return moved ? words.text("movedBackground", { title: moved.title, place: words.destination(moved.to) }) : null;
    }
    const attached = (await Promise.all((context.attached_to ?? []).map(async item => (await read(item.kind, item.id))?.title ?? item.id)));
    const others = (await this.link.related(identity(work).project_id, { kind: object.kind, id: object.id })).filter(row => row.work_id !== work.work_id);
    const claimed = object.version === undefined ? null : String(object.version);
    const list = new Intl.ListFormat(words.language);
    const related = others.map(row => words.text("relatedWork", { title: row.title, relation: words.text(row.relation), state: row.state }));
    return [words.text("objectVersion", { title: context.title, kind: object.kind, id: object.id, revision: context.revision,
      pageVersion: claimed && claimed !== context.revision ? words.text("pageVersion", { revision: claimed }) : "" }),
      attached.length ? words.text("attachedTo", { items: list.format(attached) }) : "",
      related.length ? words.text("relatedWorks", { items: list.format(related) }) : "",
      words.text(context.truncated ? "objectExcerpt" : "objectContent", { content: context.content })].filter(Boolean).join("\n");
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
    const out: AssistantMaterial[] = [];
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
      const source = material.source?.title ?? material.source?.plugin_id ?? words.text("searchSource");
      const text = isExternalSessionObject(subject) ? formatExternalSessionReferenceText(context, material.text, words)
        : context ? words.text(context.truncated ? "referenceExcerpt" : "referenceContent", { source, revision: context.revision, content: context.content })
        : words.text("referenceSnippet", { source, snippet: material.text ?? words.text("noSnippet") });
      out.push({ ...material, title: opened.title || material.title, object: { kind: subject.kind, id: subject.id, version: context?.revision ?? opened.revision, title: opened.title || material.title }, text });
    }
    return out;
  }
}
