import { renderSwitch, renderTextarea } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioSettingsView } from "../actions.js";
import { STUDIO_STANDARD_NAMES } from "./standard-names.js";
import { esc, key, press, type StudioCalls, type StudioHost, t } from "./page.js";

const GROUPS = { code: "plugin-builder.settings.group.code", interface: "plugin-builder.settings.group.interface", language: "plugin-builder.settings.group.language", sandbox: "plugin-builder.settings.group.sandbox", platform: "plugin-builder.settings.group.platform" } as const;

/** What the team works by: advice the person can turn off, and rules of their own. None of it holds up a build or an installation. */
export function settingsPage(root: HTMLElement, call: StudioCalls, signal: AbortSignal, failed: (error: unknown, fallback?: string) => void, confirm: StudioHost["confirm"], done: () => void) {
  let view: StudioSettingsView | null = null;
  let pending: StudioSettingsView["settings"] | undefined;
  let saving: Promise<void> | undefined;
  let editing = false, leaving = false;
  const status = (message: string, retry = false) => {
    root.querySelector<HTMLElement>("[role=status]")!.textContent = message;
    root.querySelector<HTMLElement>("[data-act=settings-retry]")!.hidden = !retry;
  };
  const draw = () => {
    if (!view) return;
    const { effective, settings } = view;
    root.innerHTML = `<div class="as-settings"><header>${press("settings-done", t("plugin-builder.settings.done"), { icon: "chevron-left" })}<h1>${esc(t("plugin-builder.page.settings"))}</h1><span class="as-note" role="status"></span>${press("settings-retry", t("common.control.retry"), { attrs: { hidden: true } })}</header><p class="as-note">${esc(t("plugin-builder.settings.note"))}</p>`
      + (Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map(group => `<section ${key(group)}><h2>${esc(t(GROUPS[group]))}</h2>${effective.standards.filter(one => one.group === group && Object.hasOwn(STUDIO_STANDARD_NAMES, one.id)).map(one =>
        renderSwitch({ label: t(STUDIO_STANDARD_NAMES[one.id as keyof typeof STUDIO_STANDARD_NAMES]), checked: one.enabled, attrs: { "data-standard": one.id } })).join("")}</section>`).join("")
      + `<section><h2>${esc(t("plugin-builder.settings.own"))}</h2><p class="as-note">${esc(t("plugin-builder.settings.own-note"))}</p>${renderTextarea({ value: (settings.custom_instructions ?? []).join("\n"), rows: 4, attrs: { "data-own-rules": true, "aria-label": t("plugin-builder.settings.own") } })}</section>`
      + `<div class="as-foot">${press("settings-reset", t("plugin-builder.settings.reset"))}</div></div>`;
  };
  // settings.save replaces the entire record. Compose edits on the newest draft and send one snapshot at a time.
  const write = async () => {
    status(t.text("plugin-builder.settings.saving"));
    try {
      while (pending && !signal.aborted) {
        const sent = pending;
        try {
          view = await call<StudioSettingsView>("settings.save", { settings: sent });
          if (pending === sent) pending = undefined;
        } catch (error) {
          if (signal.aborted) return;
          if (pending !== sent) continue;
          leaving = false;
          status(t.text("plugin-builder.settings.unsaved"), true);
          failed(error, t("plugin-builder.page.failed.act"));
          return;
        }
      }
      if (signal.aborted) return;
      status(editing ? t.text("plugin-builder.settings.unsaved") : t.text("plugin-builder.settings.saved"));
      if (leaving) done();
    } finally { saving = undefined; }
  };
  const reset = async () => {
    if (!await confirm({ title: t.text("plugin-builder.settings.reset.title"), body: t.text("plugin-builder.settings.reset.note"),
      confirmLabel: t.text("plugin-builder.settings.reset"), tone: "danger" }) || signal.aborted) return;
    root.inert = true;
    try {
      await saving;
      if (signal.aborted) return;
      status(t.text("plugin-builder.settings.saving"));
      view = await call<StudioSettingsView>("settings.reset", {});
      if (signal.aborted) return;
      pending = undefined;
      draw();
      status(t.text("plugin-builder.settings.saved"));
    } catch (error) {
      status(pending ? t.text("plugin-builder.settings.unsaved") : "", !!pending);
      throw error;
    } finally { root.inert = false; }
  };
  const back = async () => {
    if (saving) { leaving = true; return; }
    if (pending) {
      if (!await confirm({ title: t.text("plugin-builder.settings.discard.title"), body: t.text("plugin-builder.settings.discard.note"),
        confirmLabel: t.text("plugin-builder.settings.discard"), tone: "danger" }) || signal.aborted) return;
      pending = undefined;
    }
    done();
  };
  root.addEventListener("input", event => {
    if (!(event.target as Element).matches("[data-own-rules]")) return;
    editing = true;
    leaving = false;
    status(t.text("plugin-builder.settings.unsaved"));
  }, { signal });
  root.addEventListener("change", event => {
    const field = event.target as HTMLElement, { standard } = field.dataset;
    if (!view || root.inert) return;
    const current = pending ?? view.settings;
    if (standard) {
      const enabled = (field as HTMLInputElement).checked;
      pending = { ...current, standards: { ...current.standards, [standard]: { ...current.standards?.[standard], enabled } } };
    } else if ("ownRules" in field.dataset) {
      editing = false;
      pending = { ...current, custom_instructions: (field as HTMLTextAreaElement).value.split("\n").filter(line => line.trim()) };
    } else return;
    leaving = false;
    saving ??= write();
  }, { signal });
  root.addEventListener("click", event => {
    const act = (event.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (root.inert) return;
    if (act === "settings-retry" && pending) saving ??= write();
    if (act === "settings-reset" || act === "settings-done") {
      leaving = false;
      void (act === "settings-reset" ? reset() : back()).catch(error => { failed(error, t.text("plugin-builder.page.failed.act")); });
    }
  }, { signal });
  return { async open() {
    editing = leaving = false;
    root.textContent = t.text("common.reading.working");
    try { view = await call<StudioSettingsView>("settings.get", {}); if (!signal.aborted) draw(); }
    catch (error) { failed(error, t("plugin-builder.page.failed.read")); done(); }
  } };
}
