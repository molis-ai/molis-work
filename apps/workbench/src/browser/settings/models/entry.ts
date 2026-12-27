import {
  DEFAULT_MODEL_SETTING,
  IMAGE_MODEL_SETTING,
  type ModelChoiceSetting,
  isModelPrice,
  MODEL_FALLBACK_SETTING as FALLBACK_KEY,
  PRICED_MODEL_API_FORMATS,
  TEXT_MODEL_API_FORMATS,
  type ModelApiFormat,
  type ModelFallbackSetting,
  type ModelPrice,
} from "@molis-ai/molis-work-contracts/services/models";
import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";
import { updateConnectionProgress, type ConnectionProgressState } from "../../service-connection-item.js";
import { actionButton, element as el, type ModelOptions } from "../elements.js";
import { bindJudgmentModel } from "../judgment-model.js";
import { chooseModel } from "../model-choice.js";

type Control = HTMLButtonElement | HTMLInputElement | HTMLSelectElement;
interface ReleasedKey {
  connection_id: string;
  revision: string;
}
interface SavedProvider {
  checked: boolean;
  provider: { api_format: ModelApiFormat };
  first_model_ready?: boolean;
  /** Platform credits are on: a call that names no model does not use this service. */
  platform_credits?: boolean;
  health?: { status: string };
  released_key?: ReleasedKey;
}
interface Preference {
  key: string;
  revision: string;
  state: string;
  value: ModelFallbackSetting;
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

function clearPrice(editor: HTMLElement): void {
  editor.querySelector("[data-price-reference]")?.remove();
  for (const field of editor.querySelectorAll<HTMLInputElement>("[data-price-amount]")) field.value = "";
}

/** A suggested rate is for the template's exact model only. Never clear a person's edits. */
function discardReference(scope: HTMLElement): void {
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

function modelFields(root: HTMLElement) {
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

/**
 * What a use that names no model goes to (`use`: writing and working, or pictures): picked in its line, kept at once, and taken back from the
 * toast. The page is read again, since other lines name the model too.
 */
function bindModelUse(root: HTMLElement, refresh: () => Promise<void>, use: "default" | "image", setting: typeof DEFAULT_MODEL_SETTING | typeof IMAGE_MODEL_SETTING, said: (model: string) => string) {
  root.addEventListener("change", (event) => {
    const pick = (event.target as Element).closest<HTMLSelectElement>(`[data-model-${use}-choice]`);
    if (!pick) return;
    const [provider_id, model_id] = JSON.parse(pick.value) as [string, string], model = pick.selectedOptions[0]!.text;
    const error = root.querySelector<HTMLElement>(`[data-model-${use}-error]`)!;
    const put = async (value: ModelChoiceSetting) => {
      const before = await chooseModel(setting, value);
      await refresh();
      root.querySelector<HTMLElement>(`[data-model-${use}-choice]`)?.focus({ preventScroll: true });
      return before;
    };
    error.hidden = pick.disabled = true;
    put({ provider_id, model_id }).then(
      (before) => window.molisToast?.(said(model), { undo: () => void put(before).catch(failed) }),
      failed,
    );
    function failed(failure: unknown) {
      pick!.disabled = false;
      pick!.value = [...pick!.options].find((option) => option.defaultSelected)?.value ?? "";
      const line = root.querySelector<HTMLElement>(`[data-model-${use}-error]`) ?? error;
      line.hidden = false;
      molisWorkRequest.show(line, failure);
    }
  });
}

async function readPage(query = ""): Promise<HTMLElement | null> {
  const text = await molisWorkRequest<string>("/settings/models" + query, { as: "text", fallback: globalThis.t.text("workbench.settings-models.cannot-load-model-settings") });
  return new DOMParser().parseFromString(text, "text/html").querySelector<HTMLElement>("[data-model-settings]");
}

// 备用模型 (104-1): read from and written through the model preferences.
function bindFallback(root: HTMLElement) {
  const fallback = root.querySelector<HTMLElement>("[data-model-fallback]");
  if (!fallback) return;
  const path = "/api/settings/model-preferences";
  const choice = fallback.querySelector<HTMLSelectElement>("[data-model-fallback-choice]")!;
  const note = fallback.querySelector<HTMLElement>("[data-model-fallback-note]")!;
  const error = fallback.querySelector<HTMLElement>("[data-model-fallback-error]")!;
  const confirm = fallback.querySelector<HTMLDialogElement>("[data-model-fallback-confirm]")!;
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
          key: FALLBACK_KEY,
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
    (result) => paint(result.values.find((item) => item.key === FALLBACK_KEY)),
    fail,
  );
  choice.addEventListener("change", () => {
    const option = choice.selectedOptions[0];
    if (!option.value) return void write({});
    confirm.querySelector<HTMLElement>("[data-model-fallback-backup-name]")!.textContent = option.textContent;
    confirm.querySelector<HTMLElement>("[data-model-fallback-receiver]")!.textContent =
      option.dataset.service + " · " + option.dataset.origin;
    confirm.returnValue = "";
    confirm.showModal();
  });
  confirm.addEventListener("close", () => {
    const option = choice.selectedOptions[0];
    if (confirm.returnValue !== "confirm" || !option?.value) return paint(saved);
    const [provider_id, model_id] = JSON.parse(option.value) as [string, string];
    void write({ provider_id, model_id, confirmed_origin: option.dataset.origin! });
  });
}

// What turns dictation into text (120-2): the choice is the person's own permission, read and written through `/api/voice/settings`.
function bindVoiceService(root: HTMLElement) {
  const section = root.querySelector<HTMLElement>("[data-model-voice]");
  if (!section) return;
  const path = "/api/voice/settings", readText = globalThis.t.text;
  const choice = section.querySelector<HTMLSelectElement>("[data-model-voice-choice]")!;
  const note = section.querySelector<HTMLElement>("[data-model-voice-note]")!;
  const error = section.querySelector<HTMLElement>("[data-model-voice-error]")!;
  const confirm = section.querySelector<HTMLDialogElement>("[data-model-voice-confirm]")!;
  let now: VoiceSettings | undefined;
  const wanted = () => now?.services[Number(choice.value || "-1")];
  const paint = (settings: VoiceSettings) => {
    now = settings;
    const { availability, chosen, services, device } = settings;
    const gone = !availability.available && availability.problem === "service_unavailable";
    section.hidden = !services.length && !gone;
    note.hidden = !gone;
    // The choice that no longer holds is named by neither row, so that this Mac can be picked in its place.
    const lost = gone ? [Object.assign(new Option(readText("workbench.settings-models.voice-none"), "lost", true, true), { disabled: true })] : [];
    choice.replaceChildren(...lost, new Option(readText(device ? "common.voice.this-computer" : "workbench.settings-models.voice-none"), ""),
      ...services.map((service, index) => new Option(service.title, String(index))));
    const at = chosen ? services.findIndex((service) => service.provider_id === chosen.provider_id && service.model_id === chosen.model_id) : -1;
    choice.value = gone ? "lost" : at < 0 ? "" : String(at);
    choice.disabled = false;
  };
  const fail = (failure: unknown) => {
    section.hidden = error.hidden = false;
    molisWorkRequest.show(error, failure);
  };
  const write = (service: VoiceSettings["chosen"]) => {
    error.hidden = choice.disabled = true;
    molisWorkRequest<VoiceSettings>(path, { body: { service } }).then(paint, (failure: unknown) => {
      if (now) paint(now);
      fail(failure);
    });
  };
  molisWorkRequest<VoiceSettings>(path, { method: "GET" }).then(paint, fail);
  choice.addEventListener("change", () => {
    const service = wanted();
    if (!service) return write(null);
    confirm.querySelector<HTMLElement>("[data-model-voice-what]")!.textContent = readText("common.voice.service-text", {
      address: new URL(service.origin).host,
      service: service.title,
    });
    confirm.returnValue = "";
    confirm.showModal();
  });
  confirm.addEventListener("close", () => {
    const service = wanted();
    if (confirm.returnValue === "confirm" && service) write(service);
    else if (now) paint(now);
  });
}

const mutate = <T>(path: string, body: unknown, method: "POST" | "DELETE" = "POST") =>
  molisWorkRequest<T>("/api/settings/models/" + path, {
    method,
    body,
    fallback: globalThis.t.text("workbench.settings-models.model-settings-operation-failed"),
  });

const bound = new WeakSet<HTMLElement>();

interface ModelView {
  root: HTMLElement;
  fields: ReturnType<typeof modelFields>;
  options: ModelOptions;
  otherTabs: BroadcastChannel | null;
  busy: boolean;
  dirty: boolean;
  edits: number;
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
  refresh(query?: string): Promise<void>;
  released(key?: ReleasedKey): void;
  begin(): void;
  unlock(): void;
}

function createModelView(root: HTMLElement, options: ModelOptions, otherTabs: BroadcastChannel | null): ModelView {
  const fields = modelFields(root);
  const { find, noKey, canPrice } = fields;
  const view: ModelView = {
    root,
    fields,
    options,
    otherTabs,
    busy: false,
    dirty: false,
    edits: 0,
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
      if (view.recheck !== undefined) {
        clearTimeout(view.recheck);
        view.recheck = undefined;
      }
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
    async refresh(query = "") {
      clearTimeout(view.recheck);
      view.recheck = undefined;
      view.edits += 1;
      const replacement = await readPage(query);
      if (!replacement) throw new Error(globalThis.t.text("workbench.settings-models.model-settings-page-incomplete"));
      clearTimeout(view.recheck);
      view.recheck = undefined;
      view.edits += 1;
      root.replaceChildren(...replacement.childNodes);
      view.showPrices();
      bindFallback(root);
      bindVoiceService(root);
      view.dirty = false;
    },
    released(key) {
      const box = find("[data-model-released]");
      if (!box || !key) return;
      box.dataset.connection = key.connection_id;
      box.dataset.revision = key.revision;
      box.hidden = false;
      box.querySelector("p")!.textContent = globalThis.t.text(
        "workbench.settings-models.previous-key-no-longer-used-any-model-still",
      );
    },
    begin() {
      view.busy = true;
      root.setAttribute("aria-busy", "true");
      view.locked = [...root.querySelectorAll<Control>("button,input,select")].filter((control) => !control.disabled);
      view.locked.forEach((control) => { control.disabled = true; });
    },
    unlock() {
      view.busy = false;
      root.removeAttribute("aria-busy");
      view.locked.forEach((control) => { if (control.isConnected) control.disabled = false; });
    },
  };
  return view;
}

function handleRefused(view: ModelView, failure: unknown) {
  const { find } = view.fields;
  const error = failure as Partial<UiRequestFailure>;
  const name = find<HTMLInputElement>("[data-model-name]")?.value || "";
  const kept = find("[data-model-detail]")?.hasAttribute("data-model-saved");
  const unsaved = kept
    ? globalThis.t.text("workbench.settings-models.nothing-was-saved-current-setup-keeps-working")
    : globalThis.t.text("workbench.settings-models.not-saved-yet-what-typed-still-here");
  if (error?.code === "model_provider.key_rejected") {
    view.progress(0, "failed");
    const select = find<HTMLSelectElement>("[data-model-connection]");
    const typed = find<HTMLInputElement>("[data-model-key-field]:not([hidden]) [data-model-api-key]")?.value.trim();
    const replacing =
      !kept ||
      Boolean(typed) ||
      Boolean(select?.value && select.value !== (select.querySelector<HTMLOptionElement>("option[selected]")! ?? select.options[0])?.value);
    const control = view.keyControl();
    const note = el(
      "p",
      "mw-field__error",
      !kept
        ? globalThis.t.text("workbench.settings-models.name-refused-key-may-have-expired-been-copied", { name })
        : replacing
          ? globalThis.t.text("workbench.settings-models.name-refused-new-key-current-key-keeps-working", { name })
          : globalThis.t.text("workbench.settings-models.name-refused-key-uses-now-may-have-expired", { name }),
    );
    note.setAttribute("role", "alert");
    note.dataset.modelKeyError = "";
    control?.setAttribute("aria-invalid", "true");
    control?.closest<HTMLElement>(".model-field")?.append(note);
    setTimeout(() => control?.focus());
    return view.status(replacing ? unsaved : globalThis.t.text("workbench.settings-models.nothing-was-saved"), true);
  }
  if (error?.code === "model_provider.rate_limited") {
    view.progress(1, "hold");
    clearTimeout(view.recheck);
    const box = find("[data-model-limited]");
    const seen = view.edits;
    const wait = 60000;
    const providerId = find("[data-model-detail]")?.dataset.modelDetail;
    const time = globalThis.t.text("common.generated.formatted", {
      value: { kind: "date", at: new Date(Date.now() + wait).toISOString(), style: "time" },
    });
    box.querySelector("p")!.textContent = globalThis.t.text(
      "workbench.settings-models.services-side-not-something-typed-wrong-checks-again",
      { minutes: 1, time },
    );
    box.hidden = false;
    view.recheck = setTimeout(() => {
      if (
        view.root.isConnected &&
        box.isConnected &&
        !box.closest("[hidden]") &&
        view.edits === seen &&
        find("[data-model-detail]")?.dataset.modelDetail === providerId
      )
        find("[data-model-recheck]")?.click();
    }, wait);
    return view.status(unsaved, true);
  }
  view.progress(1, "failed");
  view.showFailure(error);
}

async function fetchModelList(view: ModelView, provider: string) {
  const { find, noKey, credential } = view.fields;
  view.begin();
  view.status(globalThis.t.text("workbench.settings-models.asking-service-its-models"));
  const { models = [] } = await mutate<{ models?: { model_id: string; display_name?: string }[] }>(
    encodeURIComponent(provider) + "/models",
    {
      base_url: find<HTMLInputElement>("[data-model-base-url]").value,
      api_format: find<HTMLSelectElement>("[data-model-api-format]").value,
      auth_mode: noKey() ? "none" : "key",
      ...credential(),
    },
  );
  const picker = find("[data-model-picker]");
  const input = picker.querySelector("input")!;
  picker.querySelector<HTMLElement>("[role=listbox]")!.replaceChildren(
    ...models.map((model) => {
      const option = el("button", "", model.model_id, { type: "button" });
      option.setAttribute("role", "option");
      option.dataset.modelPick = model.model_id;
      if (model.display_name) option.append(el("span", "model-picker-name", model.display_name));
      return option;
    }),
  );
  picker.hidden = false;
  input.value = "";
  input.setAttribute("aria-expanded", String(models.length > 0));
  view.markListed();
  view.status(
    models.length
      ? globalThis.t.text("workbench.settings-models.service-offers-count-count-pick-one-add", { count: models.length })
      : globalThis.t.text("workbench.settings-models.service-listed-no-models-type-model-name-instead"),
  );
  if (models.length) setTimeout(() => input.focus());
}

async function saveModelProvider(view: ModelView, detail: HTMLElement, provider: string, query: string, checking: boolean) {
  const { find, noKey, credential, snapshotProvider, invalidField } = view.fields;
  const wrong = invalidField();
  if (wrong) {
    view.status(wrong[1], true);
    view.showOptions(wrong[0].closest<HTMLElement>("[data-model-row]")!, true);
    wrong[0].focus();
    return;
  }
  clearTimeout(view.recheck);
  view.clearRefusal();
  find("[data-model-limited]").hidden = true;
  view.begin();
  view.status(globalThis.t.text(checking ? "workbench.settings-models.checking-connection-then-saving" : "workbench.settings-models.saving"));
  if (checking) view.progress(1, "running");
  else if (detail.hasAttribute("data-model-draft")) find("[data-model-check-progress]").hidden = true;
  const cred = credential();
  const select = find<HTMLSelectElement>("[data-model-connection]");
  const expectedConnection = noKey() || ("api_key" in cred && cred.api_key)
    ? undefined
    : select?.value
      ? select.selectedOptions[0]?.dataset.connectionUpdated || undefined
      : detail.dataset.modelConnectionUpdated || undefined;
  const saved = await mutate<SavedProvider>(encodeURIComponent(provider), {
    ...snapshotProvider(),
    expected_updated_at: detail.dataset.modelUpdated || undefined,
    ...(expectedConnection ? { expected_connection_updated_at: expectedConnection } : {}),
    check_connection: checking,
  });
  view.dirty = false;
  const adding = detail.hasAttribute("data-model-draft");
  await view.refresh(adding ? "" : query);
  if (adding) view.focusProvider(provider);
  view.status(
    globalThis.t.text(
      saved.platform_credits && TEXT_MODEL_API_FORMATS.includes(saved.provider.api_format) ? "workbench.settings-models.saved-platform-credits-on"
        : saved.checked
        ? "workbench.settings-models.connection-check-passed-saved-applies-next-run"
        : "workbench.settings-models.saved-next-run-test-model-verify-its-response",
    ),
  );
  view.released(saved.released_key);
  if (saved.first_model_ready) view.otherTabs?.postMessage("ready");
  tellSaved(view, { first: Boolean(saved.first_model_ready), ready: !saved.platform_credits && saved.health?.status === "ready" && TEXT_MODEL_API_FORMATS.includes(saved.provider.api_format) });
}

/** Tells what waited for a model. It may read the settings again first, so it is not waited for: the page can be used meanwhile. */
function tellSaved(view: ModelView, status: { first: boolean; ready: boolean }) {
  void Promise.resolve(view.options.saved?.(status)).catch(error => view.showFailure(error));
}

/** Turns platform credits on or off, or changes their default model; what waited for a model hears when one is there now. */
async function saveManaged(view: ModelView, change: { active_track?: "managed" | "byok"; model_id?: string }) {
  const { default_ready: ready } = await mutate<{ default_ready: boolean }>("managed", change);
  await view.refresh();
  if (change.active_track === undefined || !ready) return;
  view.otherTabs?.postMessage("ready");
  tellSaved(view, { first: true, ready });
}

async function handleModelClick(view: ModelView, button: HTMLButtonElement) {
  const { root, fields } = view;
  const { find } = fields;
  const detail = find("[data-model-detail]");
  const provider = detail?.dataset.modelDetail!;
  const query = provider ? "?provider=" + encodeURIComponent(provider) : "";
  if (button.matches("[data-price-clear]")) {
    const editor = button.closest<HTMLElement>("[data-model-price]")!;
    clearPrice(editor);
    editor.querySelector("input")!.dispatchEvent(new Event("input", { bubbles: true }));
  } else if (button.matches("[data-model-choose]")) {
    view.choose(true, button.dataset.modelChoose);
  } else if (
    button.matches("[data-model-resume]") ||
    (detail?.hasAttribute("data-model-draft") &&
      (button.matches('[data-model-template][aria-pressed="true"]') ||
        (button.matches("[data-model-add-provider]") && !find('[data-model-template][aria-pressed="true"]'))))
  ) {
    view.choose(false);
  } else if (button.matches("[data-model-options-toggle]")) {
    view.showOptions(button.closest<HTMLElement>("[data-model-row]")!, button.getAttribute("aria-expanded") !== "true");
  } else if (button.matches("[data-model-add]")) {
    find("[data-model-rows]").append(find<HTMLTemplateElement>("[data-model-row-template]").content.cloneNode(true));
    view.showPrices();
    view.ids().at(-1)?.focus();
    view.markEdited();
  } else if (button.matches("[data-model-remove]")) {
    const row = button.closest<HTMLElement>("[data-model-row]")!;
    const neighbour = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    (neighbour?.querySelector<HTMLInputElement>("[data-model-id]") ?? find("[data-model-add]")).focus();
    view.markEdited();
    view.markListed();
  } else if (button.matches("[data-model-pick]")) {
    view.pick(button.dataset.modelPick!);
  } else if (button.matches("[data-model-fetch]")) {
    await fetchModelList(view, provider);
  } else if (button.matches("[data-model-provider-remove]")) {
    const restore = JSON.parse(detail.dataset.modelRestore!) as Record<string, unknown>;
    view.begin();
    const result = await mutate<{ released_key?: ReleasedKey }>(
      encodeURIComponent(provider), { expected_updated_at: detail.dataset.modelUpdated }, "DELETE",
    );
    if (result.released_key?.connection_id) restore.connection_id = result.released_key.connection_id;
    const restoreUpdated = result.released_key?.revision || (restore.connection_id ? detail.dataset.modelConnectionUpdated : "");
    if (restoreUpdated) restore.expected_connection_updated_at = restoreUpdated;
    await view.refresh();
    view.status(globalThis.t.text("workbench.settings-models.provider-removed"), false, async () => {
      view.begin();
      try {
        await mutate(encodeURIComponent(provider), { ...restore, expected_updated_at: null });
        await view.refresh("?provider=" + encodeURIComponent(provider));
        view.status(globalThis.t.text("workbench.settings-models.saved-next-run-test-model-verify-its-response"));
      } catch (error) { view.showFailure(error); } finally { view.unlock(); }
    });
    view.released(result.released_key);
  } else if (button.matches("[data-model-save], [data-model-recheck], [data-model-save-check]")) {
    await saveModelProvider(view, detail, provider, query, button.matches("[data-model-save-check], [data-model-recheck]"));
  } else if (button.matches("[data-model-test]")) {
    if (view.dirty || detail.hasAttribute("data-model-draft"))
      return view.status(globalThis.t.text("workbench.settings-models.save-configuration-before-testing-model"));
    view.begin();
    view.status(globalThis.t.text("workbench.settings-models.waiting-model"));
    const result = await mutate<{ model_id: string; message: string }>(encodeURIComponent(provider) + "/test", {
      model_id: button.closest<HTMLElement>("[data-model-row]")!.querySelector<HTMLInputElement>("[data-model-id]")!.value,
    });
    view.status(globalThis.t.text("workbench.settings-models.test-result", { model: result.model_id, message: result.message }));
  } else if (button.matches("[data-model-released-keep]")) {
    find("[data-model-released]").hidden = true;
    view.status(globalThis.t.text("workbench.settings-models.old-key-kept-can-remove-connectors"));
  } else if (button.matches("[data-model-released-remove]")) {
    view.begin();
    const box = find("[data-model-released]");
    await molisWorkRequest("/api/settings/connectors/connections/" + encodeURIComponent(box.dataset.connection!) + "/manage", {
      method: "POST",
      body: { action: "remove", expected_revision: box.dataset.revision },
      fallback: globalThis.t.text("workbench.settings-models.could-not-remove-old-key-remove-connectors"),
    });
    root.querySelectorAll<HTMLOptionElement>("[data-model-connection] option").forEach((option) => {
      if (option.value === box.dataset.connection) option.remove();
    });
    box.hidden = true;
    view.status(globalThis.t.text("workbench.settings-models.old-key-removed"));
  } else if (button.matches("[data-model-provider], [data-model-add-provider], [data-model-template], [data-model-refresh], [data-model-discard], [data-model-back]")) {
    if (view.dirty && !button.matches("[data-model-discard]")) {
      if (detail?.hasAttribute("data-model-draft")) view.choose(false);
      return view.status(globalThis.t.text("workbench.settings-models.save-discard-changes-before-switching"), true);
    }
    view.begin();
    const next = button.matches("[data-model-add-provider]")
      ? "?new=1"
      : button.dataset.modelTemplate
        ? "?new=1&template=" + encodeURIComponent(button.dataset.modelTemplate)
        : button.dataset.modelProvider
          ? "?provider=" + encodeURIComponent(button.dataset.modelProvider)
          : button.matches("[data-model-discard]") && !detail.hasAttribute("data-model-draft")
            ? query
            : "";
    await view.refresh(next);
    if (find("[data-model-draft]")) view.focusDraft();
    else if (find("[data-model-detail]")) find("[data-model-back]")?.focus();
    else view.focusProvider(provider);
  }
}

export function mount(root: HTMLElement, options: ModelOptions, otherTabs: BroadcastChannel | null) {
  if (bound.has(root)) return;
  bound.add(root);
  const view = createModelView(root, options, otherTabs);
  const { find } = view.fields;
  view.showPrices();
  const syncKeyField = () => {
    const field = find<HTMLElement>("[data-model-key-field]");
    const selected = find<HTMLSelectElement>("[data-model-connection]")?.value;
    if (field) field.hidden = Boolean(selected);
  };
  syncKeyField();
  root.addEventListener("input", (event) => {
    const target = event.target as HTMLInputElement;
    if (target.closest?.("[data-model-uses], [data-managed-track]")) return;
    if (target.closest?.("[data-model-picker]")) {
      const words = target.value.trim().toLowerCase();
      view.picks().forEach((o) => { o.hidden = Boolean(words) && !o.textContent!.toLowerCase().includes(words); });
      return;
    }
    if (target.matches?.("[data-model-api-key], [data-model-connection]")) view.clearRefusal();
    if (target.matches("[data-model-id]")) discardReference(target.closest<HTMLElement>("[data-model-row]")!);
    if (target.matches("[data-model-api-format], [data-model-base-url]")) discardReference(root);
    target.closest("[data-model-price]")?.querySelector("[data-price-reference]")?.remove();
    view.markEdited();
    view.status(globalThis.t.text("workbench.settings-models.unsaved-changes"));
  });
  root.addEventListener("keydown", (event) => {
    const target = event.target as Element;
    if (event.isComposing || event.keyCode === 229) return;
    const first = target.matches?.("[data-model-picker] input") && view.picks().find((o) => !o.hidden);
    if (!first && event.key === "Enter" && target.matches?.("[data-model-detail] input:not([type=checkbox]):not([role=combobox])")) {
      event.preventDefault();
      find("[data-model-save]")?.click();
      return;
    }
    if (!first || !["ArrowDown", "Enter"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "Enter") view.pick(first.dataset.modelPick!);
    else first.focus();
  });
  root.addEventListener("click", async (event) => {
    const button = (event.target as Element).closest("button");
    if (!button || !root.contains(button) || view.busy) return;
    try {
      if (button.matches("[data-managed-switch-byok]")) {
        view.begin();
        await saveManaged(view, { active_track: "byok" });
        return;
      }
      await handleModelClick(view, button);
    } catch (error) {
      if (button.matches("[data-model-save], [data-model-recheck], [data-model-save-check]")) handleRefused(view, error);
      else view.showFailure(error);
    } finally {
      view.unlock();
    }
  });
  root.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement;
    if (target.matches("[data-managed-enabled], [data-managed-model]")) {
      if (view.busy) return;
      view.begin();
      // Only what was changed goes: another tab may have changed the other since this page was drawn.
      void saveManaged(view, target.matches("[data-managed-enabled]") ? { active_track: target.checked ? "managed" : "byok" } : { model_id: target.value })
        .catch(error => view.showFailure(error))
        .finally(() => view.unlock());
      return;
    }
    if (target.matches("[data-model-connection]")) syncKeyField();
    if (target.matches("[data-model-thinking]")) {
      const field = find("[data-model-thinking-budget-field]");
      if (field) field.hidden = target.value !== "budget";
    }
    if (target.matches("[data-model-no-key]")) {
      view.showPrices();
      const area = find("[data-model-key-area]");
      if (area) area.hidden = target.checked;
      const steps = find("[data-connection-progress]");
      if (steps) {
        steps.dataset.steps = JSON.stringify([
          globalThis.t.text(target.checked ? "workbench.settings-models.model-id" : "workbench.settings-models.enter-key"),
          globalThis.t.text(target.checked ? "workbench.settings-models.check-service" : "workbench.settings-models.check-key"),
          globalThis.t.text("workbench.settings-models.ready"),
        ]);
        updateConnectionProgress(steps, { at: 0, state: "running" });
      }
      view.clearRefusal();
    }
    if (!target.matches("[data-model-api-format]")) return;
    view.showPrices();
    const required = find<HTMLOptionElement>("[data-model-prompt-cache] option[value=required]");
    if (required) required.disabled = target.value !== "anthropic-messages";
    if (required?.disabled && required.selected) find<HTMLSelectElement>("[data-model-prompt-cache]").value = "off";
  });
  bindFallback(root);
  bindVoiceService(root);
  bindModelUse(root, () => view.refresh(), "default", DEFAULT_MODEL_SETTING, (model) => globalThis.t.text("workbench.settings-models.use-default-changed", { model }));
  bindModelUse(root, () => view.refresh(), "image", IMAGE_MODEL_SETTING, (model) => globalThis.t.text("workbench.settings-models.use-image-changed", { model }));
  bindJudgmentModel(root, () => readPage());
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (!root.isConnected) return window.removeEventListener("beforeunload", onBeforeUnload);
    if (view.dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", onBeforeUnload);
}
