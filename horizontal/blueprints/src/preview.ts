import { randomUUID } from "node:crypto";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlueprintPart } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { EffectiveSetting, SettingsWriteInput } from "@molis-ai/molis-work-contracts/platform/settings";
import { blueprintsErrors, type BlueprintAdoptionPreviewInput, type BlueprintAdoptionPreviewResult,
  type BlueprintCurrentValue, type BlueprintDraftResult, type BlueprintPreviewPart } from "@molis-ai/molis-work-contracts/services/blueprints";
import { assertJsonMatches, canonicalJsonText, inspectBlueprint } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AdoptionStore, DiscoveredSetting, ObservedSetting, SettingBinding, SettingPlan } from "./store.js";

export interface SettingsAccess {
  discover(): Promise<readonly DiscoveredSetting[]>;
  read(binding: SettingBinding, keys: string[]): Promise<EffectiveSetting[]>;
  write(binding: SettingBinding, input: SettingsWriteInput): Promise<EffectiveSetting>;
}

export function sameBinding(left: SettingBinding, right: SettingBinding): boolean {
  return canonicalJsonText(left) === canonicalJsonText(right);
}

export function previousValue(current: Extract<EffectiveSetting, { state: "ok" }>, layer: BlueprintPart["layer"]): SettingsWriteInput["change"] | undefined {
  if (current.layers) return Object.hasOwn(current.layers, layer) ? { set: current.layers[layer]! } : { inherit: true };
  // With no individual layers a merged effective value cannot restore the original override.
  if (current.source === "provider_default" || layer === "project" && current.source === "personal") return { inherit: true };
  return undefined;
}

/** A key is unique in the target scope. Never attribute a partial or ambiguous reply to an owner. */
export async function readOwnerValues(access: SettingsAccess, wanted: readonly Pick<SettingPlan, "binding" | "key">[], caller: ActionExecutionContext) {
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
      caller.assert_authority_current?.();
      caller.signal?.throwIfAborted();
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
  await caller.beforeEffect();
  caller.assert_authority_current?.(); caller.signal?.throwIfAborted();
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
