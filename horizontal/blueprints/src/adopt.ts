import { randomUUID } from "node:crypto";
import { ACTION_ERROR_TEXT_KEYS, ActionError, isPlatformTextKey, isSharedRefusalTextKey, platformErrorKind, requireSynchronous, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlueprintPart } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { EffectiveSetting, SettingsWriteInput } from "@molis-ai/molis-work-contracts/platform/settings";
import { blueprintsErrors, type BlueprintAdoptionApplyInput, type BlueprintAdoptionApplyResult, type BlueprintAdoptionPreviewInput,
  type BlueprintAdoptionPreviewResult, type BlueprintAdoptionReadResult, type BlueprintAdoptionUndoInput, type BlueprintAdoptionUndoResult,
  type BlueprintApplyStep, type BlueprintCurrentValue, type BlueprintDraftResult, type BlueprintOwnerReceipt, type BlueprintPreviewPart,
  type BlueprintStepError, type UndoResult, type UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import { assertJsonMatches, canonicalJsonText, inspectBlueprint } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AdoptionStore, DiscoveredSetting, ObservedSetting, SettingBinding, SettingPlan, StepRecord } from "./store.js";

export interface SettingsAccess {
  discover(): Promise<readonly DiscoveredSetting[]>;
  read(binding: SettingBinding, keys: string[]): Promise<EffectiveSetting[]>;
  write(binding: SettingBinding, input: SettingsWriteInput): Promise<EffectiveSetting>;
}

type Operation = UndoResult["operation"];
type RecordView = ReturnType<AdoptionStore["load"]>;
type Guard = ActionExecutionContext;
type PendingOwnerStatus = Extract<BlueprintApplyStep, { state: "pending_verification" }>["current"];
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

function sameBinding(left: SettingBinding, right: SettingBinding): boolean {
  return canonicalJsonText(left) === canonicalJsonText(right);
}

function previousValue(current: Extract<EffectiveSetting, { state: "ok" }>, layer: BlueprintPart["layer"]): SettingsWriteInput["change"] | undefined {
  if (current.layers) return Object.hasOwn(current.layers, layer) ? { set: current.layers[layer]! } : { inherit: true };
  // With no individual layers a merged effective value cannot restore the original override.
  if (current.source === "provider_default" || layer === "project" && current.source === "personal") return { inherit: true };
  return undefined;
}

/** A key is unique in the target scope. Never attribute a partial or ambiguous reply to an owner. */
async function readOwnerValues(access: SettingsAccess, wanted: readonly Pick<SettingPlan, "binding" | "key">[], caller: ActionExecutionContext) {
  const groups = new Map<string, { binding: SettingBinding; keys: Set<string> }>();
  for (const { binding, key } of wanted) {
    const id = canonicalJsonText(binding, "null");
    let group = groups.get(id);
    if (!group) groups.set(id, group = { binding, keys: new Set() });
    group.keys.add(key);
  }
  const results = await Promise.all(Array.from(groups.values(), async ({ binding, keys }) => {
    try {
      const values = await access.read(binding, [...keys]);
      if (values.length === keys.size && new Set(values.map(v => v.key)).size === keys.size && values.every(v => keys.has(v.key))) return values;
    } catch {
      assertCurrent(caller);
    }
    return [];
  }));
  return new Map(results.flat().map(value => [value.key, value]));
}

async function readCandidates(access: SettingsAccess, wanted: ReadonlySet<string>, caller: ActionExecutionContext) {
  const declared = (await access.discover()).filter(item => wanted.has(item.entry.key));
  if (new Set(declared.map(item => item.entry.key)).size !== declared.length) {
    throw blueprintsErrors.step_conflict("Multiple providers declare the same setting", {
      key: "workbench.blueprints.error.duplicate-setting-provider",
    });
  }
  const values = await readOwnerValues(access, declared.filter(item => !item.unavailable).map(({ entry, binding }) => ({ key: entry.key, binding })), caller);
  return new Map<string, ObservedSetting>(declared.map(item => [item.entry.key, { ...item, current: values.get(item.entry.key) }]));
}

