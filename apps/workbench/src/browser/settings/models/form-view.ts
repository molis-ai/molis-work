import {
  type ModelChoiceSetting,
  isModelPrice,
  PRICED_MODEL_API_FORMATS,
  type ModelPrice,
} from "@molis-ai/molis-work-contracts/services/models";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import { updateConnectionProgress, type ConnectionProgressState } from "../../service-connection-item.js";
import { actionButton, element as el, type ModelOptions } from "../elements.js";

export type Control = HTMLButtonElement | HTMLInputElement | HTMLSelectElement;

export interface ReleasedKey {
  connection_id: string;
  revision: string;
}

export type Choice = { key: string; revision: string; value: ModelChoiceSetting };
export type ChoiceBinding = {
  recheck(): void;
  resume(): void;
  observe(choice: Choice, related: boolean): void;
  invalidateAfter(revision: number): void;
  sync(receipt?: Choice, origin?: HTMLSelectElement, snapshot?: Promise<Choice>): Promise<boolean>;
  redraw(): void;
  editing(): boolean;
  resetEditor(): void;
  cancelUndo(): void;
};

export interface ModelViewHooks {
  current(view: ModelView): boolean;
  readPage(query?: string): Promise<HTMLElement | null>;
  afterRefresh(root: HTMLElement): void;
  applyManagedPage(root: HTMLElement, replacement: HTMLElement): void;
  judgmentKey(root: HTMLElement): HTMLInputElement | null;
  resumeCredits(view: ModelView, fresh?: boolean): Promise<void>;
  reconcileList(view: ModelView): Promise<void>;
}

interface CreditRead {
  card: HTMLElement;
  acceptedAt?: number;
  loading: boolean;
}

export interface PendingWrite {
  query: string;
  mode?: "managed";
  applied(): void;
}

export interface ModelView {
  choices: Partial<Record<"default" | "image", ChoiceBinding>>;
  root: HTMLElement;
  session: string | null;
  watching?: boolean;
  generation: number;
  reading: boolean;
  credits?: CreditRead;
  pendingWrite?: PendingWrite;
  needsChoices?: boolean;
  listLoading?: number;
  listWrites: number;
  listRead: number;
  fields: ReturnType<typeof modelFields>;
  options: ModelOptions;
  otherTabs: BroadcastChannel | null;
  busy: boolean;
  dirty: boolean;
  edits: number;
  visit: number;
  recheck?: ReturnType<typeof setTimeout>;
  locked: Control[];
  status(text: string, failed?: boolean, undo?: () => Promise<void>): void;
  showFailure(error: unknown): void;
  keyControl(): HTMLInputElement | HTMLSelectElement;
  clearRefusal(): void;
  progress(at: number, state: ConnectionProgressState): void;
  markEdited(): void;
  showPrices(): void;
  showOptions(row: HTMLElement, open: boolean): void;
  picks(): HTMLButtonElement[];
  ids(): HTMLInputElement[];
  focusDraft(): void;
  focusProvider(id: string): void;
  choose(show: boolean, group?: string): void;
  markListed(): void;
  pick(id: string): void;
  refresh(query?: string, mode?: "manual" | "discard" | "managed"): Promise<boolean>;
  released(key?: ReleasedKey, name?: string): void;
  begin(managed?: boolean): void;
  unlock(): void;
}

export function priceOf(row: HTMLElement, required = false): { price?: ModelPrice; invalid?: HTMLInputElement } {
  const fields = [...row.querySelectorAll<HTMLInputElement>("[data-price-amount]")];
  if (!required && fields.every((field) => !field.value.trim())) return {};
  const amounts: Record<string, number> = {};
  for (const field of fields) {
    const name = field.dataset.priceAmount!;
    const value = field.value.trim();
    if (!value && (name === "cache_read" || name === "cache_write")) continue;
    // Decimal syntax only. A blank required tier, hexadecimal or non-finite input must never become a free tier.
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) || !Number.isFinite(Number(value)))
      return { invalid: field };
    amounts[name] = Number(value);
  }
  const price = { currency: row.querySelector<HTMLSelectElement>("[data-price-currency]")!.value, ...amounts };
  return isModelPrice(price) ? { price } : { invalid: fields[0]! };
}

