import { connectionSettingsPath } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { isAbortError, statusOf, stepOf, toastText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { refreshSurface } from "./stage.js";
import type { UiConnectionSlotChoice } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FeedSourceRunRecord } from "../projection.js";
import type { FeedRetryResult } from "../source-sync-support.js";
import { feedRunFailure, feedRunHttpStatus, type FeedRunFailure } from "../constants.js";
import type { FeedPage } from "./factory.js";

const uiText = globalThis.t;

export type SourceReadback = (check: () => void, anchor: HTMLElement | null, id?: string) => Promise<void>;
interface SourceAnswer { source: { source_id: string } }
interface SyncAnswer { created?: number; deduped?: number; run?: FeedSourceRunRecord }

/** What each kind of failed pull says (run-failure.ts decides which). The table stays beside its translator call so the translation gate sees
 *  the keys; `Record<FeedRunFailure, …>` makes both copies cover every kind. */
const RUN_FAILURE: Readonly<Record<FeedRunFailure, string>> = Object.freeze({
  kept: "feed.run.existing-kept-retry-later",
  refused: "feed.run.source-refused-access",
  not_feed: "feed.run.not-rss-atom",
  unusable: "feed.run.unusable-response",
  unavailable: "feed.run.source-unavailable",
  search_quota: "feed.run.search-quota",
});

/** The person may be looking at a different source by the time a retry finishes. */
function fromSource(name: string | undefined, message: string): string {
  if (!name) return message;
  const named = uiText.text("common.punctuation.label-value", { label: name, value: message });
  return toastText(named, () => message);
}

function showSyncResult(host: FeedPage["host"], { created, deduped, run }: SyncAnswer, name?: string): void {
  const kind = run && feedRunFailure({ ...run, http_status: feedRunHttpStatus(run.receipt) }), reason = kind ? uiText.text(RUN_FAILURE[kind]) : null;
  const result = reason ? uiText.text("feed.sources.pull-failed-reason", { reason })
    : uiText.text(run?.outcome === "partial" ? "feed.sources.pull-partial" : "feed.sources.pull-complete-created-new-deduped-deduplicated", { created: created || 0, deduped: deduped || 0 });
  host.showToast(fromSource(name, result), Boolean(reason));
}

const OPEN_CONFIG = "[data-feed-task-config]:not([hidden])", ADD_FORM = "[data-feed-add-form]", REGISTER = "[data-feed-source-register]";
const SOURCE_OPERATION_BUTTONS = "[data-feed-sources-close],[data-feed-setup-back],[data-feed-source-register],[data-source-config-save],[data-source-settings-reset]";
/** What 「保存来源设置」 saves: the source's details (one call) and its pull schedule (another). */
const DETAIL_FIELDS = "[data-source-config-field]", SCHEDULE_FIELDS = "[data-source-schedule-frequency]";

/** Whether a field differs from what the page was drawn with. */
function edited(control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): boolean {
  if (control instanceof HTMLSelectElement) return [...control.options].some(option => option.selected !== option.defaultSelected);
  return control instanceof HTMLInputElement && control.type === "checkbox" ? control.checked !== control.defaultChecked : control.value !== control.defaultValue;
}

/** What the person changed in a source's settings, part by part. */
function settingsEdits(area: ParentNode): { details: boolean; schedule: boolean } {
  const changed = (selector: string) => [...area.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector)].some(edited);
  return { details: changed(DETAIL_FIELDS), schedule: changed(SCHEDULE_FIELDS) };
}

/** The save and discard buttons are there to press only while something is changed. */
function reflectSettingsEdits(area: ParentNode): void {
  const { details, schedule } = settingsEdits(area);
  area.querySelectorAll<HTMLButtonElement>("[data-source-config-save],[data-source-settings-reset]").forEach(button => button.disabled = !details && !schedule);
}

/** A saved part's fields become what the page now holds, so the next save sends only what is still changed. */
function markSaved(area: ParentNode, selector: string): void {
  for (const control of area.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector)) {
    if (control instanceof HTMLSelectElement) for (const option of control.options) option.defaultSelected = option.selected;
    else control.defaultValue = control.value;
  }
}