function currentValue(current: EffectiveSetting | undefined): BlueprintCurrentValue {
  if (!current || current.state === "unavailable") {
    return {
      state: "unavailable",
      reason: "actions.unavailable",
    };
  }
  return { state: "present", value: current.value, revision: current.revision, origin: null, setting_source: current.source, ...(current.value_unavailable && { value_unavailable: current.value_unavailable }) };
}

export async function previewSettings(store: AdoptionStore, access: SettingsAccess, caller: ActionExecutionContext,
  input: BlueprintAdoptionPreviewInput, draft: BlueprintDraftResult["draft"]): Promise<BlueprintAdoptionPreviewResult> {
  if (input.upgrade_of || input.source.kind !== "draft") {
    throw blueprintsErrors.part_unsupported("Blueprint package upgrades are not available", {
      key: "workbench.blueprints.error.upgrade-not-available",
    });
  }
  if (input.target.kind === "current_project" && !caller.project_id) {
    throw blueprintsErrors.part_unsupported("Missing target project", {
      key: "workbench.blueprints.error.target-project-required",
    });
  }
  if (draft.source.revision !== input.source.revision) {
    throw blueprintsErrors.step_conflict("Blueprint draft revision changed", {
      key: "workbench.blueprints.error.draft-changed",
    });
  }
  const problems = inspectBlueprint(draft.blueprint, { source: "draft" });
  if (problems.length) throw blueprintsErrors.part_unsupported("Blueprint draft failed validation", { key: "workbench.blueprints.error.draft-invalid" });
  const all = new Map(draft.blueprint.parts.map(part => [part.part_id, part]));
  const changes = new Map(input.changes?.map(change => [change.part_id, change]));
  const selected = new Set(input.part_ids);
  if (changes.size !== (input.changes?.length ?? 0) || selected.size !== input.part_ids.length
    || input.part_ids.some(id => !all.has(id)) || [...changes.keys()].some(id => !selected.has(id))) {
    throw blueprintsErrors.part_unsupported("Duplicate or missing blueprint part", {
      key: "workbench.blueprints.error.invalid-part-selection",
    });
  }
  const edited = draft.blueprint.parts.map(part => {
    const next = changes.get(part.part_id)?.proposal;
    if (!next) return part;
    if (next.kind !== part.proposal.kind || next.kind === "setting" && part.proposal.kind === "setting" && next.key !== part.proposal.key) {
      throw blueprintsErrors.part_unsupported("Proposal changes the original target", {
        key: "workbench.blueprints.error.change-target-mismatch",
      });
    }
    return { ...part, proposal: next };
  });
  if (changes.size) {
    const [problem] = inspectBlueprint({ ...draft.blueprint, parts: edited }, { source: "draft" });
    if (problem) throw blueprintsErrors.part_unsupported("Edited blueprint failed validation", { key: "workbench.blueprints.error.draft-invalid" });
  }
  const parts = edited.filter(part => selected.has(part.part_id));
  const found = await readCandidates(access, new Set(parts.flatMap(part => part.proposal.kind === "setting" ? [part.proposal.key] : [])), caller);
  const plans = new Map<string, SettingPlan>();
  const projected = parts.map((part): BlueprintPreviewPart => {
    const { part_id, layer, proposal } = part;
    const result = { part_id, layer, proposal, candidates: [], consequences: [],
      affected_step_ids: draft.blueprint.steps.filter(step => step.part_ids.includes(part_id)).map(step => step.step_id) };
    const change = changes.get(part_id), owner = proposal.kind === "setting" ? found.get(proposal.key) : undefined;
    if (change?.selection || change?.action && (!owner || canonicalJsonText(change.action) !== canonicalJsonText(owner.binding.write))) {
      throw blueprintsErrors.part_unsupported("Setting owner not in preview", {
        key: "workbench.blueprints.error.owner-not-in-preview",
      });
    }
    if (!owner || proposal.kind !== "setting") return { ...result, decision: "skip", reason: proposal.kind === "setting" ? "undeclared" : "unsupported" };
    const { current, binding, entry } = owner;
    const title = "literal" in entry.title ? entry.title : { ...entry.title, owner: owner.text_owner };
    const summary = entry.summary && ("literal" in entry.summary ? entry.summary : { ...entry.summary, owner: owner.text_owner });
    const details = { ...result, title, ...(entry.device_only && { device_only: entry.device_only }), ...(summary && { summary }), candidates: [{ kind: "owner" as const, action: binding.write, subject: { kind: "setting", id: entry.key }, current: currentValue(current) }],
      consequences: entry.consequence ?? [] };
    if (!entry.layers.includes(layer) || input.target.kind === "personal" && layer === "project") return { ...details, decision: "skip", reason: "scope_mismatch" };
    if (!current || current.state === "unavailable") return { ...details, decision: "skip", reason: owner.unavailable_reason ?? "owner_unavailable" };
    const previous = previousValue(current, layer);
    if (!previous) return { ...details, decision: "skip", reason: "owner_unavailable" };
    try {
      assertJsonMatches(entry.schema, proposal.value, () => { throw blueprintsErrors.part_unsupported("Proposal does not match the setting schema", { key: "common.error.invalid" }); });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "blueprints.part_unsupported") {
        const type = "type" in entry.schema ? entry.schema.type : undefined;
        return { ...details, decision: "skip", reason: "invalid_proposal", correction_type: type === "boolean" || type === "string" ? type : "json" };
      }
      throw error;
    }
    const reuse = "set" in previous && canonicalJsonText(previous.set) === canonicalJsonText(proposal.value);
    if (reuse && current.value_unavailable) return { ...details, decision: "skip", reason: "value_unavailable" };
    plans.set(part_id, {
      binding, key: entry.key, layer, change: { set: proposal.value }, previous, expected_revision: current.revision,
      ...(!entry.layers.includes("project") && { personal_only: true as const }),
      ...(current.layer_revisions?.[layer] !== undefined && { original_layer_revision: current.layer_revisions[layer] }),
    });
    return { ...details, decision: reuse ? "reuse" : "update" };
  });
  const preview = { preview_id: randomUUID(), source: draft.source,
    target: input.target, locale: draft.locale, parts: projected };
  await beforeWrite(caller);
  store.savePreview(caller, preview, draft.blueprint.title, plans);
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
  if (!row.adoption_id) {
    throw blueprintsErrors.step_conflict("Preview has not been applied", {
      key: "workbench.blueprints.error.preview-not-adopted",
    });
  }
  const target = row.project_id ? { kind: "project" as const, project_id: row.project_id } : { kind: "personal" as const };
  return { adoption_id: row.adoption_id, target, locale: preview.locale, source: preview.source };
}
function ownerReceipt(plan: SettingPlan, value: EffectiveSetting): BlueprintOwnerReceipt {
  return { action: plan.binding.write, subject: { kind: "setting", id: plan.key }, revision: value.revision };
}
function sameObservedLayer(plan: SettingPlan, fullRevision: string | number, current: EffectiveSetting, layerRevision?: string): boolean {
  const now = current.state === "ok" ? current.layer_revisions?.[plan.layer] : undefined;
  return now !== undefined && layerRevision !== undefined ? now === layerRevision : current.revision === fullRevision;
}
function verifiedStep(part_id: string, plan: SettingPlan, current?: EffectiveSetting, receipt?: BlueprintOwnerReceipt): BlueprintApplyStep | undefined {
  if (receipt) {
    if (!current) return undefined;
    const observed = !sameObservedLayer(plan, receipt.revision, current, plan.applied_layer_revision) ? "changed" : current.state === "unavailable" || current.value_unavailable ? "owner_unavailable" : undefined;
    return { part_id, state: "applied", outcome: "modified", receipt, ...(observed && { current: observed }) };
  }
  if (current?.state !== "ok" || current.value_unavailable) return { part_id, state: "skipped", reason: "owner_unavailable" };
  const value = previousValue(current, plan.layer);
  if (!value || canonicalJsonText(value) !== canonicalJsonText(plan.change)) return { part_id, state: "skipped", reason: "revision_changed" };
  const observed = current.layer_revisions?.[plan.layer];
  if (observed !== undefined) plan.applied_layer_revision = observed;
  return { part_id, state: "applied", outcome: "reused" };
}
function stepErrorOf(error: ActionError, plan: SettingPlan, owners: readonly DiscoveredSetting[]): BlueprintStepError {
  // The step contract requires a diagnostic token. Keep the code, never the provider’s raw message.
  const diagnostic = { code: error.code, message: error.code };
  const key = error.text_key?.trim();
  if (!key) {
    const kind = platformErrorKind(error.code);
    return kind ? { ...diagnostic, text_key: ACTION_ERROR_TEXT_KEYS[kind] } : diagnostic;
  }
  // Decision 97: only the setting's discovered binding identifies its dictionary. Its title can be literal.
  const owner = isSharedRefusalTextKey(key) ? "workbench"
    : owners.find(item => item.entry.key === plan.key && sameBinding(item.binding, plan.binding))?.text_owner;
  if (!owner || (owner !== "workbench" && isPlatformTextKey(key))) return diagnostic;
  return {
    ...diagnostic, text_key: key,
    ...(owner !== "workbench" ? { text_owner: owner } : {}),
    ...(error.text_args ? { text_args: { ...error.text_args } } : {}),
  };
}
function knownFailure(error: unknown, plan: SettingPlan, owners: readonly DiscoveredSetting[]): BlueprintStepError | undefined {
  if (error instanceof ActionError && ["invalid", "conflict", "forbidden", "not_found"].includes(error.kind ?? platformErrorKind(error.code) ?? "")) {
    return stepErrorOf(error, plan, owners);
  }
  return undefined;
}

