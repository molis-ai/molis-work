import { JUDGMENT_MODEL_SETTING, type ModelChoiceSetting } from "@molis-ai/molis-work-contracts/services/models";
import { actionButton } from "./elements.js";
import { chooseModel } from "./model-choice.js";

interface TypeSafeSetup { provider_id: string; display_name: string; base_url: string; models: { model_id: string; enabled: boolean }[]; model_id: string; updated_at: string | null }

const t = globalThis.t.text;

/** The line that says which model judges. The page outlives the line, which is read again after every change. */
export function bindJudgmentModel(box: HTMLElement, readPage: () => Promise<HTMLElement | null>,
  current: () => boolean, otherTabs: BroadcastChannel | null) {
  const part = () => box.querySelector<HTMLElement>("[data-judgment-settings]");
  /** The one the page was drawn with. */
  const picked = () => [...(part()?.querySelector<HTMLSelectElement>("[data-judgment-pick]")?.options ?? [])].find((option) => option.defaultSelected)?.value ?? "";
  const reread = async () => {
    const fresh = (await readPage())?.querySelector<HTMLElement>("[data-judgment-settings]"), old = part();
    if (!fresh || !old) return;
    const focused = old.contains(document.activeElement);
    old.replaceWith(fresh);
    if (focused) fresh.querySelector<HTMLElement>("button, select, a")?.focus({ preventScroll: true });
  };
  // A failed page read cannot undo a confirmed choice. Keep the control's rollback baseline too.
  const showSaved = async (value: ModelChoiceSetting) => {
    const root = part();
    // The owning panel also records a pending list refresh for a detached setup.
    if (!root || !current()) return reread();
    const pick = root.querySelector<HTMLSelectElement>("[data-judgment-pick]");
    if (pick && !root.querySelector("[data-judgment-key]:not([hidden])")) {
      const id = value.provider_id ? JSON.stringify([value.provider_id, value.model_id]) : "";
      const selected = [...pick.options].find(option => option.value === id && !option.disabled);
      if (selected) {
        for (const option of pick.options) option.defaultSelected = option === selected;
        pick.value = id;
        pick.dispatchEvent(new Event("input"));
      }
    }
    const refresh = async () => {
      try { await reread(); }
      catch {
        if (part() !== root || !current()) return;
        const error = root.querySelector<HTMLElement>("[data-judgment-error]")!;
        const retry = actionButton(t("workbench.connection-lines.judgment-reload"));
        retry.addEventListener("click", () => {
          retry.disabled = true;
          void refresh().finally(() => { retry.disabled = false; });
        });
        error.hidden = false;
        error.replaceChildren(t("workbench.connection-lines.judgment-saved-refresh-failed"), retry);
      }
    };
    await refresh();
  };
  let undoing: AbortController | undefined;
  const notify = () => {
    try { otherTabs?.postMessage(JUDGMENT_MODEL_SETTING); } catch { /* A closed channel cannot undo a write. */ }
  };
  const use = async (value: ModelChoiceSetting, said: string) => {
    undoing?.abort();
    undoing = undefined;
    const { receipt, previous } = (await chooseModel({ set: value }))!;
    notify();
    const undo = async () => {
      if (!previous || !current() || !part() || undoing || part()?.querySelector<HTMLSelectElement>("[data-judgment-pick]")?.disabled) return;
      const controller = undoing = new AbortController();
      const onWrite = (event: MessageEvent) => { if (event.data === JUDGMENT_MODEL_SETTING) controller.abort(); };
      otherTabs?.addEventListener("message", onWrite);
      const active = () => controller === undoing && current();
      try {
        let failure: unknown;
        const result = await chooseModel(previous, { receipt, current: active, signal: controller.signal })
          .catch(error => { failure = error; });
        if (!active()) return;
        if (result) {
          notify();
          await showSaved(result.receipt.value);
          return;
        }
        if (!failure || controller.signal.aborted) window.molisToast?.(t("common.error.setting-undo-changed"), { tone: "error" });
        try { await reread(); } catch (error) { failure ??= error; }
        const error = part()?.querySelector<HTMLElement>("[data-judgment-error]");
        if (error && active() && failure) { error.hidden = false; molisWorkRequest.show(error, failure); }
      } finally {
        otherTabs?.removeEventListener("message", onWrite);
        if (controller === undoing) undoing = undefined;
      }
    };
    return { said, saved: receipt.value, undo: previous ? undo : undefined };
  };
  const attempt = async (run: () => Promise<{ said: string; undo?: () => Promise<unknown>; saved?: ModelChoiceSetting }>) => {
    const root = part()!, controls = root.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>("button, select, input");
    const error = root.querySelector<HTMLElement>("[data-judgment-error]")!;
    error.hidden = true;
    controls.forEach((control) => { control.disabled = true; });
    try {
      const { said, undo, saved } = await run();
      if (saved) await showSaved(saved);
      else await reread();
      window.molisToast?.(said, undo ? { undo: async () => { await undo(); if (!saved) await reread(); } } : {});
    } catch (failure) {
      error.hidden = false;
      molisWorkRequest.show(error, failure);
      const pick = root.querySelector<HTMLSelectElement>("[data-judgment-pick]");
      if (pick) { pick.value = picked(); pick.dispatchEvent(new Event("input")); }
    } finally {
      controls.forEach((control) => { control.disabled = false; });
    }
  };
  box.addEventListener("change", (event) => {
    const pick = (event.target as Element).closest<HTMLSelectElement>("[data-judgment-pick]");
    if (!pick || pick.disabled) return;
    const form = part()!.querySelector<HTMLFormElement>("[data-judgment-key]"), state = pick.selectedOptions[0]!.dataset.state;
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
      // An undecided pair already uses the declared rule. Keeping it never authorizes a switch to the other rule.
      return use_own
        ? { said: t("workbench.connection-lines.judgment-own-chosen", { name }), undo: () => set(false) }
        : { said: t("workbench.connection-lines.judgment-declared-chosen", { name }) };
    });
  });
}