/** Reset a draft to the latest owner-rendered defaults, including the native select's visible adapter. */
function resetSourceControls(area: ParentNode, selector = "input,select,textarea"): void {
  for (const control of area.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector)) {
    if (control instanceof HTMLSelectElement) control.value = [...control.options].find(option => option.defaultSelected)?.value ?? control.options[0]?.value ?? "";
    else { control.value = control.defaultValue; if (control instanceof HTMLInputElement) control.checked = control.defaultChecked; }
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

/** A refresh replaces controls while this dialog retains the operation's busy flag. */
function reflectSourceBusy(page: FeedPage, dialog: HTMLElement): void {
  const busy = dialog.hasAttribute("aria-busy");
  page.all<HTMLButtonElement>(SOURCE_OPERATION_BUTTONS, dialog).forEach(control => control.disabled = busy);
  page.all("[data-feed-task-config],[data-feed-add-form],[data-feed-add-account]", dialog).forEach(area => area.inert = busy);
  // Saving and discarding stay off while a source's settings hold nothing changed.
  if (!busy) page.all<HTMLElement>("[data-source-settings]", dialog).forEach(reflectSettingsEdits);
}

/** The source form owns one in-flight operation; its lifetime also clears busy UI on a view change. */
function beginSourceOperation(page: FeedPage, button: HTMLButtonElement) {
  const dialog = button.closest<HTMLElement>("[data-feed-sources-dialog]");
  if (button.disabled || dialog?.hasAttribute("aria-busy")) return null;
  const area = button.closest<HTMLElement>("[data-plugin-record-slot],[data-source-settings],[data-feed-task-config],[data-feed-add-form],[data-feed-add-account]") || (dialog && page.q(button.matches(REGISTER) ? ADD_FORM : OPEN_CONFIG, dialog)), inert = area?.inert || false;
  button.disabled = true; if (area) area.inert = true; dialog?.setAttribute("aria-busy", "true");
  const controls = dialog ? page.all<HTMLButtonElement>(SOURCE_OPERATION_BUTTONS, dialog) : [];
  const disabled = new Map(controls.map(control => [control, control === button ? false : control.disabled])); if (dialog) reflectSourceBusy(page, dialog);
  const release = page.pending(() => { if (button.isConnected) button.disabled = false; if (dialog?.isConnected) { dialog.removeAttribute("aria-busy"); reflectSourceBusy(page, dialog); page.all<HTMLButtonElement>(SOURCE_OPERATION_BUTTONS, dialog).forEach(control => control.disabled = disabled.get(control) ?? false); } if (area?.isConnected) area.inert = inert; page.all<HTMLElement>("[data-source-settings]").forEach(reflectSettingsEdits); });
  return { area: area || dialog, release };
}

/**
 * A source's account: what the trusted Host says is on it (never the directory), the picker, and, for a source just added here
 * with none yet, the platform's connection card in the row. An older source without one keeps the picker (whose dialog shows the
 * same card when there is no account at all).
 */
function sourceAccounts(page: FeedPage, status: (area: ParentNode | null, message: unknown) => void, reread: SourceReadback) {
  const { host, q } = page, added = new Set<string>();
  const reflectChoice = (region: HTMLElement, choice: UiConnectionSlotChoice | null) => {
    const select = q<HTMLSelectElement>("[data-plugin-record-slot-account]", region);
    if (select) { select.replaceChildren(new Option(choice?.label || uiText.text("feed.sources.choose-account-connection"), choice?.connection_id || "")); select.disabled = Boolean(choice); }
    let button = q<HTMLButtonElement>("[data-feed-account-picker]", region);
    if (!button) { button = document.createElement("button"); button.type = "button"; button.className = "mw-btn mw-btn--secondary"; button.dataset.feedAccountPicker = "true"; select?.after(button); }
    button.textContent = choice?.label || uiText.text("feed.sources.choose-account-connection"); button.disabled = Boolean(choice);
    // The frame sees only the selected label. The account directory stays with the host.
    if (select) select.hidden = true;
    region.dataset.feedChoiceLoaded = "true";
    status(region, uiText.text(choice ? "feed.sources.source-has-account-use-another-disconnect-source-first" : "feed.sources.choose-account-source-saves-once"));
  };
  const loadChoice = async (region: HTMLElement) => {
    if (region.dataset.loading || region.dataset.feedChoiceLoaded) return; region.dataset.loading = "true";
    const release = page.pending(() => { if (region.isConnected) delete region.dataset.loading; });
    const slot = JSON.parse(region.dataset.pluginRecordSlot!) as { slot_id: string; record_key: string };
    const check = page.guard();
    try { const choice = await host.connectionSlot({ ...slot, mode: "read", signal: page.signal() }); check(); if (region.isConnected) { reflectChoice(region, choice); if (added.delete(slot.record_key) && !choice) void needAccount(region, slot); } } finally { release(); }
  };
  /**
   * A source with no account yet: the platform's connection card in this row (ASC-70, §13.5). Connected, the source is pulled for the
   * first time, once; cancelled, nothing changes and the
   * picker stays. The card's folded line says how it ended, so the row's own status line says nothing more while the card is there
   * (it is the picker's line, back with the picker). A person who left the source (another selection, a redraw) ends the card with
   * nothing done.
   */
  const needAccount = async (region: HTMLElement, slot: { slot_id: string; record_key: string }) => {
    const check = page.guard(), place = document.createElement("div");
    place.dataset.feedConnectionNeed = ""; q("[data-feed-connection-status]", region)?.before(place);
    const picker = q<HTMLElement>("[data-feed-account-picker]", region); if (picker) picker.hidden = true;
    status(region, "");
    try {
      const outcome = await host.connectionNeed(place, { kind: "slot", slot_id: slot.slot_id, record_key: slot.record_key }, { signal: page.signal() });
      if (outcome.status !== "connected") { check(); if (picker) picker.hidden = false; status(region, uiText.text("feed.sources.choose-account-source-saves-once")); return; }
      // The account is connected: the source's first pull is owed wherever the person is by now.
      const result = await page.api<SyncAnswer>("/sources/" + encodeURIComponent(slot.record_key) + "/sync", "POST", {});
      showSyncResult(host, result);
      await reread(check, region);
    } catch (error) {
      if (isAbortError(error)) return;
      page.failed(check, error, () => { if (picker) picker.hidden = false; place.remove(); status(region, error); });
    }
  };
  return { loadChoice, added: (id: string) => void added.add(id) };
}

function showSourcePanel(page: FeedPage, view: string, kind: string): HTMLElement | undefined {
  const { host, q, all } = page;
  page.panel = view;
  const dialog = q("[data-feed-sources-dialog]"), workbench = q("[data-feed-workbench]") || host.root;
  if (!dialog) return;
  const previousKind = dialog.dataset.setupKind;
  if (kind) dialog.dataset.setupKind = kind; else if (view === "setup") kind = previousKind || "";
  const config = view === "settings" || view === "rules", setup = view === "setup";
  if (!setup || kind !== previousKind) {
    all("[data-feed-add-error],[data-feed-source-error]", dialog).forEach(node => { node.hidden = true; node.textContent = ""; });
  }
  dialog.hidden = view === "messages"; workbench.dataset.feedView = view === "choose" || setup ? "add" : view;
  if (view === "messages") return;
  const titles: Record<string, string> = { web_query: "feed.sources.web-search", github: "feed.add-source.github", gmail: "feed.add-source.gmail", account: "feed.add-source.other-account" };
  const title = q("h2", dialog); if (title) title.textContent = uiText.text(config ? view === "rules" ? "feed.sources.capture-rules" : "feed.sources.source-settings" : setup ? (Object.hasOwn(titles, kind) ? titles[kind]! : "feed.sources.add-source") : "feed.sources.add-source");
  if (title && setup && kind.includes(":")) title.textContent = q('[data-feed-choose-kind="' + CSS.escape(kind) + '"] strong', dialog)?.textContent ?? title.textContent;
  const description = q("[data-feed-setup-description]", dialog); if (description) description.textContent = uiText.text(config ? view === "rules" ? "feed.sources.write-preview-rules-here-then-choose-which-messages" : "feed.sources.manage-source-details-pull-frequency-connection-status" : setup ? "feed.sources.after-adding-source-set-its-pull-schedule-capture" : "feed.sources.choose-source-follow");
  for (const [selector, visible] of [["[data-feed-source-choices]", !config && !setup], ["[data-feed-source-setup]", setup], ["[data-feed-task-configs]", config]] as const) { const node = q(selector, dialog); if (node) node.hidden = !visible; }
  all("[data-feed-task-config]", dialog).forEach(node => node.hidden = node.dataset.feedTaskConfig !== page.selection);
  all("[data-feed-config-section]", dialog).forEach(node => node.hidden = node.dataset.feedConfigSection !== view);
  const draft = q<HTMLFormElement>(ADD_FORM, dialog);
  // Choosing another source after a completed write leaves its read-back receipt behind.
  if (view === "choose") for (const saved of all<HTMLFormElement>("form[data-saved-source-id]", dialog)) {
    saved.reset();
    delete saved.dataset.savedSourceId;
  }
  if (draft && setup && kind !== previousKind) delete draft.dataset.createdSourceId;
  const back = q("[data-feed-setup-back]", dialog); if (back) back.hidden = false;
  all("[data-feed-setup-kind]", dialog).forEach(panel => {
    panel.hidden = !setup || panel.dataset.feedSetupKind !== kind;
    const account = q<HTMLFormElement>("[data-feed-add-account]", panel);
    const saved = Boolean((account ?? draft)?.dataset.savedSourceId);
    all<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input,select,textarea", panel).forEach(input => input.disabled = panel.hidden || saved || Boolean(draft?.dataset.createdSourceId));
    const submit = account && q<HTMLButtonElement>('button[type="submit"]', account);
    if (submit) submit.textContent = uiText.text(saved ? "feed.ui.reload-source-list" : "feed.ui.create-source");
  });
  if (draft) {
    draft.hidden = !setup || kind === "github" || kind === "gmail" || kind === "account";
    const name = q<HTMLTextAreaElement>("[data-feed-add-name]", draft), frequency = q<HTMLSelectElement>("[data-feed-create-frequency]", draft);
    if (name) name.disabled = Boolean(draft.dataset.createdSourceId || draft.dataset.savedSourceId);
    if (frequency) frequency.disabled = Boolean(draft.dataset.savedSourceId);
  }
  const create = q<HTMLButtonElement>(REGISTER, dialog);
  if (create) {
    create.hidden = Boolean(draft?.hidden);
    create.dataset.feedSourceRegister = kind;
    create.textContent = uiText.text(draft?.dataset.savedSourceId ? "feed.ui.reload-source-list" : draft?.dataset.createdSourceId ? "feed.ui.save-pull-schedule" : "feed.sources.add-source");
  }
  // A source's settings save in place (one 「保存来源设置」 under the parts it saves), so the footer is only the add flow's.
  const footer = q("[data-feed-sources-footer]", dialog); if (footer) footer.hidden = config;
  reflectSourceBusy(page, dialog);
  all("[data-feed-footer-kind]", dialog).forEach(node => node.hidden = !setup || node.dataset.feedFooterKind !== kind);
  all("button[data-feed-view]").forEach(button => { if (button.dataset.feedView === view) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current"); });
  return dialog;
}

/** Source selection/configuration belongs to this mount; account choice belongs to the trusted Host. */
export function feedSources(page: FeedPage) {
  const { host, q, all } = page;
  let previous = "all";
  const field = (area: ParentNode, selector: string) => q<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(selector, area)?.value || "";
  const status = (area: ParentNode | null, message: unknown) => {
    if (!area?.isConnected) return null;
    const dialog = area instanceof HTMLElement ? area.closest("[data-feed-sources-dialog]") : null;
    const node = q("[data-source-action-status],[data-feed-add-error]", area)
      ?? q("[data-feed-connection-status]", area)
      ?? (dialog && q("[data-feed-source-error]", dialog));
    if (!node) return null;
    node.hidden = !message;
    if (typeof message === "string") node.textContent = message;
    else molisWorkRequest.show(node, message);
    return node;
  };
  const saveSchedule = (id: string, frequency: string) => page.api("/sources/" + encodeURIComponent(id) + "/schedule", "PUT",
    frequency === "manual" ? { mode: "manual" } : { mode: "interval", enabled: true, interval_minutes: Number(frequency) });
  const changed = (id?: string) => id ? page.refreshSubject("source", id) : page.refresh();
  // The source command has answered. Only the list can be retried here, even when reading it fails again.
  const reread: SourceReadback = async (check, anchor, id) => {
    const area = anchor?.closest<HTMLElement>("[data-source-settings],[data-feed-out-rules]");
    try {
      await page.reread(check, changed(id));
      if (area && page.holds(check) && anchor?.hasAttribute("data-feed-source-reload")) status(area, "");
    } catch (error) {
      const note = area && !area.closest("[hidden]") && status(area, error);
      if (!note) return page.error(error);
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "mw-btn mw-btn--link";
      retry.dataset.feedSourceReload = "";
      const rules = area.hasAttribute("data-feed-out-rules");
      retry.textContent = uiText.text(rules ? "feed.rule-authoring.reload-list" : "feed.ui.reload-source-list");
      note.prepend(uiText.text(rules ? "feed.rule-authoring.list-not-updated" : "feed.sources.list-not-updated"), " ");
      note.append(" ", retry);
    }
  };
  const { loadChoice, added } = sourceAccounts(page, status, reread);
  // A new choice starts another draft even before the person types, including for the same kind of source.
  const submissions = new WeakMap<HTMLFormElement, () => void>();
  const show = (view: string, kind = "") => {
    const dialog = showSourcePanel(page, view, kind);
    if (view === "choose" && dialog) for (const form of all<HTMLFormElement>("[data-feed-add-account],[data-feed-add-form]", dialog)) submissions.delete(form);
    if (view === "messages") page.flushMessages();
    if (view !== "settings" || !dialog) return;
    const region = q(OPEN_CONFIG + " [data-plugin-record-slot]", dialog);
    if (region) void loadChoice(region).catch(error => page.error(error, q("[data-feed-connection-status]", region)));
  };
  const select = (id: string, intent: string) => {
    const changed = previous !== id; previous = id;
    all("[data-feed-task],[data-feed-task-toggle]").forEach(node => { const active = (node.dataset.feedTask || node.dataset.feedTaskToggle) === id; node.classList.toggle("is-selected", active); node.setAttribute("aria-selected", String(active)); if (active) node.setAttribute("aria-current", "page"); else node.removeAttribute("aria-current"); });
    all("[data-source-detail]").forEach(node => node.hidden = node.dataset.sourceDetail !== id);
    // A redraw keeps what the person was still changing (factory.ts), so whether there is something to save is read again.
    all("[data-source-settings]").forEach(reflectSettingsEdits);
    if (host.mount?.surface === "source-workbench") { const region = q('[data-source-detail="' + CSS.escape(id) + '"] [data-plugin-record-slot]'); if (region) void loadChoice(region).catch(error => page.error(error, q("[data-feed-connection-status]", region))); }
    const chosen = all("[data-feed-task]").find(node => node.dataset.feedTask === id);
    const title = q("[data-feed-task-title]");
    if (title) title.textContent = chosen?.querySelector("strong")?.textContent || uiText.text("feed.sources.all-messages");
    all('button[data-feed-view]:not([data-feed-view="messages"]),.feed-source-tabs').forEach(node => node.hidden = id === "all" || id === "other");
    const sync = q<HTMLButtonElement>("[data-feed-current-sync]"); if (sync) { sync.hidden = id === "all" || id === "other"; sync.dataset.feedSourceSync = id; sync.disabled = chosen?.dataset.feedSourceCanSync !== "true" || chosen.dataset.feedSourceState === "syncing"; sync.toggleAttribute("data-source-rebuild", chosen?.hasAttribute("data-feed-source-rebuild") === true); }
    const workbench = q("[data-feed-workbench]") || host.root;
    workbench.dataset.selectedSource = id;
    if (intent !== "restore" || changed) {
      workbench.dataset.railOpen = "false";
      const menu = q<HTMLDetailsElement>("[data-feed-source-menu]"); if (menu) menu.open = false;
      q("[data-feed-rail-toggle]")?.setAttribute("aria-expanded", "false");
    }
    if (changed && page.panel === "messages") show("messages");
  };
  page.listen("toggle", event => { const menu = event.target instanceof HTMLDetailsElement && event.target.matches("[data-feed-source-menu]") ? event.target : null; if (!menu) return; (q("[data-feed-workbench]") || host.root).dataset.railOpen = String(menu.open); q("[data-feed-rail-toggle]", menu)?.setAttribute("aria-expanded", String(menu.open)); });
  const run = async (button: HTMLButtonElement, work: () => Promise<void>) => {
    const operation = beginSourceOperation(page, button); if (!operation) return;
    const check = page.guard(), { area, release } = operation;
    try { await work(); }
    catch (error) { page.failed(check, error, () => { if (!status(area, error)) page.error(error); }); }
    // A view that was left has already let the form go (beginSourceOperation).
    finally { if (page.holds(check)) release(); }
  };
  /**
   * A source's earlier pulls: the page read again with that source's runs continuing where the shown ones end, and added under them;
   * the button moves on, or goes after the last.
   */
  const moreRuns = async (button: HTMLButtonElement) => {
    const id = button.dataset.feedRunSource!, ledger = button.previousElementSibling;
    const surface = await refreshSurface(host, { ...page.input(), runs: JSON.stringify({ source_id: id, cursor: button.dataset.feedRunPage! }) }, page.signal());
    const earlier = surface.querySelector(`[data-feed-run-ledger="${CSS.escape(id)}"]`);
    if (!ledger?.isConnected) return;
    ledger.append(...earlier?.children ?? []);
    const next = earlier?.nextElementSibling;
    if (next instanceof HTMLElement && next.dataset.feedRunPage) button.dataset.feedRunPage = next.dataset.feedRunPage;
    else button.remove();
  };
  // Navigation frees a form immediately. A later edit or submission owns that form even while the previous write finishes.
  for (const type of ["input", "change"] as const) page.listen(type, event => {
    const form = event.target instanceof Element && event.target.closest<HTMLFormElement>("[data-feed-add-account],[data-feed-add-form]");
    if (form) submissions.delete(form);
    const settings = event.target instanceof Element && event.target.matches(DETAIL_FIELDS + "," + SCHEDULE_FIELDS) ? event.target.closest<HTMLElement>("[data-source-settings]") : null;
    if (settings) reflectSettingsEdits(settings);
  });
  // Another service's account (BL-917): the name follows the picked service until the person edits it, and the link goes to that service.
  page.listen("input", event => { const input = event.target instanceof HTMLElement && event.target.matches("[data-feed-account-name]") ? event.target : null; if (input) input.dataset.edited = "true"; });
  page.listen("change", event => {
    const service = event.target instanceof HTMLSelectElement && event.target.matches("[data-feed-account-service]") ? event.target : null; if (!service) return;
    const card = service.closest("[data-feed-setup-kind]"), option = service.selectedOptions[0], name = card && q<HTMLTextAreaElement>("[data-feed-account-name]", card), link = card && q<HTMLAnchorElement>("[data-feed-account-settings]", card);
    if (name && !name.dataset.edited) name.value = option?.dataset.feedAccountTitle || service.value;
    if (link && option?.dataset.serviceId) {
      const project = new URL(link.href, location.href).searchParams.get("project");
      link.href = connectionSettingsPath(option.dataset.serviceId, project);
    }
  });
  page.listen("submit", event => {
    const form = event.target instanceof HTMLFormElement ? event.target : null; if (!form?.matches("[data-feed-add-account],[data-feed-add-form]")) return;
    event.preventDefault(); const button = form.querySelector<HTMLButtonElement>('button[type="submit"],[data-feed-source-register]') || q<HTMLButtonElement>(REGISTER);
    if (!button || button.disabled || form.closest("[data-feed-sources-dialog]")?.hasAttribute("aria-busy")) return;
    // Validate synchronously before beginSourceOperation marks the form inert, or Chromium suppresses the native bubble and focus.
    if (!form.reportValidity()) return;
    void run(button, async () => {
      const check = page.guard();
      submissions.set(form, check);
      const dialog = form.closest<HTMLElement>("[data-feed-sources-dialog]"), setup = dialog?.dataset.setupKind;
      const owns = () => submissions.get(form) === check && dialog?.dataset.setupKind === setup;
      const option = form.querySelector<HTMLSelectElement>("[data-feed-account-service]")?.selectedOptions[0];
      const account = form.dataset.feedAddAccount || option?.dataset.serviceId, kind = button.dataset.feedSourceRegister || "";
      const panel = q('[data-feed-setup-kind="' + CSS.escape(kind) + '"]', form);
      const values = Object.fromEntries(all<HTMLInputElement>("[data-feed-field]:enabled", form).map(input => [input.dataset.feedField!, input.value]));
      const name = field(form, "[data-feed-add-name]").trim();
      const body = account ? { service: account, ...(option ? { integration_id: option.value } : {}), name: field(form, "[data-feed-account-name]") }
        : kind === "web_query" ? { kind, name, query: field(form, '[data-feed-source-value="web_query"]') }
        : { kind: "configured", name, integration_id: kind.split(":")[1], values, preset_id: panel && field(panel, "[data-feed-preset-id]") || undefined };
      // Read as pressed: the person may have moved on before the second write is sent.
      const saved = form.dataset.savedSourceId, frequency = field(form, "[data-feed-create-frequency]");
      const created = form.dataset.createdSourceId;
      let id = saved || created;
      if (!id) {
        const result = await page.api<SourceAnswer>(account ? "/sources/accounts" : "/sources", "POST", body);
        id = result.source.source_id;
        if (account) added(id);
      }
      // The first PUT may have taken effect without a reply. A retry must also apply a switch to manual.
      if (!saved && frequency && (created || frequency !== "manual")) try { await saveSchedule(id, frequency); }
      catch (error) {
        const missing = statusOf(error) === 404;
        const uncertain = stepOf(error) === "check_result";
        const lead = missing ? "" : uiText.text(uncertain ? "feed.sources.source-added" : "feed.sources.source-added-pull-schedule-wasn-t-saved");
        if (owns()) {
          if (missing) delete form.dataset.createdSourceId;
          else form.dataset.createdSourceId = id;
          if (page.holds(check)) show("setup", kind);
        }
        await page.reread(check, changed(missing ? undefined : id)).catch(page.error);
        page.failed(check, error, () => { const node = status(form, error); if (lead) node?.prepend(lead, " "); }, lead || undefined);
        return;
      }
      // The registration and schedule are complete. A failed read retries neither write.
      try { await page.reread(check, changed(id)); }
      catch (error) {
        if (!owns()) { page.error(error); return; }
        delete form.dataset.createdSourceId;
        form.dataset.savedSourceId = id;
        show("setup", setup);
        status(form, error)?.prepend(uiText.text("feed.sources.source-added"), " ", uiText.text("feed.factory.list-refresh-failed-input-kept"), " ");
        return;
      }
      if (owns()) {
        form.reset();
        delete form.dataset.createdSourceId;
        delete form.dataset.savedSourceId;
      }
      // A person who moved on stays where they are and is told; one still here is taken to the source.
      if (!owns() || !page.holds(check)) { host.showToast(uiText.text("feed.sources.source-added")); return; }
      page.select(id, "open", account ? "settings" : "messages");
      host.openView({ surface: "workbench", id, panel: account ? "settings" : "messages", intent: "open" });
    });
  });
  /**
   * 「保存来源设置」: the details and the pull schedule are two calls, so only a part that changed is sent, the details first. A part
   * that did not save says which one it is, and what is still changed stays on the page to try again (DESIGN「Copy」).
   */
  const validateSettings = (button: HTMLButtonElement): boolean => {
    const area = button.closest<HTMLElement>("[data-source-settings]");
    if (!area || !settingsEdits(area).details) return true;
    return !all<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(DETAIL_FIELDS, area).some(control => !control.reportValidity());
  };
  const saveSettings = async (button: HTMLButtonElement) => {
    const area = button.closest<HTMLElement>("[data-source-settings]"), id = button.dataset.sourceId!;
    if (!area) return;
    const edits = settingsEdits(area), check = page.guard();
    // Both parts are read as pressed: the person may have moved on before the second is sent.
    const frequency = field(area, SCHEDULE_FIELDS);
    if (edits.details) {
      // Each unedited field still belongs to the latest source, not to the view in which Save was pressed.
      const fields = all<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(DETAIL_FIELDS, area).filter(edited);
      const entries = (configured: boolean) => fields.filter(input => input.hasAttribute("data-source-value") === configured)
        .map(input => [input.dataset.sourceConfigField!, input.value] as const);
      const values = entries(true);
      try {
        await page.api("/sources/" + encodeURIComponent(id), "PATCH", {
          ...Object.fromEntries(entries(false)), ...(values.length ? { values: Object.fromEntries(values) } : {}),
        });
      } catch (error) {
        const lead = uiText.text(edits.schedule ? "feed.sources.settings-not-saved" : "feed.sources.details-not-saved");
        page.failed(check, error, () => status(area, error)?.prepend(lead, " "), lead);
        return;
      }
      // Only the fields still on show are marked: what was typed after moving on and back is not saved yet.
      if (page.holds(check)) markSaved(area, DETAIL_FIELDS);
    }
    if (edits.schedule) {
      try { await saveSchedule(id, frequency); }
      catch (error) {
        const lead = uiText.text(edits.details ? "feed.sources.details-saved-schedule-not-saved" : "feed.sources.schedule-not-saved");
        page.failed(check, error, () => { reflectSettingsEdits(area); status(area, error)?.prepend(lead, " "); }, lead);
        return;
      }
      if (page.holds(check)) markSaved(area, SCHEDULE_FIELDS);
    }
    if (page.holds(check)) status(area, "");
    host.showToast(uiText.text("feed.sources.source-settings-saved"));
    await reread(check, button, id);
  };
  const click = async (target: Element, event: MouseEvent): Promise<boolean> => {
    const reload = target.closest<HTMLButtonElement>("[data-feed-source-reload]");
    if (reload) { await run(reload, () => reread(page.guard(), reload)); return true; }
    const pick = target.closest<HTMLButtonElement>("[data-feed-account-picker]");
    // The account lives with the trusted Host, not in the page document: after a choice its slot is read again, also when the
    // document reads back unchanged and is not redrawn.
    if (pick) {
      const region = pick.closest<HTMLElement>("[data-plugin-record-slot]");
      if (!region) return true;
      await run(pick, async () => {
        const check = page.guard(), id = page.selection;
        const slot = JSON.parse(region.dataset.pluginRecordSlot!) as { slot_id: string; record_key: string };
        region.dataset.feedConnectionActive = "true";
        let choice: UiConnectionSlotChoice | null;
        try { choice = await host.connectionSlot({ ...slot, mode: "choose", anchor: pick, signal: page.signal() }); }
        finally { delete region.dataset.feedConnectionActive; }
        check();
        if (id !== page.selection || !choice) return;
        delete region.dataset.feedChoiceLoaded;
        host.showToast(uiText.text(region.hasAttribute("data-feed-source-disabled") ? "feed.sources.account-saved-source-disconnected-choose-resume-source-before" : "feed.sources.account-saved"));
        await reread(check, pick, id);
        if (page.holds(check)) page.select(id, "restore", "settings");
      });
      return true;
    }
    const task = target.closest<HTMLElement>("[data-feed-task],[data-feed-task-toggle],[data-open-source-record]");
    if (task) { const id = task.dataset.feedTask || task.dataset.feedTaskToggle || task.dataset.openSourceRecord || "all"; page.select(id, "open"); host.openView({ surface: "workbench", id, intent: "open" }); return true; }
    const view = target.closest<HTMLElement>("button[data-feed-view]"); if (view) { show(view.dataset.feedView!); return true; }
    const clearCreatedDraft = () => {
      const form = q<HTMLFormElement>(ADD_FORM);
      if (!form?.dataset.createdSourceId) return;
      delete form.dataset.createdSourceId;
      form.reset();
    };
    if (target.closest("[data-feed-add-toggle]")) { const panel = q<HTMLFormElement>(ADD_FORM)?.dataset.createdSourceId ? "setup" : "choose"; if (host.mount?.surface !== "workbench") host.openView({ surface: "workbench", id: page.selection, panel, intent: "open" }); else show(panel); return true; }
    const choice = target.closest<HTMLElement>("[data-feed-choose-kind]"); if (choice) { show("setup", choice.dataset.feedChooseKind); return true; }
    if (target.closest("[data-feed-sources-open],[data-feed-setup-back]")) { clearCreatedDraft(); if (host.mount?.surface !== "workbench") host.openView({ surface: "workbench", id: page.selection, panel: "choose", intent: "open" }); else show("choose"); return true; }
    if (target.closest("[data-feed-sources-close]")) { const dialog = q("[data-feed-sources-dialog]"); if (dialog?.hasAttribute("aria-busy")) return true; clearCreatedDraft(); const area = q(OPEN_CONFIG); if (area) { resetSourceControls(area, DETAIL_FIELDS + "," + SCHEDULE_FIELDS); status(area, ""); } show("messages"); return true; }
    const config = target.closest<HTMLElement>("[data-feed-task-config-open]"); if (config) { page.select(config.dataset.feedTaskConfigOpen!, "open", "settings"); show("settings"); return true; }
    const register = target.closest<HTMLButtonElement>(REGISTER); if (register) { event.preventDefault(); const form = q<HTMLFormElement>(ADD_FORM); form?.requestSubmit(); return true; }
    const reset = target.closest("[data-source-settings-reset]");
    if (reset) { const area = reset.closest<HTMLElement>("[data-source-settings]"); if (area) { resetSourceControls(area, DETAIL_FIELDS + "," + SCHEDULE_FIELDS); status(area, ""); reflectSettingsEdits(area); } return true; }
    const runPager = target.closest<HTMLButtonElement>("[data-feed-run-page]");
    if (runPager) { await run(runPager, () => moreRuns(runPager)); return true; }
    const configSave = target.closest<HTMLButtonElement>("[data-source-config-save]");
    if (configSave) {
      if (configSave.disabled || configSave.closest("[data-feed-sources-dialog]")?.hasAttribute("aria-busy")) return true;
      // Validate synchronously before beginSourceOperation locks the settings panel inert.
      if (!validateSettings(configSave)) return true;
      await run(configSave, () => saveSettings(configSave));
      return true;
    }
    const runtime = target.closest<HTMLButtonElement>("[data-source-runtime-action],[data-feed-source-sync]");
    if (runtime) {
      await run(runtime, async () => {
        const check = page.guard();
        const action = runtime.dataset.sourceRuntimeAction || "sync";
        const id = runtime.dataset.sourceId || runtime.dataset.feedSourceSync!;
        const name = runtime.dataset.sourceName;
        if (action === "retry") {
          let result: FeedRetryResult;
          try { result = await page.api<FeedRetryResult>("/sources/" + encodeURIComponent(id) + "/retry", "POST", {}); }
          catch (error) {
            // Earlier messages may already be in. Keep the error and reread the count.
            page.failed(check, error, () => { page.error(error); void reread(check, runtime); }, name);
            return;
          }
          const { recovered, blocked, conflicts, set_aside } = result;
          const incomplete = Boolean(blocked || conflicts || set_aside);
          const message = [];
          if (recovered || !incomplete) message.push(uiText.text("feed.sources.retry-recovered", { count: recovered }));
          if (blocked) message.push(uiText.text("feed.sources.retry-blocked", { count: blocked }));
          if (conflicts) message.push(uiText.text("feed.sources.retry-conflicts", { count: conflicts }));
          if (set_aside) message.push(uiText.text("feed.sources.retry-set-aside", { count: set_aside }));
          host.showToast(fromSource(name, message.join(" ")), incomplete);
          await reread(check, runtime);
          return;
        }
        const result = await page.api<SyncAnswer>("/sources/" + encodeURIComponent(id) + "/" + action, "POST", runtime.hasAttribute("data-source-retry-set-aside") ? { retry_set_aside: true }
          // `pullRebuilds`: this pull finds a new position.
          : runtime.hasAttribute("data-source-rebuild") ? { mode: "rebuild_cursor" } : {});
        if (action === "sync") showSyncResult(host, result, name);
        else host.showToast(uiText.text(action === "pause" ? "feed.sources.source-paused-messages-history-retained" : action === "resume" ? "feed.sources.source-resumed" : "feed.sources.account-disconnected-no-further-pulls-will-run"));
        await reread(check, runtime, action === "sync" ? undefined : id);
      });
      return true;
    }
    const remove = target.closest<HTMLButtonElement>("[data-source-delete]"); if (remove) { await run(remove, async () => {
      // Deleting the local history is real deletion and is confirmed once (C-08); keeping it is undone by adding the same source again, so it
      // happens at once and says so (spec slimming §5.4: no extra confirmation for what can be undone).
      const local = remove.dataset.sourceDelete === "delete_local_history";
      if (local) { const check = page.guard(); const yes = await host.confirm({ title: uiText.text("feed.sources.delete-source-together-its-local-messages-materials-inbox"),
        confirmLabel: uiText.text("feed.ui.delete-local-history-too"), tone: "danger" }); check(); if (!yes) return; }
      const check = page.guard();
      const deletedId = remove.dataset.sourceId!;
      await page.api("/sources/" + encodeURIComponent(deletedId), "DELETE", { history_decision: remove.dataset.sourceDelete });
      const addForm = q<HTMLFormElement>(ADD_FORM);
      if (addForm?.dataset.createdSourceId === deletedId) { delete addForm.dataset.createdSourceId; addForm.reset(); }
      host.showToast(uiText.text(local ? "feed.journal.deleted-with-history" : "feed.sources.source-deleted-history-kept"));
      if (page.holds(check)) show("messages");
      await reread(check, host.mount?.surface === "source-workbench" ? remove : null, deletedId);
    }); return true; }
    return false;
  };
  return { click, select, show, reread };
}
