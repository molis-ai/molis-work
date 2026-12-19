import type { ModelPrice } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { escapeHtml, renderCollapsible, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The same units and field names in the full model form and the usage page's short editor. */
export function renderPriceFields(price?: ModelPrice): string {
  const amount = (key: Exclude<keyof ModelPrice, "currency">, label: string, optional = false) =>
    `<label class="model-row-flag">${escapeHtml(label)}
      <input class="mw-input model-row-number" data-price-amount="${key}" inputmode="decimal" autocomplete="off"
        value="${escapeHtml(String(price?.[key] ?? ""))}"${optional ? ` placeholder="${t("workbench.model-price.as-input")}"` : ""}></label>`;
  const currency = price?.currency ?? "CNY";
  const currencies = [...new Set(["CNY", "USD", currency])];
  return `<div class="model-row" data-price-fields>
    <label class="model-row-flag">${t("workbench.model-price.currency")}
      <select class="mw-select" data-price-currency>${currencies.map(code => `<option${code === currency ? " selected" : ""}>${escapeHtml(code)}</option>`).join("")}</select></label>
    ${amount("input", t.text("workbench.model-price.input"))}
    ${amount("output", t.text("workbench.model-price.output"))}
    ${amount("cache_read", t.text("workbench.model-price.cache-read"), true)}
    ${amount("cache_write", t.text("workbench.model-price.cache-write"), true)}
  </div>`;
}

export function renderPriceEditor(price?: ModelPrice, template?: string | null): string {
  const suggested = price && template;
  const body = `${suggested ? `<p class="model-field-note" data-price-reference>${template === "deepseek"
      ? t("workbench.model-price.off-peak") : t("workbench.model-price.standard")}</p>` : ""}
    ${renderPriceFields(price)}
    <p class="model-field-note">${t("workbench.model-price.explain")}
      <button type="button" class="mw-btn mw-btn--link" data-price-clear>${t("workbench.model-price.clear")}</button></p>
  `;
  return renderCollapsible({ summary: t.text("workbench.model-price.per-million"), body, open: Boolean(suggested), attrs: { "data-model-price": "" } });
}
