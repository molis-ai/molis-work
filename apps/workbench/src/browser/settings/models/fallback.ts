import { MODEL_FALLBACK_SETTING as KEY, type ModelFallbackSetting } from "@molis-ai/molis-work-contracts/modules/model-providers";

interface Preference {
  key: string;
  revision: string;
  state: string;
  value: ModelFallbackSetting;
}

// 备用模型 (104-1): read from and written through the assistant preferences. Choosing one is confirmed on one screen first; the
// origin confirmed is stored with it, and a model since moved to another address shows as not in use until chosen again.
export function bindFallback(root: HTMLElement) {
  const fallback = root.querySelector<HTMLElement>("[data-model-fallback]");
  if (!fallback) return;
  const path = "/api/assistant/preferences";
  const choice = fallback.querySelector<HTMLSelectElement>("[data-model-fallback-choice]")!,
    note = fallback.querySelector<HTMLElement>("[data-model-fallback-note]")!;
  const error = fallback.querySelector<HTMLElement>("[data-model-fallback-error]")!,
    confirm = fallback.querySelector<HTMLDialogElement>("[data-model-fallback-confirm]")!;
  let saved: Preference | undefined;
  const fail = (failure: unknown) => {
    error.hidden = false;
    molisWorkRequest.show(error, failure);
  };
  const paint = (item?: Preference) => {
    saved = item;
    const value: ModelFallbackSetting = item?.state === "ok" ? item.value : {};
    const option = value.provider_id
      ? [...choice.options].find((o) => o.value === JSON.stringify([value.provider_id, value.model_id]))
      : undefined;
    const moved = option && option.dataset.origin !== value.confirmed_origin;
    choice.value = option && !moved ? option.value : "";
    note.hidden = !moved;
    note.textContent = moved ? globalThis.t.text("workbench.settings-models.fallback-reconfirm") : "";
    choice.disabled = item?.state !== "ok";
  };
  const write = async (value: ModelFallbackSetting) => {
    error.hidden = true;
    choice.disabled = true;
    try {
      const result = await molisWorkRequest<{ values: Preference[] }>(path, {
        body: {
          key: KEY,
          layer: "personal",
          expected_revision: saved!.revision,
          change: { set: value },
          request_id: crypto.randomUUID(),
        },
      });
      paint(result.values[0]);
    } catch (failure) {
      paint(saved);
      fail(failure);
    }
  };
  molisWorkRequest<{ values: Preference[] }>(path, { method: "GET" }).then(
    (result) => paint(result.values.find((item) => item.key === KEY)),
    fail,
  );
  choice.addEventListener("change", () => {
    const option = choice.selectedOptions[0];
    if (!option.value) {
      void write({});
      return;
    }
    confirm.querySelector<HTMLElement>("[data-model-fallback-backup-name]")!.textContent = option.textContent;
    confirm.querySelector<HTMLElement>("[data-model-fallback-receiver]")!.textContent =
      option.dataset.service + " · " + option.dataset.origin;
    confirm.returnValue = "";
    confirm.showModal();
  });
  confirm.addEventListener("close", () => {
    const option = choice.selectedOptions[0];
    if (confirm.returnValue !== "confirm" || !option?.value) {
      paint(saved);
      return;
    }
    const [provider_id, model_id] = JSON.parse(option.value) as [string, string];
    void write({ provider_id, model_id, confirmed_origin: option.dataset.origin! });
  });
}