export function clearPrice(editor: HTMLElement): void {
  editor.querySelector("[data-price-reference]")?.remove();
  for (const field of editor.querySelectorAll<HTMLInputElement>("[data-price-amount]")) field.value = "";
}

/** A suggested rate is for the template's exact model only. Never clear a person's edits. */
export function discardReference(scope: HTMLElement): void {
  for (const note of scope.querySelectorAll<HTMLElement>("[data-price-reference]")) {
    clearPrice(note.closest<HTMLElement>("[data-model-price]")!);
  }
}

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
  const noKey = () => Boolean(find<HTMLInputElement>("[data-model-no-key]")?.checked);
  const canPrice = () => !noKey() && PRICED_MODEL_API_FORMATS.some((format) => format === find<HTMLSelectElement>("[data-model-api-format]")?.value);
  const thinking = () => {
    const mode = find<HTMLSelectElement>("[data-model-thinking]")?.value;
    return mode === "budget"
      ? { type: "enabled", budget_tokens: Number(find<HTMLInputElement>("[data-model-thinking-budget]")?.value) }
      : mode;
  };
  const credential = () => {
    if (noKey()) return {};
    const field = find<HTMLElement>("[data-model-key-field]");
    const key = field && !field.hidden ? find<HTMLInputElement>("[data-model-api-key]")?.value.trim() : "";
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
      const compact = row.querySelector<HTMLInputElement>("[data-model-compact]")!;
      return {
        ...rest,
        ...(model_id === record.model_id && typeof display_name === "string" ? { display_name } : {}),
        model_id,
        enabled: row.querySelector<HTMLInputElement>("[data-model-enabled]")!.checked,
        reasoning_effort: Boolean(row.querySelector<HTMLInputElement>("[data-model-effort]")?.checked),
        thinking_off: Boolean(row.querySelector<HTMLInputElement>("[data-model-no-thinking]")?.checked),
        vision: { true: true, false: false }[row.querySelector<HTMLSelectElement>("[data-model-vision]")!.value as "true" | "false"],
        price: canPrice() ? priceOf(row).price : undefined,
        context_tokens: windowOf(row),
        max_output_tokens: maxOutputOf(row),
        compact_at_percent: compact.value ? compact.valueAsNumber : undefined,
      };
    }),
    ...credential(),
  });
  const invalidField = () => {
    const rows = [...root.querySelectorAll<HTMLElement>("[data-model-rows] [data-model-row]")];
    if (canPrice()) {
      for (const row of rows) {
        const { invalid } = priceOf(row);
        if (!invalid) continue;
        invalid.closest("details")!.open = true;
        return [invalid, globalThis.t.text("workbench.model-provider-setup.error.model-price")] as const;
      }
    }
    return rows
      .map((row): [HTMLInputElement, string] | undefined =>
        Number.isNaN(windowOf(row))
          ? [row.querySelector<HTMLInputElement>("[data-model-window]")!, globalThis.t.text("workbench.settings-models.max-window-invalid")]
          : Number.isNaN(maxOutputOf(row))
            ? [row.querySelector<HTMLInputElement>("[data-model-max-output]")!, globalThis.t.text("workbench.settings-models.max-output-invalid")]
            : row.querySelector<HTMLInputElement>("[data-model-compact]")!.checkValidity()
              ? undefined
              : [row.querySelector<HTMLInputElement>("[data-model-compact]")!, globalThis.t.text("workbench.settings-models.compaction-rate-invalid")],
      )
      .find(Boolean);
  };
  return { find, noKey, canPrice, credential, snapshotProvider, invalidField };
}