function ownerProblem(owners: readonly DiscoveredSetting[], plan: SettingPlan | null): PendingOwnerStatus {
  if (!plan) return undefined;
  const original = plan.binding;
  const candidates = owners.filter(({ entry, binding }) => entry.key === plan.key
    && binding.provider_id === original.provider_id && binding.project_scoped === original.project_scoped);
  if (candidates.some(owner => !owner.unavailable && sameBinding(owner.binding, original))) return undefined;
  const replaced = original.generation !== undefined && candidates.some(({ binding }) =>
    binding.generation !== undefined && (binding.generation !== original.generation || binding.install_id !== original.install_id));
  return replaced ? "owner_replaced" : "owner_unavailable";
}

function withOwnerStatus<Step extends BlueprintApplyStep | UndoStep>(step: Step, current: PendingOwnerStatus): Step {
  return step.state === "pending_verification" && current ? { ...step, current } : step;
}

export class AdoptionExecution {
  constructor(private readonly store: AdoptionStore, private readonly notify: (actor: string, progress: AdoptionProgress) => void) {}

  private async change(scope: Guard, record: RecordView, step: StepRecord, next: BlueprintApplyStep | UndoStep, operation: "apply" | "undo", current?: PendingOwnerStatus) {
    await beforeWrite(scope);
    if (!this.store.writeStep(record.row.preview_id, step, next, operation)) {
      throw blueprintsErrors.step_conflict("Adoption progress changed", {
        key: "workbench.blueprints.error.adoption-progress-changed",
      });
    }
    step.revision++;
    const meta = { preview_id: record.row.preview_id, project_id: record.row.project_id, adoption_id: record.row.adoption_id! };
    const progress = withOwnerStatus(next, current);
    this.notify(scope.actor_id, operation === "apply" ? { ...meta, kind: operation, step: progress as BlueprintApplyStep }
      : { ...meta, kind: operation, undo: { operation: record.row.undo_operation!, request_id: record.row.undo_request! }, step: progress as UndoStep });
  }

