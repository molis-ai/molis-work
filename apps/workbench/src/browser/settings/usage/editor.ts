import type { ModelPrice, ModelPriceChoice } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { runBusy } from "../../busy.js";
import { priceOf } from "../models/price.js";
import { readPrices, text } from "./common.js";

function samePrice(saved: ModelPrice | undefined, sent: ModelPrice): boolean {
  return !!saved && saved.currency === sent.currency && saved.input === sent.input && saved.output === sent.output
    && saved.cache_read === sent.cache_read && saved.cache_write === sent.cache_write;
}

/** Only one unpriced model is ever offered. The Host checks that the same model is still the sole match. */
export function priceEditor(root: HTMLElement, refresh: () => void) {
  const dialog = root.querySelector<HTMLDialogElement>(".usage-editor")!;
  const form = dialog.querySelector("form")!;
  const error = dialog.querySelector<HTMLElement>("[data-usage-price-error]")!;
  const save = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const cancel = dialog.querySelector<HTMLButtonElement>("[data-usage-cancel]")!;
  let editing: ModelPriceChoice | undefined, busy = false;
  const close = () => {
    editing = undefined;
    if (dialog.open) dialog.close();
    form.reset();
    dialog.querySelector("h2")!.textContent = "";
    error.replaceChildren();
  };
  const open = (choice: ModelPriceChoice, anchor: HTMLElement) => {
    if (busy || choice.price || choice.local) return;
    editing = choice;
    dialog.querySelector("h2")!.textContent = choice.model_id + " · " + choice.provider_name;
    dialog.removeAttribute("style");
    dialog.showModal();
    // Keep the editor next to its row when space permits. A short viewport uses the centered, scrollable dialog.
    const rect = anchor.getBoundingClientRect(), { offsetWidth: width, offsetHeight: height } = dialog;
    const above = rect.top - height - 8;
    if (above >= 16 || rect.bottom + height + 24 <= innerHeight) {
      dialog.style.margin = "0";
      dialog.style.left = `${Math.max(16, Math.min(rect.right - width, innerWidth - width - 16))}px`;
      dialog.style.top = `${above >= 16 ? above : rect.bottom + 8}px`;
    }
    dialog.querySelector<HTMLInputElement>("input")!.focus();
  };
  cancel.addEventListener("click", close);
  dialog.addEventListener("cancel", event => { event.preventDefault(); if (!busy) close(); });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (!editing || busy) return;
    const { price, invalid } = priceOf(form, true);
    if (!price) {
      error.textContent = text("workbench.model-provider-setup.error.model-price");
      invalid?.focus();
      return;
    }
    const target = editing;
    const { provider_id, model_id, protocol, updated_at } = target;
    const inputs = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select"), cancel];
    busy = true;
    inputs.forEach(field => { field.disabled = true; });
    error.replaceChildren();
    try {
      await runBusy(save, async () => {
        try {
          await molisWorkRequest("/api/settings/models/" + encodeURIComponent(provider_id) + "/price", {
            body: { model_id, protocol, updated_at, price }, fallback: text("workbench.settings-usage.save-failed"),
          });
        } catch (failure) {
          // A lost reply may still mean a committed price. Read it back before offering another save.
          if (editing !== target) return;
          const rows = await readPrices().catch(() => []);
          const saved = rows.find(row => row.provider_id === provider_id && row.model_id === model_id && row.protocol === protocol);
          if (!samePrice(saved?.price, price)) throw failure;
        }
        if (editing !== target) return;
        close();
        refresh();
      });
    } catch (failure) {
      if (editing === target) molisWorkRequest.show(error, failure, text("workbench.settings-usage.save-failed"));
    } finally {
      busy = false;
      inputs.forEach(field => { field.disabled = false; });
    }
  });
  return { open, close };
}
