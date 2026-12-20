import { TEXT_MODEL_API_FORMATS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { priceOf } from "./price.js";

// 1M, 256K, 1,050,000 or 200000: whole tokens, undefined when left empty, NaN when it is none of these.
const tokensOf = (row: HTMLElement, selector: string) => {
  const field = row.querySelector<HTMLInputElement>(selector);
  if (!field) return undefined;
  const typed = field.value.replace(/[\s,，]/g, "");
  if (!typed) return undefined;
  const [, digits, unit] = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(typed) ?? [];
  const tokens = Math.round(Number(digits) * { "": 1, k: 1e3, m: 1e6 }[(unit ?? "").toLowerCase() as "" | "k" | "m"]);
  return tokens > 0 ? tokens : NaN;
};
const windowOf = (row: HTMLElement) => tokensOf(row, "[data-model-window]");
const maxOutputOf = (row: HTMLElement) => tokensOf(row, "[data-model-max-output]");
export function modelFields(root: HTMLElement) {
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  // Thinking within a budget is sent as the budget itself (BLIND-19); the words are sent as they are.
  const thinking = () => {
    const mode = find<HTMLSelectElement>("[data-model-thinking]")?.value;
    return mode === "budget"
      ? { type: "enabled", budget_tokens: Number(find<HTMLInputElement>("[data-model-thinking-budget]")?.value) }
      : mode;
  };
  // The key the form would save with: a typed one, else the chosen connection (the saved one when neither).
  const noKey = () => Boolean(find<HTMLInputElement>("[data-model-no-key]")?.checked);
  const canPrice = () => !noKey() && TEXT_MODEL_API_FORMATS.some(format => format === find<HTMLSelectElement>("[data-model-api-format]")?.value);
  const credential = () => {
    if (noKey()) return {};
    const field = find<HTMLElement>("[data-model-key-field]"),
      key = field && !field.hidden ? find<HTMLInputElement>("[data-model-api-key]")?.value.trim() : "";
    return { connection_id: find<HTMLSelectElement>("[data-model-connection]")?.value || "", ...(key ? { api_key: key } : {}) };
  };
  const snapshotProvider = () => ({
    check_connection: false,
    display_name: find<HTMLInputElement>("[data-model-name]").value,
    base_url: find<HTMLInputElement>("[data-model-base-url]").value,
    api_format: find<HTMLSelectElement>("[data-model-api-format]").value,
    enabled: find<HTMLInputElement>("[data-model-provider-enabled]").checked,
    prompt_cache: find<HTMLSelectElement>("[data-model-prompt-cache]").value,
    thinking: thinking(),
    auth_mode: noKey() ? "none" : "key",
    models: [...root.querySelectorAll<HTMLElement>("[data-model-rows] [data-model-row]")].map((row) => {
      const record = JSON.parse(row.dataset.modelRecord || "{}") as Record<string, unknown>;
      const model_id = row.querySelector<HTMLInputElement>("[data-model-id]")!.value.trim();
      const { display_name, ...rest } = record;
      return {
        ...rest,
        ...(model_id === record.model_id && typeof display_name === "string" ? { display_name } : {}),
        model_id,
        enabled: row.querySelector<HTMLInputElement>("[data-model-enabled]")!.checked,
        reasoning_effort: Boolean(row.querySelector<HTMLInputElement>("[data-model-effort]")?.checked),
        vision: { true: true, false: false }[row.querySelector<HTMLSelectElement>("[data-model-vision]")!.value as "true" | "false"],
        price: canPrice() ? priceOf(row).price : undefined,
        context_tokens: windowOf(row),
        max_output_tokens: maxOutputOf(row),
        compact_at_percent: row.querySelector<HTMLInputElement>("[data-model-compact]")!.value
          ? row.querySelector<HTMLInputElement>("[data-model-compact]")!.valueAsNumber
          : undefined,
      };
    }),
    ...credential(),
  });
  const invalidField = () => {
    const rows = [...root.querySelectorAll<HTMLElement>("[data-model-rows] [data-model-row]")];
    if (canPrice()) for (const row of rows) {
      const { invalid } = priceOf(row);
      if (!invalid) continue;
      invalid.closest("details")!.open = true;
      return [invalid, globalThis.t.text("workbench.model-provider-setup.error.model-price")] as const;
    }
    return rows
      .map((row): [HTMLInputElement, string] | undefined =>
        Number.isNaN(windowOf(row))
          ? [
              row.querySelector<HTMLInputElement>("[data-model-window]")!,
              globalThis.t.text("workbench.settings-models.max-window-invalid"),
            ]
          : Number.isNaN(maxOutputOf(row))
            ? [
                row.querySelector<HTMLInputElement>("[data-model-max-output]")!,
                globalThis.t.text("workbench.settings-models.max-output-invalid"),
              ]
            : row.querySelector<HTMLInputElement>("[data-model-compact]")!.checkValidity()
              ? undefined
              : [
                  row.querySelector<HTMLInputElement>("[data-model-compact]")!,
                  globalThis.t.text("workbench.settings-models.compaction-rate-invalid"),
                ],
      )
      .find(Boolean);
  };
  return { find, noKey, canPrice, credential, snapshotProvider, invalidField };
}