  async apply(caller: Guard, input: BlueprintAdoptionApplyInput,
    accessFor: (project: string | null) => Promise<SettingsAccess>, ensureProject: (id: string, name: string) => Promise<void>): Promise<BlueprintAdoptionApplyResult> {
    const preview = this.store.load(caller, "preview_id", input.preview_id).preview;
    const selected = new Set(input.part_ids);
    if (selected.size !== input.part_ids.length || input.part_ids.some(id => !preview.parts.some(part => part.part_id === id))) {
      throw blueprintsErrors.part_unsupported("Selection includes an unpreviewed part", {
        key: "workbench.blueprints.error.part-not-previewed",
      });
    }
    await beforeWrite(caller);
    const adoptionId = this.store.start(caller, preview, input.part_ids, input.request_id);
    const record = this.store.load(caller, "adoption_id", adoptionId);
    if (record.row.undo_request) {
      throw blueprintsErrors.step_conflict("Adoption undo already started", {
        key: "workbench.blueprints.error.undo-already-started",
      });
    }
    this.notify(caller.actor_id, { kind: "accepted", preview_id: input.preview_id, project_id: record.row.project_id, adoption_id: adoptionId });
    if (preview.target.kind === "new_project") {
      await beforeWrite(caller);
      if (caller.project_id !== record.row.project_id) {
        await ensureProject(record.row.project_id!, preview.target.display_name);
        assertCurrent(caller);
        this.notify(caller.actor_id, { kind: "target_created", preview_id: input.preview_id, project_id: record.row.project_id, adoption_id: adoptionId });
        // The workbench resumes in the new project with its own user grants.
        return { ...identity(record), steps: record.steps.map(step => step.apply) };
      }
    }
    const access = await accessFor(record.row.project_id);
    const owners = await access.discover();
    const problem = (plan: SettingPlan | null) => ownerProblem(owners, plan);
    const recovery = await readOwnerValues(access, record.steps.flatMap(step =>
      step.apply.state === "pending_verification" && step.plan && !problem(step.plan) ? [step.plan] : []), caller);
    const toVerify: { step: StepRecord; plan: SettingPlan; receipt?: BlueprintOwnerReceipt }[] = [];
    const previousWrites = new Map<string, { plan: SettingPlan; revision: string }>();
    for (const step of record.steps) {
      assertCurrent(caller);
      if (step.apply.state === "applied") {
        if (step.plan && "receipt" in step.apply) {
          previousWrites.set(step.plan.key, { plan: step.plan, revision: String(step.apply.receipt.revision) });
        }
        continue;
      }
      if (step.apply.state === "skipped" && step.apply.reason !== "owner_unavailable") continue;
      const part = preview.parts.find(item => item.part_id === step.part_id)!;
      const base = { part_id: step.part_id }, plan = step.plan;
      const unavailable = problem(plan);
      let result: BlueprintApplyStep;
      if (!selected.has(step.part_id)) result = { ...base, state: "skipped", reason: "not_selected" };
      else if (part.decision === "skip") result = { ...base, state: "skipped", reason: part.reason };
      else if (part.proposal.kind === "content" && part.decision === "create") {
        result = step.apply.state === "pending_verification" || step.apply.state === "needs_approval" ? step.apply : { ...base, state: "skipped", reason: "owner_unavailable" };
      }
      else if (!plan) result = { ...base, state: "skipped", reason: "unsupported" };
      else if (unavailable) {
        result = step.apply.state === "pending_verification" ? step.apply : { ...base, state: "skipped", reason: "owner_unavailable" };
      } else if (part.decision === "reuse") {
        toVerify.push({ step, plan });
        continue;
      } else {
        const requestId = adoptionId + ":" + step.part_id;
        const pending = { ...base, state: "pending_verification" as const, request_id: requestId };
        let writing = step.apply.state === "pending_verification";
        try {
          if (writing && !recovery.has(plan.key)) continue;
          if (!writing) {
            const previous = previousWrites.get(plan.key);
            plan.apply_expected_revision = previous && previous.plan.layer !== plan.layer && sameBinding(previous.plan.binding, plan.binding)
              && previous.plan.expected_revision === plan.expected_revision ? previous.revision : plan.expected_revision;
            await this.change(caller, record, step, pending, "apply");
          }
          writing = true;
          const accepted = await access.write(plan.binding, { key: plan.key, layer: plan.layer, change: plan.change, recovery: { previous: plan.previous },
            expected_revision: plan.apply_expected_revision ?? plan.expected_revision, request_id: requestId });
          if (accepted.key !== plan.key) continue;
          const observed = accepted.state === "ok" ? accepted.layer_revisions?.[plan.layer] : undefined;
          if (observed !== undefined) plan.applied_layer_revision = observed;
          previousWrites.set(plan.key, { plan, revision: accepted.revision });
          toVerify.push({ step, plan, receipt: ownerReceipt(plan, accepted) });
          continue;
        } catch (error) {
          assertCurrent(caller);
          const failure = knownFailure(error, plan, owners);
          result = failure ? { ...base, state: "failed", error: failure } : writing ? pending
            : {
              ...base,
              state: "failed",
              error: {
                code: "blueprints.dependency_unmet",
                message: "blueprints.dependency_unmet",
                text_key: "common.error.setting-unreadable",
              },
            };
        }
      }
      await this.change(caller, record, step, result, "apply", unavailable);
    }
    const readback = await readOwnerValues(access, toVerify.map(item => item.plan), caller);
    for (const { step, plan, receipt } of toVerify) {
      const result = verifiedStep(step.part_id, plan, readback.get(plan.key), receipt);
      if (result) await this.change(caller, record, step, result, "apply");
    }
    const finished = this.store.load(caller, "adoption_id", adoptionId);
    const steps = finished.steps.map(({ apply, plan }) => withOwnerStatus(apply, problem(plan)));
    assertCurrent(caller);
    return { ...identity(finished), steps };
  }

