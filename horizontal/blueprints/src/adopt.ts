import { randomUUID } from "node:crypto";
import { ACTION_ERROR_TEXT_KEYS, ActionError, isPlatformTextKey, isSharedRefusalTextKey, platformErrorKind, requireSynchronous, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlueprintProposal } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { EffectiveSetting } from "@molis-ai/molis-work-contracts/platform/settings";
import { blueprintsErrors, type BlueprintAdoptionApplyInput, type BlueprintAdoptionApplyResult, type BlueprintAdoptionPreviewInput,
  type BlueprintAdoptionPreviewResult, type BlueprintAdoptionReadResult, type BlueprintAdoptionUndoInput, type BlueprintAdoptionUndoResult,
  type BlueprintApplyStep, type BlueprintOwnerReceipt, type BlueprintPreviewPart, type BlueprintStepError, type UndoResult, type UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import { canonicalJsonText, inspectBlueprint } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { connectionOwner, contentOwner, PART_ORDER, pluginOwner, roleOwner, sameThing, skillOwner, type AdoptionAccess, type OwnerWrite, type PartOwner, type PartScope,
  type PendingOwnerStatus, type PlannedPart, type StepPlan } from "./owners.js";
import { settingOwner } from "./settings-owner.js";
import type { AdoptionStore, SceneSnapshot, StepRecord } from "./store.js";

type Kind = BlueprintProposal["kind"];
type Operation = UndoResult["operation"];
type RecordView = ReturnType<AdoptionStore["load"]>;
type Guard = ActionExecutionContext;
type AccessFor = (project: string | null) => Promise<AdoptionAccess>;
export type AdoptionProgress = { preview_id: string; adoption_id: string; project_id: string | null } & (
  { kind: "accepted" | "target_created" } | { kind: "apply"; step: BlueprintApplyStep } | { kind: "undo"; undo: Pick<UndoResult, "request_id" | "operation">; step: UndoStep }
);

export function assertCurrent(caller: Guard): void {
  requireSynchronous(caller.assert_authority_current?.(), "Adoption authority check must be synchronous");
  caller.signal?.throwIfAborted();
}
async function beforeWrite(caller: Guard): Promise<void> {
  await caller.beforeEffect();
  assertCurrent(caller);
}

/** The one table of owners: a kind of part is planned, written, read back and undone by its entry, and by nothing else. */
const OWNERS: { readonly [K in Kind]: (scope: PartScope, caller: Guard) => unknown } = {
  plugin: pluginOwner, connection: connectionOwner, skill: skillOwner, role: roleOwner,
  content: (scope, caller) => contentOwner(scope, () => assertCurrent(caller)),
  setting: (scope, caller) => settingOwner(scope, () => assertCurrent(caller)),
};
/** A step's plan was made by the same entry, so each owner only ever sees its own plans. */
export const ownerOf = async (kind: Kind, scope: PartScope, caller: Guard) => await OWNERS[kind](scope, caller) as PartOwner;

export function scopeOf(access: AdoptionAccess, preview: Pick<BlueprintAdoptionPreviewResult, "source" | "target">, rest: Partial<Pick<PartScope, "unmade" | "opening" | "choices">> = {}): PartScope {
  return { access, personal: preview.target.kind === "personal", unmade: false, opening: new Set(), choices: new Map(), ...rest,
    origin: part_id => ({ source: preview.source, part_id }) };
}

export async function previewScene(store: AdoptionStore, access: AdoptionAccess, caller: Guard, input: BlueprintAdoptionPreviewInput, scene: SceneSnapshot): Promise<BlueprintAdoptionPreviewResult> {
  if (input.upgrade_of) throw blueprintsErrors.part_unsupported("Blueprint package upgrades are not available", { key: "workbench.blueprints.error.upgrade-not-available" });
  if (input.target.kind === "current_project" && !caller.project_id) throw blueprintsErrors.part_unsupported("Missing target project", { key: "workbench.blueprints.error.target-project-required" });
  if (canonicalJsonText(scene.source) !== canonicalJsonText(input.source)) throw blueprintsErrors.step_conflict("Blueprint draft revision changed", { key: "workbench.blueprints.error.draft-changed" });
  const { blueprint } = scene;
  if (inspectBlueprint(blueprint, { source: "draft" }).length) throw blueprintsErrors.part_unsupported("Blueprint draft failed validation", { key: "workbench.blueprints.error.draft-invalid" });
  const all = new Set(blueprint.parts.map(part => part.part_id)), selected = new Set(input.part_ids);
  const changes = new Map(input.changes?.map(change => [change.part_id, change]));
  if (changes.size !== (input.changes?.length ?? 0) || selected.size !== input.part_ids.length
    || input.part_ids.some(id => !all.has(id)) || [...changes.keys()].some(id => !selected.has(id))) {
    throw blueprintsErrors.part_unsupported("Duplicate or missing blueprint part", { key: "workbench.blueprints.error.invalid-part-selection" });
  }
  const edited = blueprint.parts.map(part => {
    const next = changes.get(part.part_id)?.proposal;
    if (!next) return part;
    if (next.kind !== part.proposal.kind || next.kind === "setting" && part.proposal.kind === "setting" && next.key !== part.proposal.key) {
      throw blueprintsErrors.part_unsupported("Proposal changes the original target", { key: "workbench.blueprints.error.change-target-mismatch" });
    }
    return { ...part, proposal: next };
  });
  if (changes.size && inspectBlueprint({ ...blueprint, parts: edited }, { source: "draft" }).length) {
    throw blueprintsErrors.part_unsupported("Edited blueprint failed validation", { key: "workbench.blueprints.error.draft-invalid" });
  }
  const parts = edited.filter(part => selected.has(part.part_id));
  const installed = access.installedPlugins();
  const scope = scopeOf(access, input, {
    unmade: input.target.kind === "new_project",
    opening: new Set(input.target.kind === "personal" ? [] : parts.flatMap(({ proposal }) => proposal.kind === "plugin" && installed.get(proposal.plugin_uuid)?.switched_off === false ? [proposal.plugin_uuid] : [])),
    choices: new Map([...changes.values()].flatMap(({ part_id, action }) => action ? [[part_id, action] as const] : [])),
  });
  const planned = new Map<string, PlannedPart>(), plans = new Map<string, StepPlan>();
  for (const kind of PART_ORDER) {
    const own = parts.filter(part => part.proposal.kind === kind);
    if (!own.length) continue;
    const owner = await ownerOf(kind, scope, caller);
    for (const [id, part] of await owner.plan(own)) {
      planned.set(id, part);
      if (owner.reviewed && part.plan) plans.set(id, part.plan);
    }
  }
  const projected = parts.map(({ part_id, layer, proposal }): BlueprintPreviewPart => {
    const { plan: _plan, ...part } = planned.get(part_id)!, change = changes.get(part_id), candidates = part.candidates ?? [];
    if (change?.selection || change?.action && !candidates.some(({ action }) => canonicalJsonText(action) === canonicalJsonText(change.action))) {
      throw blueprintsErrors.part_unsupported("Setting owner not in preview", { key: "workbench.blueprints.error.owner-not-in-preview" });
    }
    return { ...part, part_id, layer, proposal, candidates, consequences: part.consequences ?? [],
      affected_step_ids: blueprint.steps.filter(step => step.part_ids.includes(part_id)).map(step => step.step_id) };
  });
  const preview = { preview_id: randomUUID(), source: scene.source, target: input.target, locale: scene.locale, parts: projected };
  await beforeWrite(caller);
  store.savePreview(caller, preview, blueprint.title, plans);
  return previewForReader(preview);
}

/** Only the response carries the explanation. The saved preview keeps the reason code. */
export function previewForReader(preview: BlueprintAdoptionPreviewResult): BlueprintAdoptionPreviewResult {
  for (const part of preview.parts) for (const candidate of part.candidates) {
    if (candidate.kind === "owner" && candidate.current.state === "unavailable") {
      candidate.current.reason = tryUiText("workbench.blueprints.error.setting-temporarily-unreadable") ?? candidate.current.reason;
    }
  }
  return preview;
}

function identity({ row, preview }: RecordView): Omit<BlueprintAdoptionApplyResult, "steps"> {
  if (!row.adoption_id) throw blueprintsErrors.step_conflict("Preview has not been applied", { key: "workbench.blueprints.error.preview-not-adopted" });
  const target = row.project_id ? { kind: "project" as const, project_id: row.project_id } : { kind: "personal" as const };
  return { adoption_id: row.adoption_id, target, locale: preview.locale, source: preview.source };
}

/** The refusal in its owner's words, or nothing when the outcome is not known. The step contract requires a diagnostic token: the code, never the owner's raw message. */
function knownFailure(error: unknown, plan: StepPlan, owner: PartOwner): BlueprintStepError | undefined {
  if (!(error instanceof ActionError) || !["invalid", "conflict", "forbidden", "not_found"].includes(error.kind ?? platformErrorKind(error.code) ?? "")) return undefined;
  const diagnostic = { code: error.code, message: error.code }, key = error.text_key?.trim();
  if (!key) {
    const kind = platformErrorKind(error.code);
    return kind ? { ...diagnostic, text_key: ACTION_ERROR_TEXT_KEYS[kind] } : diagnostic;
  }
  const textOwner = isSharedRefusalTextKey(key) || !owner.textOwner ? "workbench" : owner.textOwner(plan);
  if (!textOwner || (textOwner !== "workbench" && isPlatformTextKey(key))) return diagnostic;
  return { ...diagnostic, text_key: key, ...(textOwner !== "workbench" ? { text_owner: textOwner } : {}), ...(error.text_args ? { text_args: { ...error.text_args } } : {}) };
}

function withOwnerStatus<Step extends BlueprintApplyStep | UndoStep>(step: Step, current: PendingOwnerStatus): Step {
  return step.state === "pending_verification" && current ? { ...step, current } : step;
}
const receiptOf = (step: BlueprintApplyStep): BlueprintOwnerReceipt | undefined => step.state === "applied" && "receipt" in step ? step.receipt : undefined;
/** Not done yet, or stopped by an owner that was away: asked again on every run. The rest of what was skipped stays skipped. */
const settled = ({ apply }: StepRecord) => apply.state === "applied" || apply.state === "skipped" && apply.reason !== "owner_unavailable";

/** Where several owners take the same content, the preview the person confirmed names the one they picked. */
const chosenOwners = ({ parts }: BlueprintAdoptionPreviewResult): PartScope["choices"] => new Map(parts.flatMap(({ part_id, proposal, candidates: [only, ...more] }) =>
  proposal.kind === "content" && only?.kind === "owner" && !more.length ? [[part_id, only.action] as const] : []));

/** One adoption's steps by kind, in the order they are adopted, each with its owner once someone asks for it. */
class Run {
  private readonly owners = new Map<Kind, Promise<PartOwner>>();
  private readonly proposals: ReadonlyMap<string, BlueprintPreviewPart>;
  /** Plugins opened in this very call. What this call may reach was settled when it began, so their own actions may not be in it yet. */
  opened: ReadonlySet<string> = new Set();
  constructor(readonly record: RecordView, private access: AdoptionAccess, private readonly caller: Guard) {
    this.proposals = new Map(record.preview.parts.map(part => [part.part_id, part]));
  }
  part = (step: StepRecord): BlueprintPreviewPart => this.proposals.get(step.part_id)!;
  steps = (kind: Kind): StepRecord[] => this.record.steps.filter(step => this.part(step).proposal.kind === kind);
  owner(kind: Kind): Promise<PartOwner> {
    if (!this.owners.has(kind)) this.owners.set(kind, ownerOf(kind, scopeOf(this.access, this.record.preview, { choices: chosenOwners(this.record.preview), opening: this.opened }), this.caller));
    return this.owners.get(kind)!;
  }
  /** What a plugin just opened brings is only in a directory read after it opened. */
  reread(access: AdoptionAccess, opened: ReadonlySet<string>): void { this.access = access; this.opened = opened; this.owners.clear(); }
  async status(step: StepRecord): Promise<PendingOwnerStatus> {
    return step.plan ? (await this.owner(step.plan.kind)).problem?.(step.plan) : undefined;
  }
}

export class AdoptionExecution {
  constructor(private readonly store: AdoptionStore, private readonly notify: (actor: string, progress: AdoptionProgress) => void) {}

  private async change(scope: Guard, record: RecordView, step: StepRecord, next: BlueprintApplyStep | UndoStep, operation: "apply" | "undo", current?: PendingOwnerStatus) {
    await beforeWrite(scope);
    if (!this.store.writeStep(record.row.preview_id, step, next, operation)) {
      throw blueprintsErrors.step_conflict("Adoption progress changed", { key: "workbench.blueprints.error.adoption-progress-changed" });
    }
    step.revision++;
    const meta = { preview_id: record.row.preview_id, project_id: record.row.project_id, adoption_id: record.row.adoption_id! };
    const progress = withOwnerStatus(next, current);
    this.notify(scope.actor_id, operation === "apply" ? { ...meta, kind: operation, step: progress as BlueprintApplyStep }
      : { ...meta, kind: operation, undo: { operation: record.row.undo_operation!, request_id: record.row.undo_request! }, step: progress as UndoStep });
  }

  async apply(caller: Guard, input: BlueprintAdoptionApplyInput, accessFor: AccessFor, ensureProject: (id: string, name: string) => Promise<void>): Promise<BlueprintAdoptionApplyResult> {
    const preview = this.store.load(caller, "preview_id", input.preview_id).preview;
    const selected = new Set(input.part_ids);
    if (selected.size !== input.part_ids.length || input.part_ids.some(id => !preview.parts.some(part => part.part_id === id))) {
      throw blueprintsErrors.part_unsupported("Selection includes an unpreviewed part", { key: "workbench.blueprints.error.part-not-previewed" });
    }
    await beforeWrite(caller);
    const adoptionId = this.store.start(caller, preview, input.part_ids, input.request_id);
    const record = this.store.load(caller, "adoption_id", adoptionId), project = record.row.project_id;
    if (record.row.undo_request) throw blueprintsErrors.step_conflict("Adoption undo already started", { key: "workbench.blueprints.error.undo-already-started" });
    this.notify(caller.actor_id, { kind: "accepted", preview_id: input.preview_id, project_id: project, adoption_id: adoptionId });
    if (preview.target.kind === "new_project") {
      await beforeWrite(caller);
      if (caller.project_id !== project) {
        await ensureProject(project!, preview.target.display_name);
        assertCurrent(caller);
        this.notify(caller.actor_id, { kind: "target_created", preview_id: input.preview_id, project_id: project, adoption_id: adoptionId });
        // The workbench resumes in the new project with its own user grants.
        return { ...identity(record), steps: record.steps.map(step => step.apply) };
      }
    }
    const run = new Run(record, await accessFor(project), caller);
    for (const kind of PART_ORDER) {
      const steps = run.steps(kind);
      if (!steps.some(step => !settled(step))) continue;
      const wrote = await this.applyKind(caller, run, await run.owner(kind), steps, selected);
      if (kind === "plugin" && wrote) run.reread(await accessFor(project), new Set(steps.flatMap(({ plan }) => plan?.kind === "plugin" && !plan.put_away ? [plan.plugin_uuid] : [])));
    }
    const finished = this.store.load(caller, "adoption_id", adoptionId);
    const steps = await Promise.all(finished.steps.map(async step => withOwnerStatus(step.apply, await run.status(step))));
    assertCurrent(caller);
    return { ...identity(finished), steps };
  }

  /** Every part of one kind: checkpoint, write, read back, record. Returns whether an owner was written. */
  private async applyKind(caller: Guard, run: Run, owner: PartOwner, steps: readonly StepRecord[], selected: ReadonlySet<string>): Promise<boolean> {
    const { record } = run, adoptionId = record.row.adoption_id!;
    const save = (step: StepRecord, next: BlueprintApplyStep, status?: PendingOwnerStatus) => this.change(caller, record, step, next, "apply", status);
    await owner.begin?.(steps);
    const wanted = (step: StepRecord) => selected.has(step.part_id) && run.part(step).decision !== "skip";
    // Only a plan the person reviewed, or one already being written, is kept; anything else is planned on what is there now.
    const stale = (step: StepRecord) => !step.plan || !owner.reviewed && step.apply.state !== "pending_verification";
    const unplanned = steps.filter(step => !settled(step) && stale(step) && wanted(step));
    const planned = unplanned.length ? await owner.plan(unplanned.map(run.part)) : new Map<string, PlannedPart>();
    const check: { step: StepRecord; plan: StepPlan; done?: OwnerWrite }[] = [];
    for (const step of steps) {
      assertCurrent(caller);
      if (settled(step)) continue;
      const { part_id } = step, part = run.part(step), now = planned.get(part_id) ?? part;
      if (!selected.has(part_id)) { await save(step, { part_id, state: "skipped", reason: "not_selected" }); continue; }
      if (part.decision === "skip") { await save(step, { part_id, state: "skipped", reason: part.reason }); continue; }
      if (now.decision === "skip") { await save(step, { part_id, state: "skipped", reason: now.reason }); continue; }
      if (planned.has(part_id)) step.plan = planned.get(part_id)!.plan ?? null;
      const { plan } = step;
      // The plugin opened just now, and this call was given nothing of it: the same request, made again, finds it there.
      if (!plan && run.opened.size && (now.decision === "create" || now.decision === "update")) continue;
      if (!plan) {
        // Nothing to write: an account is there or it is not, or several owners would take the content and the person has not picked one.
        await save(step, now.decision === "reuse" ? { part_id, state: "applied", outcome: "reused" }
          : now.decision === "needs_connection" && part.proposal.kind === "connection" ? { part_id, state: "needs_connection", category: part.proposal.category }
            : { part_id, state: "skipped", reason: "owner_unavailable" });
        continue;
      }
      const away = owner.problem?.(plan);
      if (away) { await save(step, step.apply.state === "pending_verification" ? step.apply : { part_id, state: "skipped", reason: "owner_unavailable" }, away); continue; }
      if (now.decision === "reuse") { check.push({ step, plan }); continue; }
      const request_id = `${adoptionId}:${part_id}`, pending = { part_id, state: "pending_verification" as const, request_id };
      let writing = step.apply.state === "pending_verification";
      try {
        if (writing && owner.resumable?.(plan) === false) continue;
        if (!writing) { owner.prepare?.(plan); await save(step, pending); }
        writing = true;
        const done = await owner.write(plan, request_id);
        if (done) check.push({ step, plan, done });
      } catch (error) {
        assertCurrent(caller);
        const failure = knownFailure(error, plan, owner);
        await save(step, failure ? { part_id, state: "failed", error: failure } : writing ? pending : { part_id, state: "failed",
          error: { code: "blueprints.dependency_unmet", message: "blueprints.dependency_unmet", text_key: "common.error.setting-unreadable" } });
      }
    }
    if (!check.length) return false;
    const observed = await owner.observe(check.map(({ plan }) => plan));
    for (const { step, plan, done } of check) {
      const { part_id } = step, current = observed(plan);
      if (!done) {
        const lost = owner.lost(plan, current);
        await save(step, lost ? { part_id, state: "skipped", reason: lost } : { part_id, state: "applied", outcome: "reused" });
      } else if (current !== undefined) {
        // An adopted part counts once its owner has shown it back; until then the step stays unsettled.
        const since = owner.since(plan, current, done.receipt);
        await save(step, { part_id, state: "applied", outcome: done.outcome, receipt: done.receipt, ...(since && { current: since }) });
      }
    }
    return check.some(({ done }) => done);
  }

  async read(caller: Guard, id: string, accessFor: AccessFor): Promise<BlueprintAdoptionReadResult> {
    const record = this.store.load(caller, "adoption_id", id), run = new Run(record, await accessFor(record.row.project_id), caller);
    const steps = new Map<string, BlueprintApplyStep>(), undone: UndoStep[] = [];
    for (const kind of PART_ORDER) {
      const own = run.steps(kind), live = own.filter(step => step.plan && step.apply.state === "applied");
      const owner = live.length ? await run.owner(kind) : undefined;
      const reachable = live.filter(step => !owner?.problem?.(step.plan!));
      const observed = owner && reachable.length ? await owner.observe(reachable.map(step => step.plan!)) : undefined;
      for (const step of own) {
        if (!live.includes(step) || step.apply.state !== "applied") { steps.set(step.part_id, withOwnerStatus(step.apply, await run.status(step))); continue; }
        const { current: _then, ...original } = step.apply;
        const since = owner!.since(step.plan!, reachable.includes(step) ? observed?.(step.plan!) : undefined, receiptOf(step.apply));
        steps.set(step.part_id, { ...original, ...(since && { current: since }) });
      }
    }
    for (const step of record.steps) if (step.undo) undone.push(withOwnerStatus(step.undo, await run.status(step)));
    assertCurrent(caller);
    const { undo_operation: operation, undo_request: request_id } = record.row;
    return { ...identity(record), apply_steps: record.steps.map(step => steps.get(step.part_id)!), latest_undo: operation && request_id ? { operation, request_id, steps: undone } : null };
  }

  async undo<Op extends Operation>(caller: Guard, input: BlueprintAdoptionUndoInput, op: Op, accessFor: AccessFor): Promise<BlueprintAdoptionUndoResult<Op>> {
    const record = this.store.load(caller, "adoption_id", input.adoption_id), run = new Run(record, await accessFor(record.row.project_id), caller);
    const away = new Map<StepRecord, PendingOwnerStatus>();
    for (const step of record.steps) away.set(step, await run.status(step));
    await beforeWrite(caller);
    if (!record.row.undo_request && record.steps.some(step => step.apply.state === "pending_verification" && step.plan && !away.get(step))) {
      throw blueprintsErrors.step_conflict("Unverified step blocks undo", { key: "workbench.blueprints.error.pending-verification-before-undo" });
    }
    this.store.startUndo(caller, input.adoption_id, op, input.request_id);
    record.row.undo_operation = op;
    record.row.undo_request = input.request_id;
    const results = new Map<string, UndoStep>();
    for (const kind of [...PART_ORDER].reverse()) for (const step of run.steps(kind)) {
      assertCurrent(caller);
      results.set(step.part_id, await this.undoStep(caller, run, step, away.get(step)));
    }
    return { adoption_id: input.adoption_id, undo: { operation: op, request_id: input.request_id, steps: record.steps.map(step => results.get(step.part_id)!) } };
  }

  private async undoStep(caller: Guard, run: Run, step: StepRecord, away: PendingOwnerStatus): Promise<UndoStep> {
    const { record } = run, { plan, apply, part_id, undo } = step, adoption_id = record.row.adoption_id!;
    if (undo?.state === "restored" || undo?.state === "detached"
      || undo?.state === "skipped" && (undo.reason === "shared" || undo.reason === "no_revert" || apply.state === "pending_verification" && undo.reason === "revision_changed")) return undo;
    const receipt = receiptOf(apply);
    const save = async (next: UndoStep) => { await this.change(caller, record, step, next, "undo", away); return withOwnerStatus(next, away); };
    // Only linked, never written: dropping the link is the whole undo.
    if (!plan || apply.state !== "pending_verification" && !receipt) return save({ part_id, state: "detached" });
    if (away) return save(undo?.state === "pending_verification" ? undo : apply.state === "pending_verification" ? apply : { part_id, state: "skipped", reason: "owner_unavailable" });
    const owner = await run.owner(plan.kind), pending = { part_id, state: "pending_verification" as const, request_id: `${adoption_id}:undo:${part_id}` };
    let writing = undo?.state === "pending_verification" && undo.request_id === pending.request_id;
    try {
      return await save(await owner.undo({ plan, step, adoption_id, receipt,
        shared: (current, of) => plan.kind === "setting"
          ? this.store.sharedSetting(caller.actor_id, record.row.project_id, record.row.preview_id, plan, current as Extract<EffectiveSetting, { state: "ok" }>)
          : this.store.sharedPart(caller.actor_id, record.row.project_id, record.row.preview_id, of ?? plan, sameThing),
        checkpoint: async () => { if (!writing) await this.change(caller, record, step, pending, "undo"); writing = true; } }));
    } catch (error) {
      assertCurrent(caller);
      const failure = knownFailure(error, plan, owner);
      return save(failure ? { part_id, state: "failed", error: failure } : writing ? pending : { part_id, state: "skipped", reason: "owner_unavailable" });
    }
  }
}