export function createModelView(root: HTMLElement, options: ModelOptions, otherTabs: BroadcastChannel | null, hooks: ModelViewHooks): ModelView {
  const { current, readPage, judgmentKey, applyManagedPage, resumeCredits, reconcileList } = hooks;
  const fields = modelFields(root);
  const { find, noKey, canPrice } = fields;
  const view: ModelView = {
    choices: {},
    root,
    session: molisWorkRequest.token() || null,
    generation: 0,
    listWrites: 0,
    listRead: 0,
    reading: false,
    fields,
    options,
    otherTabs,
    busy: false,
    dirty: false,
    edits: 0,
    visit: 0,
    locked: [],
    status(text, failed, undo) {
      const line = find("[data-model-status]");
      line.replaceChildren(document.createTextNode(text));
      if (undo) {
        const btn = actionButton(globalThis.t.text("common.control.undo"), "ghost");
        btn.dataset.modelUndoRemove = "";
        btn.addEventListener("click", () => void undo());
        line.append(document.createTextNode(" "), btn);
      }
      line.toggleAttribute("data-failed", Boolean(failed));
      line.setAttribute("aria-live", failed ? "assertive" : "polite");
      if (failed) line.scrollIntoView({ block: "nearest" });
    },
    showFailure(error) {
      view.status("", true);
      molisWorkRequest.show(find("[data-model-status]"), error, globalThis.t.text("workbench.settings-models.operation-failed-input-preserved"));
    },
    keyControl() {
      const field = find<HTMLElement>("[data-model-key-field]");
      return field && !field.hidden ? find<HTMLInputElement>("[data-model-api-key]") : find<HTMLSelectElement>("[data-model-connection]");
    },
    clearRefusal() {
      root.querySelectorAll<HTMLElement>("[data-model-key-error]").forEach((node) => node.remove());
      root.querySelectorAll<HTMLElement>("[aria-invalid]").forEach((node) => node.removeAttribute("aria-invalid"));
    },
    progress(at, state) {
      const node = find("[data-connection-progress]");
      if (!node) return;
      if (state === "running") find("[data-model-check-progress]").hidden = false;
      updateConnectionProgress(node, { at, state });
    },
    markEdited() {
      view.edits += 1;
      view.dirty = true;
      cancelRecheck(view);
      for (const node of root.querySelectorAll<HTMLElement>("[data-model-limited], [data-model-check-progress]")) node.hidden = true;
    },
    showPrices() {
      const hidden = !canPrice();
      for (const editor of root.querySelectorAll<HTMLElement>("[data-model-price]")) editor.hidden = hidden;
    },
    showOptions(row, open) {
      row.querySelector<HTMLElement>(".model-options")!.hidden = !open;
      row.querySelector("[data-model-options-toggle]")!.setAttribute("aria-expanded", String(open));
    },
    picks: () => [...root.querySelectorAll<HTMLButtonElement>("[data-model-pick]")],
    ids: () => [...root.querySelectorAll<HTMLInputElement>("[data-model-rows] [data-model-id]")],
    focusDraft() {
      const first = find<HTMLInputElement>(".model-form :is([data-model-name], [data-model-base-url]):not(.model-advanced *)");
      (first ?? (noKey() ? view.ids()[0] ?? find("[data-model-add]") : view.keyControl()))?.focus();
      if (first?.matches("[data-model-name]")) first.select();
    },
    focusProvider(id) {
      const rows = [...root.querySelectorAll<HTMLButtonElement>("[data-model-provider]")];
      (rows.find((row) => row.dataset.modelProvider === id) ?? rows[0] ?? find("[data-model-template]"))?.focus();
    },
    choose(show, group) {
      root.querySelectorAll<HTMLElement>("[data-model-selection]").forEach((node) => { node.hidden = !show; });
      root.querySelectorAll<HTMLElement>("[data-model-main]").forEach((node) => { node.hidden = show; });
      if (show) {
        const selected = find('[data-model-template][aria-pressed="true"]');
        const manual = find("[data-model-add-provider]");
        const asked = group ? find(`.model-templates--${group} [data-model-template]`) : null;
        (asked ?? selected ?? (find("[data-model-draft]") ? manual : find("[data-model-template]") ?? manual))?.focus();
      } else if (find("[data-model-draft]")) view.focusDraft();
      else find("[data-model-choose]")?.focus();
    },
    markListed() {
      const listed = view.ids().map((input) => input.value.trim());
      view.picks().forEach((o) => o.setAttribute("aria-selected", String(listed.includes(o.dataset.modelPick!))));
    },
    pick(id) {
      if (view.ids().some((input) => input.value.trim() === id))
        return view.status(globalThis.t.text("workbench.settings-models.model-already-list", { model: id }));
      let input = view.ids().find((field) => !field.value.trim());
      if (!input) {
        find("[data-model-rows]").append(find<HTMLTemplateElement>("[data-model-row-template]").content.cloneNode(true));
        input = view.ids().at(-1)!;
      }
      input.value = id;
      view.showPrices();
      view.markEdited();
      view.markListed();
      view.status(globalThis.t.text("workbench.settings-models.added-model-save-use", { model: id }));
    },
    async refresh(query = "", mode) {
      if (!current(view) || (view.dirty && mode !== "discard")) return false;
      // The inline judgment key has its own submit path and never marks the provider dirty.
      const editingKey = () => mode !== "managed" && judgmentKey(root)?.value;
      if (editingKey()) {
        view.status(globalThis.t.text("workbench.settings-models.save-discard-changes-before-switching"), true);
        return false;
      }
      const { edits, dirty } = view;
      const card = find("[data-managed-track]");
      const detail = find("[data-model-detail]");
      const generation = ++view.generation;
      const covered = view.listWrites;
      view.reading = true;
      if (card && view.credits?.loading) view.credits = { card, loading: false };
      cancelRecheck(view);
      let replacement: HTMLElement | null = null;
      try {
        replacement = await readPage(query);
      } finally {
        if (generation === view.generation) {
          view.reading = false;
          // A failed page read leaves the original card in place. Its older read can no longer commit.
          if (!replacement && card && card === find("[data-managed-track]") && edits === view.edits && dirty === view.dirty) {
            void resumeCredits(view, mode === "manual");
          }
        }
      }
      if (!current(view) || view.generation !== generation || edits !== view.edits || dirty !== view.dirty ||
          card !== find("[data-managed-track]") || detail !== find("[data-model-detail]") || editingKey()) return false;
      if (!replacement) throw new Error(globalThis.t.text("workbench.settings-models.model-settings-page-incomplete"));
      cancelRecheck(view);
      view.edits += 1;
      if (mode === "managed") applyManagedPage(root, replacement);
      else {
        for (const binding of Object.values(view.choices)) binding.resetEditor();
        root.replaceChildren(...replacement.childNodes);
        view.showPrices();
        hooks.afterRefresh(root);
      }
      view.dirty = false;
      view.credits = undefined;
      if (!query && root.querySelector("[data-model-uses]")) view.listRead = covered;
      for (const binding of Object.values(view.choices)) binding.recheck();
      if (view.listWrites > covered) queueMicrotask(() => void reconcileList(view));
      void resumeCredits(view, mode === "manual");
      return true;
    },
    released(key, name) {
      const box = find("[data-model-released]");
      if (!box || !key) return;
      box.dataset.connection = key.connection_id;
      box.dataset.revision = key.revision;
      box.hidden = false;
      box.querySelector("p")!.textContent = name
        ? globalThis.t.text("workbench.settings-models.remove-saved-key-prompt", { name })
        : globalThis.t.text("workbench.settings-models.previous-key-no-longer-used-any-model-still");
    },
    begin(managed) {
      view.busy = true;
      root.setAttribute("aria-busy", "true");
      const key = managed && judgmentKey(root);
      view.locked = [...root.querySelectorAll<Control>("button,input,select")].filter((control) => !control.disabled && control !== key);
      view.locked.forEach((control) => { control.disabled = true; });
    },
    unlock() {
      view.busy = false;
      root.removeAttribute("aria-busy");
      view.locked.forEach((control) => { if (root.contains(control)) control.disabled = false; });
      view.locked = [];
      if (!view.pendingWrite) void reconcileList(view);
    },
  };
  return view;
}

