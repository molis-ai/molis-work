import type { SettingLayerChange } from "@molis-ai/molis-work-contracts/platform/settings";
import { JUDGMENT_MODEL_SETTING as key, type ModelChoiceSetting } from "@molis-ai/molis-work-contracts/services/models";
import type { Choice } from "./models/form-view.js";

const PREFERENCES = "/api/settings/model-preferences";
type Change = SettingLayerChange<ModelChoiceSetting>;
type Choices = { values: Choice[]; previous?: Change };

/** The write receipt knows which layer value an ordinary choice replaced. */
export async function chooseModel(change: Change, undo?: { receipt: Choice; signal: AbortSignal; current(): boolean }) {
  const { values } = await molisWorkRequest<Choices>(PREFERENCES, { method: "GET" });
  const saved = values.find(item => item.key === key)!;
  if (undo) {
    const { receipt, signal, current } = undo;
    if (!current() || signal.aborted || saved.revision !== receipt.revision || !saved.value ||
        saved.value.provider_id !== receipt.value.provider_id || saved.value.model_id !== receipt.value.model_id) return;
  }
  const written = await molisWorkRequest<Choices>(PREFERENCES, {
    ...(undo ? { signal: undo.signal } : {}),
    body: { key, layer: "personal", expected_revision: saved.revision, change, request_id: crypto.randomUUID(),
      ...(undo ? { recovery: { previous: { set: undo.receipt.value } } } : {}) },
  });
  return { receipt: written.values.find(item => item.key === key)!, previous: written.previous };
}