  async read(caller: Guard, id: string, accessFor: (project: string | null) => Promise<SettingsAccess>): Promise<BlueprintAdoptionReadResult> {
    const record = this.store.load(caller, "adoption_id", id);
    const access = await accessFor(record.row.project_id);
    const owners = await access.discover();
    const problem = (plan: SettingPlan | null) => ownerProblem(owners, plan);
    const values = await readOwnerValues(access, record.steps.flatMap(({ plan, apply }) => plan && apply.state === "applied"
      && !problem(plan) ? [plan] : []), caller);
    const applied = record.steps.map(({ plan, apply }): BlueprintApplyStep => {
      if (!plan || apply.state !== "applied") return withOwnerStatus(apply, problem(plan));
      const current = values.get(plan.key);
      const expected = "receipt" in apply ? apply.receipt.revision : plan.expected_revision;
      if (current && !sameObservedLayer(plan, expected, current, plan.applied_layer_revision)) return { ...apply, current: "changed" };
      if (current?.state !== "ok" || current.value_unavailable) return { ...apply, current: "owner_unavailable" };
      const { current: _observed, ...original } = apply;
      return original;
    });
    assertCurrent(caller);
    return { ...identity(record), apply_steps: applied, latest_undo: record.row.undo_operation && record.row.undo_request
      ? { operation: record.row.undo_operation, request_id: record.row.undo_request,
        steps: record.steps.flatMap(({ undo, plan }) => undo ? [withOwnerStatus(undo, problem(plan))] : []) } : null };
  }

