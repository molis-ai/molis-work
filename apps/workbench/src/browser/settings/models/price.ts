import { isModelPrice, type ModelPrice } from "@molis-ai/molis-work-contracts/modules/model-providers";

export function priceOf(row: HTMLElement, required = false): { price?: ModelPrice; invalid?: HTMLInputElement } {
  const fields = [...row.querySelectorAll<HTMLInputElement>("[data-price-amount]")];
  if (!required && fields.every(field => !field.value.trim())) return {};
  const amounts: Record<string, number> = {};
  for (const field of fields) {
    const name = field.dataset.priceAmount!;
    const value = field.value.trim();
    if (!value && (name === "cache_read" || name === "cache_write")) continue;
    // Decimal syntax only. A blank required tier, hexadecimal or non-finite input must never become a free tier.
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value))) return { invalid: field };
    amounts[name] = Number(value);
  }
  const price = { currency: row.querySelector<HTMLSelectElement>("[data-price-currency]")!.value, ...amounts };
  return isModelPrice(price) ? { price } : { invalid: fields[0]! };
}

/** A suggested rate is for the template's exact model only. Never clear a person's edits. */
export function discardReference(scope: HTMLElement): void {
  for (const note of scope.querySelectorAll<HTMLElement>("[data-price-reference]")) {
    const editor = note.closest<HTMLElement>("[data-model-price]")!;
    clearPrice(editor);
  }
}

export function clearPrice(editor: HTMLElement): void {
  editor.querySelector("[data-price-reference]")?.remove();
  for (const field of editor.querySelectorAll<HTMLInputElement>("[data-price-amount]")) field.value = "";
}
