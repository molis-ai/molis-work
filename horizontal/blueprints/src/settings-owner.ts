import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlueprintPart, BlueprintProposal } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { EffectiveSetting, SettingsWriteInput } from "@molis-ai/molis-work-contracts/platform/settings";
import { blueprintsErrors, type BlueprintCurrentValue, type BlueprintOwnerReceipt } from "@molis-ai/molis-work-contracts/services/blueprints";
import { assertJsonMatches, canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { wordsOf, type PartOwner, type PartScope, type PendingOwnerStatus, type PlannedPart } from "./owners.js";
import type { DiscoveredSetting, SettingBinding, SettingPlan } from "./store.js";

export interface SettingsAccess {
  discover(): Promise<readonly DiscoveredSetting[]>;
  read(binding: SettingBinding, keys: string[]): Promise<EffectiveSetting[]>;
  write(binding: SettingBinding, input: SettingsWriteInput): Promise<EffectiveSetting>;
}

const sameBinding = (left: SettingBinding, right: SettingBinding) => canonicalJsonText(left) === canonicalJsonText(right);

function previousValue(current: Extract<EffectiveSetting, { state: "ok" }>, layer: BlueprintPart["layer"]): SettingsWriteInput["change"] | undefined {
  if (current.layers) return Object.hasOwn(current.layers, layer) ? { set: current.layers[layer]! } : { inherit: true };
  // With no individual layers a merged effective value cannot restore the original override.
  if (current.source === "provider_default" || layer === "project" && current.source === "personal") return { inherit: true };
  return undefined;
}

/** A key is unique in the target scope. Never attribute a partial or ambiguous reply to an owner. */
async function readValues(access: SettingsAccess, wanted: readonly Pick<SettingPlan, "binding" | "key">[], assertCurrent: () => void) {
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
      assertCurrent();
    }
    return [];
  }));
  return new Map(results.flat().map(value => [value.key, value]));
}

function currentValue(current: EffectiveSetting | undefined): BlueprintCurrentValue {
  if (!current || current.state === "unavailable") return { state: "unavailable", reason: "actions.unavailable" };
  return { state: "present", value: current.value, revision: current.revision, origin: null, setting_source: current.source, ...(current.value_unavailable && { value_unavailable: current.value_unavailable }) };
}

function sameLayer(plan: SettingPlan, fullRevision: string | number, current: EffectiveSetting, layerRevision?: string): boolean {
  const now = current.state === "ok" ? current.layer_revisions?.[plan.layer] : undefined;
  return now !== undefined && layerRevision !== undefined ? now === layerRevision : current.revision === fullRevision;
}

const receiptOf = (plan: SettingPlan, value: EffectiveSetting): BlueprintOwnerReceipt =>
  ({ action: plan.binding.write, subject: { kind: "setting", id: plan.key }, revision: value.revision });