  async undo<Op extends Operation>(caller: Guard, input: BlueprintAdoptionUndoInput, op: Op,
    accessFor: (project: string | null) => Promise<SettingsAccess>): Promise<BlueprintAdoptionUndoResult<Op>> {
    const record = this.store.load(caller, "adoption_id", input.adoption_id);
    const access = await accessFor(record.row.project_id), owners = await access.discover();
    await beforeWrite(caller);
    const problem = (plan: SettingPlan | null) => ownerProblem(owners, plan);
    const pending = record.steps.filter(step => step.apply.state === "pending_verification");
    if (!record.row.undo_request && pending.length && pending.some(step => step.plan && !problem(step.plan))) {
      throw blueprintsErrors.step_conflict("Unverified step blocks undo", {
        key: "workbench.blueprints.error.pending-verification-before-undo",
      });
    }
    this.store.startUndo(caller, input.adoption_id, op, input.request_id);
    record.row.undo_operation = op;
    record.row.undo_request = input.request_id;
    const results: UndoStep[] = [];
    for (const step of record.steps) {
      assertCurrent(caller);
      const { plan, apply, part_id } = step;
      const unavailable = problem(plan);
      if (step.undo?.state === "restored" || step.undo?.state === "detached" || step.undo?.state === "skipped" && (step.undo.reason === "shared" || apply.state === "pending_verification" && step.undo.reason === "revision_changed")) {
        results.push(step.undo);
        continue;
      }
      let result: UndoStep;
      if (!plan || apply.state !== "pending_verification" && !(apply.state === "applied" && "receipt" in apply)) result = { part_id, state: "detached" };
      else if (unavailable) {
        result = step.undo?.state === "pending_verification" ? step.undo : apply.state === "pending_verification" ? apply : { part_id, state: "skipped", reason: "owner_unavailable" };
      }
      else {
        const undoOf = input.adoption_id + ":" + part_id;
        const requestId = input.adoption_id + ":undo:" + part_id;
        const pendingStep = { part_id, state: "pending_verification" as const, request_id: requestId };
        let writing = step.undo?.state === "pending_verification" && step.undo.request_id === requestId;
        let current: EffectiveSetting | undefined;
        try {
          current = (await access.read(plan.binding, [plan.key]))[0];
          assertCurrent(caller);
          if (!current || current.key !== plan.key) {
            throw new ActionError("actions.output_invalid", "Missing setting readback", {
              text_key: "workbench.blueprints.error.setting-readback-missing",
            });
          }
          if (!writing && apply.state === "applied" && !sameObservedLayer(plan, apply.receipt.revision, current, plan.applied_layer_revision)) result = { part_id, state: "skipped", reason: "revision_changed" };
          else if (!writing && current.state !== "ok") result = { part_id, state: "skipped", reason: "owner_unavailable" };
          else if (current.state === "ok" && (!writing || current.revision === plan.undo_expected_revision)
            && this.store.sharedSetting(caller.actor_id, record.row.project_id, record.row.preview_id, plan, current))
            result = { part_id, state: "skipped", reason: "shared" };
          else {
            if (!writing) {
              plan.undo_expected_revision = current.revision;
              await this.change(caller, record, step, pendingStep, "undo");
            }
            writing = true;
            const saved = await access.write(plan.binding, { key: plan.key, layer: plan.layer, change: plan.previous,
              recovery: { undo_of: undoOf }, expected_revision: plan.undo_expected_revision ?? current.revision, request_id: requestId });
            if (saved.key !== plan.key) {
              throw new ActionError("actions.output_invalid", "Missing setting write receipt", {
                text_key: "workbench.blueprints.error.owner-receipt-missing",
              });
            }
            result = { part_id, state: "restored", receipt: ownerReceipt(plan, saved) };
          }
        } catch (error) {
          assertCurrent(caller);
          const failure = knownFailure(error, plan, owners);
          if (error instanceof ActionError && error.kind === "conflict") {
            const originalChanged = error.details?.reason === "revision_changed" && error.details.undo_of === undoOf;
            const receiptMissing = error.details?.reason === "receipt_missing" && error.details.undo_of === undoOf;
            if (receiptMissing && apply.state === "pending_verification") {
              const prior = current?.state === "ok" && current.layers
                ? (Object.hasOwn(current.layers, plan.layer) ? { set: current.layers[plan.layer] } : { inherit: true })
                : undefined;
              const unchanged = current?.state === "ok"
                && sameObservedLayer(plan, plan.expected_revision, current, plan.original_layer_revision)
                && prior !== undefined
                && canonicalJsonText(prior) === canonicalJsonText(plan.previous);
              result = unchanged ? { part_id, state: "detached" } : { part_id, state: "skipped", reason: "revision_changed" };
            } else if (!originalChanged && apply.state === "pending_verification") {
              result = apply;
            } else if (!originalChanged && typeof error.details?.revision === "string" && plan.applied_layer_revision !== undefined) {
              result = { part_id, state: "failed", error: stepErrorOf(error, plan, owners) };
            } else {
              result = { part_id, state: "skipped", reason: "revision_changed" };
            }
          } else {
            result = failure ? { part_id, state: "failed", error: failure } : writing ? pendingStep : { part_id, state: "skipped", reason: "owner_unavailable" };
          }
        }
      }
      await this.change(caller, record, step, result, "undo", unavailable);
      results.push(withOwnerStatus(result, unavailable));
    }
    return { adoption_id: input.adoption_id, undo: { operation: op, request_id: input.request_id, steps: results } };
  }
}
