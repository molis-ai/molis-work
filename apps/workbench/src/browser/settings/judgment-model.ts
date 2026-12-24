import { JUDGMENT_MODEL_SETTING, type JudgmentModelSetting } from "@molis-ai/molis-work-contracts/modules/model-providers";

interface Preference { key: string; revision: string; value: JudgmentModelSetting }
interface TypeSafeSetup { provider_id: string; display_name: string; base_url: string; models: { model_id: string; enabled: boolean }[]; model_id: string; updated_at: string | null }

const PREFERENCES = "/api/settings/model-preferences";
const t = globalThis.t.text;

/** Writes the choice and gives the one it replaced, for the undo. */
async function choose(value: JudgmentModelSetting): Promise<JudgmentModelSetting> {
  const { values } = await molisWorkRequest<{ values: Preference[] }>(PREFERENCES, { method: "GET" });
  const saved = values.find((item) => item.key === JUDGMENT_MODEL_SETTING)!;
  await molisWorkRequest(PREFERENCES, {
    body: { key: JUDGMENT_MODEL_SETTING, layer: "personal", expected_revision: saved.revision, change: { set: value }, request_id: crypto.randomUUID() },
  });
  return saved.value ?? {};
}

/** The sentence that says which model judges. The page outlives the sentence, which is read again after every change. */
export function bindJudgmentModel(box: HTMLElement, readPage: () => Promise<HTMLElement | null>) {
  const part = () => box.querySelector<HTMLElement>("[data-judgment-settings]");
  if (!part()) return;
  let picked = box.querySelector<HTMLSelectElement>("[data-judgment-pick]")?.value ?? "";
  const reread = async () => {
    const fresh = (await readPage())?.querySelector<HTMLElement>("[data-judgment-settings]"), old = part();
    if (!fresh || !old) return;
    const focused = old.contains(document.activeElement);
    old.replaceWith(fresh);
    picked = fresh.querySelector<HTMLSelectElement>("[data-judgment-pick]")?.value ?? "";
    if (focused) fresh.querySelector<HTMLElement>("button, select, a")?.focus({ preventScroll: true });
  };
  const attempt = async (run: () => Promise<{ said: string; undo: () => Promise<unknown> }>) => {
    const root = part()!, controls = root.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>("button, select, input");
    const error = root.querySelector<HTMLElement>("[data-judgment-error]")!;
    error.hidden = true;
    controls.forEach((control) => { control.disabled = true; });
    try {
      const { said, undo } = await run();
      await reread();
      window.molisToast?.(said, { undo: async () => { await undo(); await reread(); } });
    } catch (failure) {
      error.hidden = false;
      molisWorkRequest.show(error, failure);
      const pick = root.querySelector<HTMLSelectElement>("[data-judgment-pick]");
      if (pick) pick.value = picked;
    } finally {
      controls.forEach((control) => { control.disabled = false; });
    }
  };
  const use = async (value: JudgmentModelSetting, said: string) => {
    const before = await choose(value);
    return { said, undo: () => choose(before) };
  };
  box.addEventListener("change", (event) => {
    const pick = (event.target as Element).closest<HTMLSelectElement>("[data-judgment-pick]");
    if (!pick) return;
    const form = part()!.querySelector<HTMLFormElement>("[data-judgment-key]"), state = pick.selectedOptions[0]!.dataset.state;
    if (state === "connect") {
      pick.value = picked;
      location.assign("/settings/models");
      return;
    }
    // Judging stays with the model it has until this one has a key.
    if (form) form.hidden = state !== "not_connected";
    if (state === "not_connected") return form!.querySelector("input")!.focus();
    const [provider_id, model_id] = pick.value ? JSON.parse(pick.value) as [string, string] : [];
    void attempt(() => use(provider_id && model_id ? { provider_id, model_id } : {}, t("workbench.connection-lines.judgment-switched")));
  });
  box.addEventListener("submit", (event) => {
    const form = (event.target as Element).closest<HTMLFormElement>("[data-judgment-key]");
    if (!form) return;
    event.preventDefault();
    const key = form.querySelector("input")!, { provider_id, model_id, display_name, base_url, models, updated_at } = JSON.parse(form.dataset.judgmentKey!) as TypeSafeSetup;
    void attempt(async () => {
      await molisWorkRequest("/api/settings/models/" + encodeURIComponent(provider_id), { method: "POST", body: {
        display_name, base_url, api_format: "typesafe", enabled: true, api_key: key.value.trim(), expected_updated_at: updated_at,
        models: models.some((model) => model.model_id === model_id) ? models : [...models, { model_id, enabled: true }],
      } });
      key.value = "";
      return use({ provider_id, model_id }, t("workbench.connection-lines.judgment-key-saved", { name: display_name }));
    });
  });
  box.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLElement>("[data-judgment-namesake]");
    if (!button) return;
    const { judgmentNamesake: function_key, own: own_id } = button.dataset, use_own = button.dataset.useOwn === "true";
    const set = (own: boolean) => molisWorkRequest<{ rules: { function_key: string; name: string }[] }>("/api/functions/namesakes", { method: "POST", body: { function_key, own_id, use_own: own } });
    void attempt(async () => {
      const { rules } = await set(use_own), name = rules.find((rule) => rule.function_key === function_key)?.name ?? "";
      return { said: t(use_own ? "workbench.connection-lines.judgment-own-chosen" : "workbench.connection-lines.judgment-declared-chosen", { name }), undo: () => set(!use_own) };
    });
  });
}
