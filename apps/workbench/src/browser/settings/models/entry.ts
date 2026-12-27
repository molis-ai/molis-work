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
import type { ModelSettingsManaged } from "../../../settings-models.js";
import { updateConnectionProgress, type ConnectionProgressState } from "../../service-connection-item.js";
import { actionButton, element as el, type ModelOptions } from "../elements.js";
import { bindJudgmentModel } from "../judgment-model.js";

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

type Choice = { key: string; revision: string; value: ModelChoiceSetting };
// Share only the two model baselines within the current account. A replacement
// panel can mount after a write and its peer notification have both finished.
type ChoiceHistory = { latest?: Choice; changed: boolean };
let histories: { session: string | null; choices: Map<string, ChoiceHistory> } | undefined;
type ChoiceBinding = {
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
// A sent request can finish after the settings shell replaces its root. The
// replacement can already be in the panel cache, outside the document.
const modelPanels = new Set<WeakRef<ModelView>>();
function peers(view: ModelView) {
  const views: ModelView[] = [];
  for (const ref of modelPanels) {
    const panel = ref.deref();
    if (!panel || !panel.session) modelPanels.delete(ref);
    else if (panel.session === view.session) views.push(panel);
  }
  return views;
}

// Every preference GET carries both uses, even when it was requested by the
// fallback editor. Apply version invalidations before resolving its caller.
function publishChoices(view: ModelView, rows: Choice[], source?: string) {
  if (!view.session || view.session !== molisWorkRequest.token()) return;
  const panels = peers(view);
  for (const choice of rows) {
    if (!choice.value || (choice.key !== DEFAULT_MODEL_SETTING && choice.key !== IMAGE_MODEL_SETTING)) continue;
    const use = choice.key === DEFAULT_MODEL_SETTING ? "default" : "image";
    for (const panel of panels) panel.choices[use]?.observe(choice, panel !== view || source !== choice.key);
  }
}

/**
 * What a use that names no model goes to (`use`: writing and working, or pictures): picked in its line, kept at once, and taken back from the
 * toast. The page is read again, since other lines name the model too.
 */
function bindModelUse(view: ModelView, use: "default" | "image", setting: typeof DEFAULT_MODEL_SETTING | typeof IMAGE_MODEL_SETTING, said: (model: string) => string) {
  const { root } = view;
  const path = "/api/settings/model-preferences";
  type Choices = { values: Choice[]; previous?: { set?: ModelChoiceSetting; inherit?: true } };
  const read = async () => {
    const response = await molisWorkRequest<Choices>(path, { method: "GET" });
    publishChoices(view, response.values, setting);
    return response.values.find(row => row.key === setting)!;
  };
  const field = () => root.querySelector<HTMLSelectElement>(`[data-model-${use}-choice]`);
  const live = () => view.session !== null && view.session === molisWorkRequest.token();
  const rollback = () => [...field()?.options ?? []].find(option => option.defaultSelected)?.value;
  const optionId = (value: ModelChoiceSetting) => value.provider_id && JSON.stringify([value.provider_id, value.model_id]);
  if (!histories || histories.session !== view.session) histories = { session: view.session, choices: new Map() };
  const history: ChoiceHistory = histories.choices.get(setting) ?? { changed: false };
  histories.choices.set(setting, history);
  let undoing: { controller: AbortController; revision: number } | undefined;
  // Each row carries its own host revision. Compare it with the highest
  // receipt or read in this session, independently of mount and request order.
  const revision = () => Number(root.querySelector("[data-model-uses]")?.getAttribute(`data-${use}-revision`) || 0);
  const known = () => history.latest && Number(history.latest.revision) >= revision() ? history.latest : undefined;
  let preflight = 0;
  // The operation owns the lock, even when switching to credits temporarily
  // removes the picker. Only a full editor replacement starts a new context.
  let active = false;
  let calibrating: HTMLSelectElement | undefined;
  const editing = () => active;
  const backup = () => use === "default" ? root.querySelector<HTMLElement>("[data-model-fallback]") : null;
  let retry = false;
  const invalidateAfter = (revision: number) => {
    if (undoing && revision > undoing.revision) undoing.controller.abort();
  };
  let failure: unknown;
  let issued = 0;
  let pending: Promise<void> | undefined;
  // Model preferences increment a per-key integer in the write transaction.
  // Use it for the stored baseline. Intent order only controls focus and notices.
  const observe = (choice: Choice, related = false) => {
    if (!history.latest || Number(choice.revision) >= Number(history.latest.revision)) history.latest = choice;
    invalidateAfter(Number(choice.revision));
    if (!related || Number(choice.revision) <= revision() || !matches(choice)) return;
    if (preflight) guardBackup();
    else apply(choice, true);
  };
  const matches = (choice: Choice) => known()?.revision === choice.revision && optionId(history.latest?.value ?? {}) === optionId(choice.value);
  const displayed = (id?: string) => {
    const select = field();
    if (!select) return;
    const available = (v?: string) => [...select.options].some(option => option.value === v);
    // Image options already follow provider order. Text options put the
    // explicit pick first, so the renderer supplies the unpromoted first id.
    const implicit = select.dataset.modelImplicit;
    return available(id) ? id : available(implicit) ? implicit : select.options[0]?.value;
  };
  const guardBackup = (selected?: string) => {
    const row = backup();
    if (!row) return;
    row.hidden = editing() || !selected || fallbackPrimary.get(row) !== selected;
    if (row.hidden) row.querySelector<HTMLDialogElement>("dialog[open]")?.close();
  };
  const paint = (id?: string) => {
    const target = field(), selected = displayed(id);
    if (!selected || !target) return;
    const options = [...target.options];
    for (const option of options) option.defaultSelected = option.value === selected;
    target.value = selected;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    guardBackup(selected);
  };
  const apply = (choice: Choice, refreshBackup: boolean) => {
    if (!matches(choice)) return;
    paint(optionId(choice.value));
    const row = backup();
    if (refreshBackup && row && fallbackPrimary.get(row) !== rollback()) {
      // The sibling operation may be cancelled or refused. Record the stale
      // list now, but never swap its control out from under an active edit.
      view.needsChoices = true;
      if (view.listWrites === view.listRead) ++view.listWrites;
      flushChoices(view);
    }
  };
  const showError = () => {
    const error = root.querySelector<HTMLElement>(`[data-model-${use}-error]`);
    if (error) {
      error.hidden = !failure;
      if (failure) molisWorkRequest.show(error, failure);
    }
  };
  const redraw = () => {
    if (!live()) return;
    showError();
    const target = field();
    if (active && target) {
      target.disabled = true;
      guardBackup();
    }
    // A newer HTML snapshot is sufficient to revoke any obsolete undo in
    // this session. Never wait for calibration or compare only labels.
    const version = revision();
    for (const panel of peers(view)) panel.choices[use]?.invalidateAfter(version);
    const choice = known();
    if (choice && Number(choice.revision) > version) {
      if (preflight) guardBackup();
      else apply(choice, false);
    } else if (!preflight) guardBackup(rollback());
  };
  const recheck = () => {
    const target = field();
    redraw();
    if (!target || !history.changed || !live()) return;
    retry = false;
    if (use === "default") calibrating = target;
    void read().then(stored => {
      if (!live() || target !== field() || !stored?.value) return;
      observe(stored);
      if (!preflight) apply(history.latest ?? stored, true);
      else retry = true;
    }).catch(() => {
      // Retry on cache re-entry only. Keep the host-rendered choice until then.
      if (!live() || target !== field()) return;
      retry = true;
      if (!preflight && backup()?.hidden && current(view) && !view.needsChoices) void reconcileList(view, true);
    }).finally(() => {
      if (calibrating === target) {
        calibrating = undefined;
        if (live()) flushChoices(view);
      }
    });
  };
  const sync = async (receipt?: Choice, origin?: HTMLSelectElement, snapshot = read()) => {
    const initial = field();
    const write = receipt ? ++view.listWrites : view.listWrites;
    if (receipt) {
      observe(receipt);
      const committed = known();
      if (committed) {
        guardBackup(displayed(optionId(committed.value)));
        // Do not publish the result on a locked control before the replacement
        // is ready. A later panel can already use a newer committed revision.
        if (initial !== origin && !preflight && Number(committed.revision) > revision()) apply(committed, false);
      }
    }
    let stored: Choice | undefined;
    try {
      stored = await snapshot;
      if (live() && initial !== field()) {
        stored = undefined;
        stored = await read();
      }
    } catch { /* A failed read cannot revoke a confirmed commit. */ }
    if (!live()) return false;
    if (stored?.value) observe(stored);
    if (receipt) await reconcileList(view);
    if (!live()) return false;
    const currentChoice = known();
    if (!preflight && currentChoice) apply(currentChoice, !receipt);
    else if (!receipt && !preflight && !editing() && backup()?.hidden) void reconcileList(view, true);
    retry = !stored?.value;
    showError();
    const refreshed = receipt && view.listRead === write && view.listWrites === write && field() !== initial &&
      String(revision()) === receipt.revision && field()?.value === optionId(receipt.value);
    return stored?.value ? matches(stored) : !!refreshed;
  };
  view.choices[use] = {
    sync, recheck, observe, invalidateAfter, redraw,
    editing: () => editing() || calibrating === field(),
    resetEditor: () => { active = false; },
    resume: () => { if (retry) recheck(); else redraw(); },
    cancelUndo: () => undoing?.controller.abort(),
  };
  recheck();
  const put = async (value: ModelChoiceSetting, model: string, undo?: Choice) => {
    const control = field();
    if (!control || !current(view)) return;
    const serial = ++issued;
    let saved: Choice | undefined;
    let cancellation: AbortController | undefined;
    // Messages are invalidations only. Never trust a peer with a setting or a revision.
    const onPeerWrite = (event: MessageEvent) => {
      if (event.data === setting && live()) cancellation?.abort();
    };
    // Watch before the preflight. A peer may finish while the GET is queued.
    if (undo) {
      cancellation = new AbortController();
      undoing = { controller: cancellation, revision: Number(undo.revision) };
      view.otherTabs?.addEventListener("message", onPeerWrite);
    }
    preflight = serial;
    active = true;
    let restoreFocus = false;
    guardBackup();
    control.disabled = true;
    if (!undo) {
      failure = undefined;
      showError();
    }
    try {
      saved = await read();
      if (serial !== issued || !live()) return;
      if (!current(view) || !field()) {
        const choice = known();
        if (choice) apply(choice, true);
        else if (live() && control === field()) paint(rollback());
        retry = true;
        return;
      }
      if (undo && field() !== control) {
        const now = field();
        saved = await read();
        if (!current(view) || serial !== issued || now !== field()) return;
      }
      preflight = 0;
      if (cancellation?.signal.aborted) {
        await sync();
        return;
      }
      if (undo && (!matches(undo) || saved.revision !== undo.revision)) {
        if (history.latest) apply(history.latest, true);
        return;
      }
      guardBackup();
      if (!undo) {
        // An earlier undo must not outlive a newer selection, even when the
        // user later picks the same model again in a different panel.
        for (const panel of peers(view)) panel.choices[use]?.cancelUndo();
      }
      history.changed = true;
      const result = await molisWorkRequest<Choices>(path, {
        ...(cancellation ? { signal: cancellation.signal } : {}),
        body: { key: setting, layer: "personal", expected_revision: saved.revision,
          change: { set: value }, request_id: crypto.randomUUID(),
          // The owner also checks the value inside its write transaction.
          ...(undo ? { recovery: { previous: { set: undo.value } } } : {}) },
      });
      if (!live()) return;
      const receipt = result.values.find(row => row.key === setting)!;
      if (serial === issued) failure = undefined;
      if (undoing?.controller === cancellation) undoing = undefined;
      try { view.otherTabs?.postMessage(setting); } catch { /* A closing channel cannot undo a committed write. */ }
      const snapshot = read();
      const overwritten = result.previous?.inherit ? {} : result.previous?.set;
      const updates = peers(view).filter(panel => panel !== view).map(panel => panel.choices[use]?.sync(receipt, undefined, snapshot));
      const [confirmed] = await Promise.all([sync(receipt, control, snapshot), ...updates]);
      if (!confirmed || serial !== issued || !current(view) || !field() || !matches(receipt) ||
          optionId(receipt.value) !== field()?.value) return;
      restoreFocus = true;
      if (undo) return;
      const prior = overwritten ?? saved.value ?? {};
      window.molisToast?.(said(model), { undo: async () => {
        // A refused follow-up can still be restoring its control. Wait for
        // that attempt without cancelling any concurrent reconciliation.
        const last = pending;
        await last;
        if (last !== pending || !current(view) || !matches(receipt)) return;
        pending = put(prior, model, receipt);
        await pending;
      } });
    } catch (error) {
      if (serial !== issued || !live()) return;
      if (cancellation?.signal.aborted) {
        await sync();
        return;
      }
      preflight = 0;
      failure = error;
      if (control === field()) {
        const choice = known();
        if (choice) apply(choice, false);
        else {
          paint(rollback());
          guardBackup();
        }
      }
      await sync();
    } finally {
      if (serial === preflight) preflight = 0;
      if (cancellation) view.otherTabs?.removeEventListener("message", onPeerWrite);
      if (undoing?.controller === cancellation) undoing = undefined;
      if (serial === issued) {
        const held = active ? field() : null;
        active = false;
        for (const node of new Set([control, held])) {
          if (!node) continue;
          if (!view.busy || !root.contains(node)) node.disabled = false;
          else if (!view.locked.includes(node)) view.locked.push(node);
        }
        if (live()) {
          if (held && held === field()) guardBackup(rollback());
          if (restoreFocus && current(view) && !judgmentKey(root) && document.activeElement === document.body) {
            const target = field();
            // Mirror the unlocked state to the enhanced button before focus.
            target?.dispatchEvent(new Event("input"));
            target?.focus({ preventScroll: true });
          }
          flushChoices(view);
        }
      }
    }
  };
  root.addEventListener("change", (event) => {
    const pick = (event.target as Element).closest<HTMLSelectElement>(`[data-model-${use}-choice]`);
    if (!pick || pick.disabled || !current(view)) return;
    const [provider_id, model_id] = JSON.parse(pick.value) as [string, string];
    pending = put({ provider_id, model_id }, pick.selectedOptions[0]!.text);
  });
}

async function readPage(query = ""): Promise<HTMLElement | null> {
  const url = new URL("/settings/models" + query, location.origin);
  url.searchParams.set("embed", "1");
  const text = await molisWorkRequest<string>(url.pathname + url.search, { as: "text", fallback: globalThis.t.text("workbench.settings-models.cannot-load-model-settings") });
  return new DOMParser().parseFromString(text, "text/html").querySelector<HTMLElement>("[data-model-settings]");
}

// 备用模型 (104-1): read from and written through the model preferences.
const fallbackPrimary = new WeakMap<HTMLElement, string>();
const reloadFallback = new WeakMap<HTMLElement, (revision?: string) => void>();
function bindFallback(root: HTMLElement) {
  const fallback = root.querySelector<HTMLElement>("[data-model-fallback]");
  if (!fallback) return;
  const primary = () => root.querySelector<HTMLSelectElement>("[data-model-default-choice]")?.value;
  fallbackPrimary.set(fallback, primary() ?? "");
  const validPrimary = () => !fallback.hidden && fallbackPrimary.get(fallback) === primary();
  const path = "/api/settings/model-preferences";
  const choice = fallback.querySelector<HTMLSelectElement>("[data-model-fallback-choice]")!;
  const note = fallback.querySelector<HTMLElement>("[data-model-fallback-note]")!;
  const error = fallback.querySelector<HTMLElement>("[data-model-fallback-error]")!;
  const confirm = fallback.querySelector<HTMLDialogElement>("[data-model-fallback-confirm]")!;
  const session = molisWorkRequest.token();
  let version = 0;
  let saved: Preference | undefined;
  let confirming: ModelFallbackSetting | undefined;
  let writing = false;
  let deferred = false;
  let retryRead = false;
  let refusedWrite: unknown;
  const fail = (failure: unknown) => {
    error.hidden = false;
    molisWorkRequest.show(error, failure);
  };
  // Both the page and the preference can lock this field. A response that
  // arrives during refresh updates what unlock() should do, never the page lock.
  const setAvailable = (available: boolean) => {
    const view = bound.get(root);
    if (view?.busy) {
      view.locked = view.locked.filter(control => control !== choice);
      if (available) view.locked.push(choice);
    }
    choice.disabled = !available || !!view?.busy;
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
    setAvailable(item?.state === "ok");
    choice.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const write = async (value: ModelFallbackSetting) => {
    ++version;
    writing = true;
    refusedWrite = undefined;
    error.hidden = true;
    setAvailable(false);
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
      if (molisWorkRequest.token() !== session) return;
      if (root.contains(fallback)) {
        ++version;
        // Response order does not imply persistence order. A conflicting
        // receipt requires an authoritative read after this write settles.
        if (!deferred) paint(result.values[0]);
      }
      else {
        // A rerender may have read the old revision. Reconcile the new options using
        // a fresh preference read, invalidating any GET still pending on the new row.
        const live = root.querySelector<HTMLElement>("[data-model-fallback]");
        if (live) reloadFallback.get(live)?.(result.values[0]!.revision);
      }
    } catch (failure) {
      if (molisWorkRequest.token() !== session || !root.contains(fallback)) return;
      refusedWrite = failure;
      paint(saved);
      fail(failure);
    } finally {
      writing = false;
      if (deferred && root.contains(fallback) && molisWorkRequest.token() === session) reload();
    }
  };
  const reload = () => {
    deferred = false;
    retryRead = false;
    const ticket = ++version;
    const valid = () => version === ticket && root.contains(fallback) && molisWorkRequest.token() === session;
    setAvailable(false);
    molisWorkRequest<{ values: Preference[] }>(path, { method: "GET" }).then(
      result => {
        if (!valid()) return;
        const owner = bound.get(root);
        if (owner) publishChoices(owner, result.values);
        // Reading the persisted choice cannot turn a rejected write into a success.
        if (refusedWrite !== undefined) fail(refusedWrite);
        else error.hidden = true;
        paint(result.values.find(item => item.key === FALLBACK_KEY));
      },
      failure => {
        if (!valid()) return;
        // The selected value is unconfirmed. Only the GET is retried on
        // reattachment; a full page refresh would discard an inline key.
        retryRead = true;
        choice.selectedIndex = -1;
        choice.dispatchEvent(new Event("input", { bubbles: true }));
        fail(failure);
      },
    );
  };
  reloadFallback.set(fallback, revision => {
    // The new row may already have read this exact receipt. Never interrupt a
    // newer write or change the recipient shown in a confirmation dialog.
    if (!root.contains(fallback) || molisWorkRequest.token() !== session) return;
    if (revision === undefined ? !retryRead : saved?.revision === revision && !retryRead) return;
    if (writing || confirming) deferred = true;
    else reload();
  });
  reload();
  choice.addEventListener("change", () => {
    const option = choice.selectedOptions[0];
    if (writing || confirming || choice.disabled || !option) return;
    if (!validPrimary() || option.value === primary()) return paint(saved);
    if (!option.value) return void write({});
    const [provider_id, model_id] = JSON.parse(option.value) as [string, string];
    confirming = { provider_id, model_id, confirmed_origin: option.dataset.origin! };
    confirm.querySelector<HTMLElement>("[data-model-fallback-backup-name]")!.textContent = option.textContent;
    confirm.querySelector<HTMLElement>("[data-model-fallback-receiver]")!.textContent =
      option.dataset.service + " · " + option.dataset.origin;
    confirm.returnValue = "";
    confirm.showModal();
    // dialog.close() queues its close event. Keep the provisional value locked
    // until cancel restores it or the confirmed write has actually settled.
    setAvailable(false);
  });
  confirm.addEventListener("close", () => {
    const selected = confirming;
    confirming = undefined;
    if (!selected || !root.contains(fallback) || molisWorkRequest.token() !== session) return;
    if (confirm.returnValue === "confirm" && validPrimary()) return void write(selected);
    if (deferred) reload();
    else paint(saved);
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

const bound = new WeakMap<HTMLElement, ModelView>();
const MANAGED_TTL = 15_000;

// Match the initial card's minimum-unit rounding, including a carry into the next whole credit.
function creditLabel(value: string | null | undefined) {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/u.test(value))
    return globalThis.t.text("workbench.settings-models.managed-credits-unavailable");
  const units = BigInt(value);
  const cents = (units % 100_000_000n + 500_000n) / 1_000_000n;
  const whole = units / 100_000_000n;
  const credits = cents === 100n ? String(whole + 1n) : `${whole}.${String(cents).padStart(2, "0")}`;
  return globalThis.t.text("workbench.settings-models.managed-credits-value", { credits });
}

function showCredits(card: HTMLElement, managed?: ModelSettingsManaged) {
  const slot = (selector: string) => card.querySelector<HTMLElement>(selector)!;
  const text = globalThis.t.text;
  const value = managed?.signed_in ? managed : undefined;
  slot("[data-managed-available]").textContent = creditLabel(value?.available_credits);
  slot("[data-managed-used]").textContent = creditLabel(value?.monthly_used_credits);
  slot("[data-managed-usage]").textContent = value?.monthly_request_count == null || value.monthly_used_credits == null
    ? text("workbench.settings-models.managed-monthly-usage-unavailable")
    : text("workbench.settings-models.managed-monthly-usage", {
      count: value.monthly_request_count, ratio: Math.round((value.cache_hit_ratio ?? 0) * 100),
    });
  const warning = slot("[data-managed-warning]");
  if (!value?.balance_insufficient && value?.available_credits !== "0") warning.replaceChildren();
  else if (!warning.firstElementChild) {
    const low = el("div", "model-managed-warning");
    low.dataset.managedLowCredits = "";
    low.setAttribute("role", "status");
    const actions = el("div", "model-managed-warning__actions");
    const change = actionButton(text("workbench.settings-models.managed-switch-byok"));
    change.dataset.managedSwitchByok = "";
    actions.append(slot("[data-managed-subscribe]").cloneNode(true), change);
    low.append(el("p", "", text("workbench.settings-models.managed-low-credits")), actions);
    warning.append(low);
  }
  const downgrade = slot("[data-managed-downgrade]");
  downgrade.replaceChildren();
  if (value?.output_downgraded) {
    const note = el("p", "model-managed-note", text("workbench.model-provider.output-downgraded"));
    note.dataset.managedOutputDowngraded = "";
    note.setAttribute("role", "status");
    downgrade.append(note);
  }
  const notice = slot("[data-managed-notice]");
  notice.replaceChildren();
  if (!managed || !managed.signed_in || managed.unavailable_reason) {
    notice.append(el("p", "model-managed-note", text(managed && !managed.signed_in
      ? "workbench.settings-models.managed-signed-out" : "workbench.settings-models.managed-unavailable")));
  }
  delete card.dataset.managedPending;
}

function expire(view: ModelView) {
  view.generation++;
  view.credits = undefined;
  view.pendingWrite = undefined;
  view.listRead = view.listWrites;
  for (const binding of Object.values(view.choices)) binding.cancelUndo();
  if (histories?.session === view.session) histories = undefined;
  view.session = null;
  const card = view.fields.find("[data-managed-track]");
  if (card) showCredits(card);
}

function current(view: ModelView) {
  if (bound.get(view.root) !== view || !view.root.isConnected || view.session === null) return false;
  if (view.session !== molisWorkRequest.token()) {
    expire(view);
    return false;
  }
  return !globalThis.molisWorkAccountTransition?.preparing;
}

interface CreditRead {
  card: HTMLElement;
  acceptedAt?: number;
  loading: boolean;
}

// A detached panel can come back with the same card. Only an applied result starts its next TTL.
async function resumeCredits(view: ModelView, fresh = false) {
  const card = view.fields.find("[data-managed-track]");
  if (!card || !current(view) || view.dirty || view.reading) return;
  const pending = card.dataset.managedPending === "1";
  if (view.credits?.card !== card) {
    view.credits = { card, loading: false, acceptedAt: pending ? undefined : Date.now() };
  }
  const read = view.credits;
  if (read.loading || (!fresh && !pending && read.acceptedAt !== undefined && Date.now() - read.acceptedAt < MANAGED_TTL)) return;
  read.loading = true;
  read.acceptedAt = undefined;
  const { edits, generation } = view;
  let managed: ModelSettingsManaged | undefined;
  try {
    const result = await molisWorkRequest<{ managed: ModelSettingsManaged }>(
      "/api/settings/models/managed" + (fresh ? "?fresh=1" : ""), { method: "GET" },
    );
    managed = result.managed;
  } catch {
    // An unavailable read has its own card notice. Leave the provider status and its actions alone.
  } finally {
    read.loading = false;
  }
  if (view.credits !== read || view.fields.find("[data-managed-track]") !== card ||
      view.generation !== generation || !current(view) || view.dirty || view.edits !== edits) return;
  showCredits(card, managed);
  if (managed && !managed.unavailable_reason) read.acceptedAt = Date.now();
}

// Only the read and the post-commit UI remain. Never repeat a mutation when a panel returns.
interface PendingWrite {
  query: string;
  mode?: "managed";
  applied(): void;
}

async function syncWrite(view: ModelView, pending: PendingWrite) {
  view.pendingWrite = pending;
  if (!current(view)) return;
  try {
    if (!await view.refresh(pending.query, pending.mode) || view.pendingWrite !== pending || !current(view)) return;
    view.pendingWrite = undefined;
    pending.applied();
  } catch (error) {
    // A failed reread is not a refusal of a write that already succeeded.
    if (current(view)) view.showFailure(error);
  }
}

// Every committed list mutation invalidates a snapshot, not a particular DOM control.
// A read started before a later receipt cannot satisfy it. Do not interrupt navigation,
// retry failed reads in a loop, or send a write again when a cached panel is attached.
function flushChoices(view: ModelView) {
  if (!view.needsChoices || Object.values(view.choices).some(binding => binding.editing())) return;
  view.needsChoices = false;
  void reconcileList(view);
}

async function reconcileList(view: ModelView, committed = false) {
  if (committed) view.listWrites++;
  if (view.listRead === view.listWrites || !current(view) || view.busy || view.reading || view.dirty ||
      !view.root.querySelector("[data-model-uses]")) return;
  const { root, generation, edits, listWrites } = view;
  if (view.listLoading === listWrites) return;
  view.listLoading = listWrites;
  // List writes do not invalidate a manual balance refresh. Read and update the
  // provider/choice rows without changing the credit card, its epoch or its TTL.
  const valid = () => current(view) && !view.busy && !view.reading && !view.dirty && view.edits === edits &&
    view.generation === generation && view.listWrites === listWrites;
  try {
    const page = await readPage();
    if (!valid()) return;
    if (!page?.querySelector("[data-model-uses]")) throw new Error(globalThis.t.text("workbench.settings-models.model-settings-page-incomplete"));
    // The local track can have changed in another tab. Update both the live
    // value and rollback baseline without replacing the card or its balance.
    const toggle = root.querySelector<HTMLInputElement>("[data-managed-enabled]");
    const nextToggle = page.querySelector<HTMLInputElement>("[data-managed-enabled]");
    const model = root.querySelector<HTMLSelectElement>("[data-managed-model]");
    const nextModel = page.querySelector<HTMLSelectElement>("[data-managed-model]");
    if (toggle && nextToggle && model && nextModel) {
      toggle.checked = toggle.defaultChecked = nextToggle.checked;
      model.closest(".mw-setting-row")?.classList.toggle("model-managed-row--dim", !toggle.checked);
      const selected = nextModel.value;
      if (model.innerHTML !== nextModel.innerHTML || model.value !== selected) {
        model.replaceChildren(...nextModel.childNodes);
        model.value = selected;
        model.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    applyModelRows(root, page);
    view.needsChoices = false;
    view.listRead = listWrites;
  } catch (error) {
    if (valid()) view.showFailure(error);
  } finally {
    if (view.listLoading === listWrites) view.listLoading = undefined;
  }
}

function resumeReads(view: ModelView) {
  if (!current(view)) return;
  // Preference recovery is independent of page HTML and managed writes.
  const fallback = view.root.querySelector<HTMLElement>("[data-model-fallback]");
  if (fallback) reloadFallback.get(fallback)?.();
  for (const binding of Object.values(view.choices)) binding.resume();
  if (view.reading) return;
  const pending = view.pendingWrite;
  if (!pending) {
    void reconcileList(view);
    if (view.reading) return;
    return void resumeCredits(view);
  }
  if (view.busy) return;
  view.begin(pending.mode === "managed");
  void syncWrite(view, pending).finally(() => view.unlock());
}

function judgmentKey(root: HTMLElement) {
  return root.querySelector<HTMLInputElement>("[data-judgment-key]:not([hidden]) input");
}

// A track change also changes the default and the availability of a fallback. The inline
// judgment editor can be in use throughout the write, so leave its live controls in place.
function applyManagedPage(root: HTMLElement, replacement: HTMLElement) {
  const card = root.querySelector("[data-managed-track]");
  const fresh = replacement.querySelector("[data-managed-track]");
  if (!!card !== !!fresh) throw new Error(globalThis.t.text("workbench.settings-models.model-settings-page-incomplete"));
  if (card && fresh) card.replaceWith(fresh);
  applyModelRows(root, replacement);
}

function applyModelRows(root: HTMLElement, replacement: HTMLElement) {
  const view = bound.get(root);
  const currentUses = root.querySelector<HTMLElement>("[data-model-uses]");
  const nextUses = replacement.querySelector<HTMLElement>("[data-model-uses]");
  if (currentUses && nextUses) {
    for (const key of ["defaultRevision", "imageRevision"]) currentUses.dataset[key] = nextUses.dataset[key] ?? "";
  }
  const providers = replacement.querySelector(".model-provider-list");
  if (providers) root.querySelector(".model-provider-list")?.replaceWith(providers);
  const image = replacement.querySelector("[data-model-image]");
  if (image) root.querySelector("[data-model-image]")?.replaceWith(image);
  const previous = root.querySelector("[data-model-default]");
  const next = replacement.querySelector("[data-model-default]");
  if (next && previous) {
    const fallback = root.querySelector<HTMLElement>("[data-model-fallback]");
    const updated = replacement.querySelector("[data-model-fallback]");
    const choices = (element: Element | null) => JSON.stringify([...element?.querySelectorAll<HTMLOptionElement>("option") ?? []]
      .map(option => [option.value, option.dataset.origin, option.dataset.service, option.text]));
    previous.replaceWith(next);
    // Keep an unchanged fallback row alive, including its open confirmation or in-flight write.
    if (fallback?.hidden || choices(fallback) !== choices(updated) ||
        (fallback && fallbackPrimary.get(fallback) !== next.querySelector<HTMLSelectElement>("[data-model-default-choice]")?.value)) {
      fallback?.remove();
      if (updated) next.after(updated);
      bindFallback(root);
    }
  }
  if (view) for (const binding of Object.values(view.choices)) binding.redraw();
  const judgment = replacement.querySelector("[data-judgment-settings]");
  if (judgment && !judgmentKey(root)) root.querySelector("[data-judgment-settings]")?.replaceWith(judgment);
  if (document.activeElement === document.body) judgmentKey(root)?.focus({ preventScroll: true });
}

interface ModelView {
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
  released(key?: ReleasedKey): void;
  begin(managed?: boolean): void;
  unlock(): void;
}

function createModelView(root: HTMLElement, options: ModelOptions, otherTabs: BroadcastChannel | null): ModelView {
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
      clearTimeout(view.recheck);
      view.recheck = undefined;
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
      clearTimeout(view.recheck);
      view.recheck = undefined;
      view.edits += 1;
      if (mode === "managed") applyManagedPage(root, replacement);
      else {
        for (const binding of Object.values(view.choices)) binding.resetEditor();
        root.replaceChildren(...replacement.childNodes);
        view.showPrices();
        bindFallback(root);
        bindVoiceService(root);
      }
      view.dirty = false;
      view.credits = undefined;
      if (!query && root.querySelector("[data-model-uses]")) view.listRead = covered;
      for (const binding of Object.values(view.choices)) binding.recheck();
      if (view.listWrites > covered) queueMicrotask(() => void reconcileList(view));
      void resumeCredits(view, mode === "manual");
      return true;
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
  const edits = view.edits;
  const saved = await mutate<SavedProvider>(encodeURIComponent(provider), {
    ...snapshotProvider(),
    expected_updated_at: detail.dataset.modelUpdated || undefined,
    ...(expectedConnection ? { expected_connection_updated_at: expectedConnection } : {}),
    check_connection: checking,
  });
  if (view.edits !== edits || find("[data-model-detail]") !== detail) return;
  view.dirty = false;
  const adding = detail.hasAttribute("data-model-draft");
  await syncWrite(view, {
    query: adding ? "" : query,
    applied() {
      if (adding) view.focusProvider(provider);
      const text = TEXT_MODEL_API_FORMATS.includes(saved.provider.api_format);
      view.status(globalThis.t.text(
        saved.platform_credits && text ? "workbench.settings-models.saved-platform-credits-on"
          : saved.checked ? "workbench.settings-models.connection-check-passed-saved-applies-next-run"
          : "workbench.settings-models.saved-next-run-test-model-verify-its-response",
      ));
      view.released(saved.released_key);
      if (saved.first_model_ready) view.otherTabs?.postMessage("ready");
      tellSaved(view, { first: Boolean(saved.first_model_ready), ready: !saved.platform_credits && saved.health?.status === "ready" && text });
    },
  });
}

/** Tells what waited for a model. It may read the settings again first, so it is not waited for: the page can be used meanwhile. */
function tellSaved(view: ModelView, status: { first: boolean; ready: boolean }) {
  void Promise.resolve(view.options.saved?.(status)).catch(error => view.showFailure(error));
}

/** Turns platform credits on or off, or changes their default model; what waited for a model hears when one is there now. */
async function saveManaged(view: ModelView, change: { active_track?: "managed" | "byok"; model_id?: string }) {
  const enabled = view.fields.find<HTMLInputElement>("[data-managed-enabled]");
  const model = view.fields.find<HTMLSelectElement>("[data-managed-model]");
  let ready: boolean;
  try {
    const result = await mutate<{ default_ready: boolean }>("managed", change);
    ready = result.default_ready;
    // Commit the confirmed controls before attempting a separate HTML read, which can fail.
    if (change.active_track !== undefined) enabled.defaultChecked = change.active_track === "managed";
    if (change.model_id !== undefined) {
      for (const option of model.options) option.defaultSelected = option.value === change.model_id;
    }
  } catch (error) {
    const failure = error as Partial<UiRequestFailure>;
    const status = failure?.status ?? 0;
    const refused = status >= 400 && (status < 500 || failure.recovery === "retry") && failure.recovery !== "check_result";
    if (!refused || failure.code === "ui_host.outcome_unknown" || failure.code === "ui_host.invalid_response" ||
        failure.code === "actions.outcome_unknown") {
      await syncWrite(view, { query: "", mode: "managed", applied: () => view.showFailure(error) });
      return;
    }
    // Markup defaults are the last server-confirmed values. Input also updates the styled picker.
    if (change.active_track !== undefined) enabled.checked = enabled.defaultChecked;
    if (change.model_id !== undefined) {
      model.selectedIndex = [...model.options].findIndex(option => option.defaultSelected);
      model.dispatchEvent(new Event("input", { bubbles: true }));
    }
    throw error;
  }
  await syncWrite(view, {
    query: "", mode: "managed",
    applied() {
      view.status("");
      if (change.active_track === undefined || !ready) return;
      view.otherTabs?.postMessage("ready");
      tellSaved(view, { first: true, ready });
    },
  });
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
    const edits = view.edits;
    view.begin();
    const result = await mutate<{ released_key?: ReleasedKey }>(
      encodeURIComponent(provider), { expected_updated_at: detail.dataset.modelUpdated }, "DELETE",
    );
    if (result.released_key?.connection_id) restore.connection_id = result.released_key.connection_id;
    const restoreUpdated = result.released_key?.revision || (restore.connection_id ? detail.dataset.modelConnectionUpdated : "");
    if (restoreUpdated) restore.expected_connection_updated_at = restoreUpdated;
    if (view.edits !== edits) return;
    view.dirty = false;
    const undo = async () => {
      view.begin();
      try {
        const restored = await mutate<SavedProvider>(encodeURIComponent(provider), { ...restore, expected_updated_at: null });
        await syncWrite(view, {
          query: "?provider=" + encodeURIComponent(provider),
          applied() {
            view.status(globalThis.t.text("workbench.settings-models.saved-next-run-test-model-verify-its-response"));
            if (restored.first_model_ready) {
              view.otherTabs?.postMessage("ready");
              tellSaved(view, { first: true, ready: true });
            }
          },
        });
      } catch (error) { view.showFailure(error); } finally { view.unlock(); }
    };
    await syncWrite(view, {
      query: "",
      applied() {
        view.status(globalThis.t.text("workbench.settings-models.provider-removed"), false, undo);
        view.released(result.released_key);
      },
    });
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
    const mode = button.matches("[data-model-refresh]") ? "manual" : button.matches("[data-model-discard]") ? "discard" : undefined;
    if (!await view.refresh(next, mode)) return;
    // Navigation supersedes deferred reads for the previous page.
    view.pendingWrite = undefined;
    if (find("[data-model-draft]")) view.focusDraft();
    else if (find("[data-model-detail]")) find("[data-model-back]")?.focus();
    else view.focusProvider(provider);
  }
}

// Only the panel cache should retain a detached view. Reattach document listeners on its next bind.
function resume(view: ModelView) {
  const { root } = view;
  if (!root.isConnected) return;
  if (!view.watching) {
    view.watching = true;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (root.isConnected && (view.dirty || judgmentKey(root)?.value)) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    const release = globalThis.molisWorkAccountTransition?.page(root, async () => view.dirty || Boolean(judgmentKey(root)?.value),
      () => expire(view), () => resumeReads(view));
    const observer = new MutationObserver(() => {
      if (root.isConnected) return;
      observer.disconnect();
      window.removeEventListener("beforeunload", onBeforeUnload);
      release?.();
      view.watching = false;
    });
    for (let parent = root.parentElement; parent; parent = parent.parentElement) observer.observe(parent, { childList: true });
  }
  resumeReads(view);
}

function bindJudgmentEditor(view: ModelView) {
  const { root } = view;
  let revision = 0;
  let submission: Element | undefined;
  const edit = (event: Event) => {
    if (!(event.target as Element).matches("[data-judgment-key] input, [data-judgment-pick]")) return;
    revision++;
    submission = undefined;
  };
  root.addEventListener("input", edit);
  root.addEventListener("change", edit);
  root.addEventListener("submit", event => {
    if ((event.target as Element).matches("[data-judgment-key]")) {
      revision++;
      const section = (event.target as Element).closest("[data-judgment-settings]");
      if (section) submission = section;
    }
  });
  bindJudgmentModel(root, async () => {
    // A local refresh can advance the page generation without removing this form.
    // A real navigation must never be reversed by a late preference receipt.
    if (submission && !submission.querySelector<HTMLInputElement>("[data-judgment-key] input")?.value) {
      const section = submission;
      submission = undefined;
      if (view.session === null) return null;
      const form = section.querySelector<HTMLFormElement>("[data-judgment-key]");
      if (form && root.contains(section)) form.hidden = true;
      await reconcileList(view, true);
      return null;
    }
    const { generation, edits } = view;
    const section = root.querySelector("[data-judgment-settings]");
    if (!section || !current(view) || view.dirty) return null;
    const request = ++revision;
    const page = await readPage();
    if (!current(view) || view.dirty || generation !== view.generation || edits !== view.edits ||
        request !== revision || section !== root.querySelector("[data-judgment-settings]")) return null;
    const key = judgmentKey(root);
    if (!key) return page;
    // Only the namesake rows after the error line can change while a judgment key is being entered.
    const line = section.querySelector("[data-judgment-error]");
    const fresh = page?.querySelector("[data-judgment-error]");
    if (line && fresh) {
      while (line.nextElementSibling) line.nextElementSibling.remove();
      while (fresh.nextElementSibling) section.append(fresh.nextElementSibling);
    }
    // The shared judgment handler temporarily disables its inputs until this read returns.
    requestAnimationFrame(() => {
      if (request === revision && current(view) && judgmentKey(root) === key && document.activeElement === document.body)
        key.focus({ preventScroll: true });
    });
    return null;
  });
}

export function mount(root: HTMLElement, options: ModelOptions, otherTabs: BroadcastChannel | null) {
  const existing = bound.get(root);
  if (existing) return resume(existing);
  const view = createModelView(root, options, otherTabs);
  bound.set(root, view);
  peers(view); // Drop weak entries from discarded panels.
  modelPanels.add(new WeakRef(view));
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
        view.begin(true);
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
      view.begin(true);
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
  bindModelUse(view, "default", DEFAULT_MODEL_SETTING, (model) => globalThis.t.text("workbench.settings-models.use-default-changed", { model }));
  bindModelUse(view, "image", IMAGE_MODEL_SETTING, (model) => globalThis.t.text("workbench.settings-models.use-image-changed", { model }));
  bindJudgmentEditor(view);
  resume(view);
}