const manualCheck = () => globalThis.t.text("workbench.settings-models.recheck-manually");

export function cancelRecheck(view: ModelView) {
  if (view.recheck === undefined) return;
  clearTimeout(view.recheck);
  view.recheck = undefined;
  const note = view.fields.find("[data-model-limited]:not([hidden]) p");
  if (note) note.textContent = manualCheck();
}

export function handleRefused(view: ModelView, failure: unknown, retry?: () => void) {
  const { find, noKey } = view.fields;
  const error = failure as Partial<UiRequestFailure>;
  const name = find<HTMLInputElement>("[data-model-name]")?.value.trim() || "";
  const detail = find("[data-model-detail]");
  const kept = detail.hasAttribute("data-model-saved");
  const unsaved = kept
    ? globalThis.t.text("workbench.settings-models.nothing-was-saved-current-setup-keeps-working")
    : globalThis.t.text("workbench.settings-models.not-saved-yet-what-typed-still-here");
  if (error?.code === "model_provider.key_rejected") {
    view.progress(0, "failed");
    const select = find<HTMLSelectElement>("[data-model-connection]");
    const typed = find<HTMLInputElement>("[data-model-key-field]:not([hidden]) [data-model-api-key]")?.value.trim();
    const saved = JSON.parse(detail.dataset.modelRestore || "{}") as { connection_id?: string; auth_mode?: string };
    const selected = Boolean(select?.value && select.value !== saved.connection_id);
    const keyless = noKey();
    const control = keyless ? find<HTMLInputElement>("[data-model-no-key]") : view.keyControl();
    const advanced = control.closest<HTMLDetailsElement>("details.model-advanced");
    const reveal = advanced && !advanced.open;
    if (reveal) advanced.open = true;
    const first = !kept || saved.auth_mode === "none";
    const note = el(
      "p",
      "mw-field__error",
      keyless ? globalThis.t.text("workbench.settings-models.name-refused-without-key", { name })
        : selected ? globalThis.t.text("workbench.settings-models.name-refused-selected-key", { name })
        : first ? globalThis.t.text("workbench.settings-models.name-refused-key-may-have-expired-been-copied", { name })
        : typed ? globalThis.t.text("workbench.settings-models.name-refused-new-key-current-key-keeps-working", { name })
        : globalThis.t.text("workbench.settings-models.name-refused-key-uses-now-may-have-expired", { name }),
    );
    note.setAttribute("role", "alert");
    note.dataset.modelKeyError = "";
    control.setAttribute("aria-invalid", "true");
    control.closest<HTMLElement>(".model-field")!.append(note);
    // The switch may be inside a folded section. Wait for it to open without stealing focus from a later edit.
    const before = document.activeElement;
    const { visit } = view;
    const focus = () => {
      if (visit === view.visit && note.isConnected && note.checkVisibility() && document.activeElement === before) control.focus();
    };
    if (reveal) {
      const shown = new ResizeObserver(() => {
        shown.disconnect();
        focus();
      });
      shown.observe(note);
    } else setTimeout(focus);
    return view.status(keyless || selected || first || typed ? unsaved : globalThis.t.text("workbench.settings-models.nothing-was-saved"), true);
  }
  if (error?.code === "model_provider.rate_limited") {
    view.progress(1, "hold");
    cancelRecheck(view);
    const box = find("[data-model-limited]");
    box.querySelector("strong")!.textContent = globalThis.t.text("workbench.settings-models.name-says-too-many-requests-out-credit", { name });
    box.hidden = false;
    const note = box.querySelector("p")!;
    if (retry && box.checkVisibility()) {
      const wait = 60_000;
      const time = globalThis.t.text("common.generated.formatted", {
        value: { kind: "date", at: new Date(Date.now() + wait).toISOString(), style: "time" },
      });
      note.textContent = globalThis.t.text("workbench.settings-models.services-side-not-something-typed-wrong-checks-again", { minutes: 1, time });
      const timer = setTimeout(() => {
        if (view.recheck !== timer) return;
        cancelRecheck(view);
        if (box.isConnected && box.checkVisibility() && !box.closest("[hidden], [inert]")) retry();
      }, wait);
      view.recheck = timer;
    } else note.textContent = manualCheck();
    return view.status(unsaved, true);
  }
  view.progress(1, "failed");
  view.showFailure(error);
}