/** Settings, through the declaring owner's read and write. The person reviewed the revision, so the write is checked against it. */
export async function settingOwner({ access, personal, opening }: PartScope, assertCurrent: () => void): Promise<PartOwner<SettingPlan, EffectiveSetting>> {
  const declared = await access.discover();
  /** What each key was last written with in this run: a second layer of one key follows the first write's revision. */
  const written = new Map<string, { plan: SettingPlan; revision: string }>();
  let recovered: ReadonlyMap<string, EffectiveSetting> = new Map();

  const problem = (plan: SettingPlan): PendingOwnerStatus => {
    const original = plan.binding;
    const candidates = declared.filter(({ entry, binding }) => entry.key === plan.key
      && binding.provider_id === original.provider_id && binding.project_scoped === original.project_scoped);
    if (candidates.some(owner => !owner.unavailable && sameBinding(owner.binding, original))) return undefined;
    const replaced = original.generation !== undefined && candidates.some(({ binding }) =>
      binding.generation !== undefined && (binding.generation !== original.generation || binding.install_id !== original.install_id));
    return replaced ? "owner_replaced" : "owner_unavailable";
  };

  function planOne(layer: BlueprintPart["layer"], { key, value }: Extract<BlueprintProposal, { kind: "setting" }>, owner: DiscoveredSetting | undefined,
    current: EffectiveSetting | undefined): PlannedPart {
    if (!owner) return { decision: "skip", reason: "undeclared" };
    const { binding, entry } = owner, change = { set: value };
    const title = "literal" in entry.title ? entry.title : { ...entry.title, owner: owner.text_owner };
    const summary = entry.summary && ("literal" in entry.summary ? entry.summary : { ...entry.summary, owner: owner.text_owner });
    const details = { title, ...(entry.device_only && { device_only: entry.device_only }), ...(summary && { summary }),
      candidates: [{ kind: "owner" as const, action: binding.write, subject: { kind: "setting", id: key }, current: currentValue(current) }], consequences: entry.consequence ?? [] };
    if (!entry.layers.includes(layer) || personal && layer === "project") return { ...details, decision: "skip", reason: "scope_mismatch" };
    const waiting = owner.unavailable !== undefined && opening.has(owner.text_owner);
    if (!waiting && (!current || current.state === "unavailable")) return { ...details, decision: "skip", reason: owner.unavailable_reason ?? "owner_unavailable" };
    try {
      assertJsonMatches(entry.schema, value, () => { throw blueprintsErrors.part_unsupported("Proposal does not match the setting schema", { key: "common.error.invalid" }); });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "blueprints.part_unsupported")) throw error;
      const type = "type" in entry.schema ? entry.schema.type : undefined;
      return { ...details, decision: "skip", reason: "invalid_proposal", correction_type: type === "boolean" || type === "string" ? type : "json" };
    }
    // Its plugin is opened by this same adoption, which plans the write once the owner answers.
    if (waiting || current?.state !== "ok") return { ...details, decision: "update" };
    const previous = previousValue(current, layer);
    if (!previous) return { ...details, decision: "skip", reason: "owner_unavailable" };
    const reuse = "set" in previous && canonicalJsonText(previous.set) === canonicalJsonText(value);
    if (reuse && current.value_unavailable) return { ...details, decision: "skip", reason: "value_unavailable" };
    return { ...details, decision: reuse ? "reuse" : "update", plan: {
      kind: "setting", binding, key, layer, change, previous, expected_revision: current.revision,
      ...(!entry.layers.includes("project") && { personal_only: true as const }),
      ...(current.layer_revisions?.[layer] !== undefined && { original_layer_revision: current.layer_revisions[layer] }),
    } };
  }

  return {
    async offer() {
      const own = declared.filter(({ entry, unavailable }) => entry.layers.includes("project") && !entry.device_only && !unavailable);
      const values = await readValues(access, own.map(({ entry, binding }) => ({ key: entry.key, binding })), assertCurrent);
      const proposals: BlueprintProposal[] = [], missed: OwnedTextRef[] = [];
      for (const { entry, text_owner } of own) {
        const current = values.get(entry.key), title = "literal" in entry.title ? entry.title : { ...entry.title, owner: text_owner };
        if (current?.state !== "ok" || current.value_unavailable) { missed.push(title); continue; }
        // Only what this very space was set to: an inherited value is the person's own, or the owner's default.
        const set = current.layers ? current.layers.project : current.source === "project" ? current.value : undefined;
        if (set !== undefined) proposals.push({ kind: "setting", key: entry.key, value: set, name: { literal: wordsOf(title) } });
      }
      return { proposals, missed };
    },
    reviewed: true,
    problem,
    // Decision 97: only the setting's discovered binding identifies its dictionary. Its title can be literal.
    textOwner: plan => declared.find(item => item.entry.key === plan.key && sameBinding(item.binding, plan.binding))?.text_owner,
    async plan(parts) {
      const keys = new Set(parts.flatMap(({ proposal }) => proposal.kind === "setting" ? [proposal.key] : []));
      const owners = new Map(declared.filter(item => keys.has(item.entry.key)).map(item => [item.entry.key, item]));
      if (declared.filter(item => keys.has(item.entry.key)).length !== owners.size) {
        throw blueprintsErrors.step_conflict("Multiple providers declare the same setting", { key: "workbench.blueprints.error.duplicate-setting-provider" });
      }
      const values = await readValues(access, [...owners.values()].filter(item => !item.unavailable).map(({ entry, binding }) => ({ key: entry.key, binding })), assertCurrent);
      return new Map(parts.flatMap(({ part_id, layer, proposal }) => proposal.kind === "setting"
        ? [[part_id, planOne(layer, proposal, owners.get(proposal.key), values.get(proposal.key))] as const] : []));
    },
    async begin(steps) {
      const plans = steps.flatMap(({ plan, apply }) => plan?.kind === "setting" ? [{ plan, apply }] : []);
      for (const { plan, apply } of plans) {
        if (apply.state === "applied" && "receipt" in apply) written.set(plan.key, { plan, revision: String(apply.receipt.revision) });
      }
      recovered = await readValues(access, plans.flatMap(({ plan, apply }) => apply.state === "pending_verification" && !problem(plan) ? [plan] : []), assertCurrent);
    },
    resumable: plan => recovered.has(plan.key),
    prepare(plan) {
      const earlier = written.get(plan.key);
      plan.apply_expected_revision = earlier && earlier.plan.layer !== plan.layer && sameBinding(earlier.plan.binding, plan.binding)
        && earlier.plan.expected_revision === plan.expected_revision ? earlier.revision : plan.expected_revision;
    },
    async write(plan, request_id) {
      const accepted = await access.write(plan.binding, { key: plan.key, layer: plan.layer, change: plan.change, recovery: { previous: plan.previous },
        expected_revision: plan.apply_expected_revision ?? plan.expected_revision, request_id });
      if (accepted.key !== plan.key) return undefined;
      const observed = accepted.state === "ok" ? accepted.layer_revisions?.[plan.layer] : undefined;
      if (observed !== undefined) plan.applied_layer_revision = observed;
      written.set(plan.key, { plan, revision: accepted.revision });
      return { receipt: receiptOf(plan, accepted), outcome: "modified" };
    },
    async observe(plans) {
      const values = await readValues(access, plans, assertCurrent);
      return plan => values.get(plan.key);
    },
    lost(plan, current) {
      if (current?.state !== "ok" || current.value_unavailable) return "owner_unavailable";
      const value = previousValue(current, plan.layer);
      if (!value || canonicalJsonText(value) !== canonicalJsonText(plan.change)) return "revision_changed";
      const observed = current.layer_revisions?.[plan.layer];
      if (observed !== undefined) plan.applied_layer_revision = observed;
      return undefined;
    },
    since: (plan, current, receipt) => current && !sameLayer(plan, receipt?.revision ?? plan.expected_revision, current, plan.applied_layer_revision) ? "changed"
      : current?.state !== "ok" || current.value_unavailable ? "owner_unavailable" : undefined,
    async undo({ plan, step, adoption_id, receipt, shared, checkpoint }) {
      const { part_id, apply } = step, undoOf = `${adoption_id}:${part_id}`;
      const resuming = step.undo?.state === "pending_verification" && step.undo.request_id === `${adoption_id}:undo:${part_id}`;
      const current = (await access.read(plan.binding, [plan.key]))[0];
      assertCurrent();
      if (!current || current.key !== plan.key) {
        throw new ActionError("actions.output_invalid", "Missing setting readback", { text_key: "workbench.blueprints.error.setting-readback-missing" });
      }
      if (!resuming && receipt && !sameLayer(plan, receipt.revision, current, plan.applied_layer_revision)) return { part_id, state: "skipped", reason: "revision_changed" };
      if (!resuming && current.state !== "ok") return { part_id, state: "skipped", reason: "owner_unavailable" };
      if (current.state === "ok" && (!resuming || current.revision === plan.undo_expected_revision) && shared(current)) return { part_id, state: "skipped", reason: "shared" };
      if (!resuming) plan.undo_expected_revision = current.revision;
      await checkpoint();
      try {
        const saved = await access.write(plan.binding, { key: plan.key, layer: plan.layer, change: plan.previous,
          recovery: { undo_of: undoOf }, expected_revision: plan.undo_expected_revision ?? current.revision, request_id: `${adoption_id}:undo:${part_id}` });
        if (saved.key !== plan.key) {
          throw new ActionError("actions.output_invalid", "Missing setting write receipt", { text_key: "workbench.blueprints.error.owner-receipt-missing" });
        }
        return { part_id, state: "restored", receipt: receiptOf(plan, saved) };
      } catch (error) {
        assertCurrent();
        if (!(error instanceof ActionError) || error.kind !== "conflict") throw error;
        const named = error.details?.undo_of === undoOf, originalChanged = named && error.details?.reason === "revision_changed";
        if (named && error.details?.reason === "receipt_missing" && apply.state === "pending_verification") {
          // The original write never landed: with the value as it was before, there is nothing left to undo.
          const prior = current.state === "ok" && current.layers ? Object.hasOwn(current.layers, plan.layer) ? { set: current.layers[plan.layer] } : { inherit: true } : undefined;
          const unchanged = prior !== undefined && sameLayer(plan, plan.expected_revision, current, plan.original_layer_revision)
            && canonicalJsonText(prior) === canonicalJsonText(plan.previous);
          return unchanged ? { part_id, state: "detached" } : { part_id, state: "skipped", reason: "revision_changed" };
        }
        if (!originalChanged && apply.state === "pending_verification") return apply;
        if (!originalChanged && typeof error.details?.revision === "string" && plan.applied_layer_revision !== undefined) throw error;
        return { part_id, state: "skipped", reason: "revision_changed" };
      }
    },
  };
}
