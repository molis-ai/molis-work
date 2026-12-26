import type { DEFAULT_MODEL_SETTING, IMAGE_MODEL_SETTING, JUDGMENT_MODEL_SETTING, ModelChoiceSetting } from "@molis-ai/molis-work-contracts/services/models";

const PREFERENCES = "/api/settings/model-preferences";

/** Writes which model a use goes to, and gives the choice it replaced, for the undo. `{}` follows what the use follows by itself. */
export async function chooseModel(key: typeof DEFAULT_MODEL_SETTING | typeof IMAGE_MODEL_SETTING | typeof JUDGMENT_MODEL_SETTING, value: ModelChoiceSetting): Promise<ModelChoiceSetting> {
  const { values } = await molisWorkRequest<{ values: { key: string; revision: string; value: ModelChoiceSetting }[] }>(PREFERENCES, { method: "GET" });
  const saved = values.find((item) => item.key === key)!;
  await molisWorkRequest(PREFERENCES, { body: { key, layer: "personal", expected_revision: saved.revision, change: { set: value }, request_id: crypto.randomUUID() } });
  return saved.value ?? {};
}
