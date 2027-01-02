import type { AssistantProactive, ProactivePlaceToday, ProactiveStatus } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { dateArg, escapeHtml, format, icon, renderAlert, renderButton, renderChoice, renderInput, renderSelect, renderSettingRow, renderSettingsSection, renderSwitch, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What the settings page offers without typing: decision 141 ② sets no limit unless the person does. */
const LIMITS = [100_000, 300_000, 1_000_000] as const, A_DAY = [1, 3, 5, 10] as const;
const tokens = (count: number): string => format.number(count, "compact");

/** Settings › Proactive help before it is read: the page itself fills it (`browser/settings/proactive/entry.ts`). */
export const renderProactiveSettings = (notificationsHref: string): string => `<section class="settings-document proactive-settings" data-proactive-settings data-notifications-href="${escapeHtml(notificationsHref)}" aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${t("workbench.proactive.title")}</h1><p>${t("workbench.proactive.about")}</p></header>
    <div data-proactive-body aria-live="polite"><p class="mw-settings-section__note">${t("workbench.proactive.reading")}</p></div>
  </section>`;

/** Before it is on, the whole of it on one screen: how it speaks, what it looks at and what it never does. */
function renderOff(): string {
  return `<figure class="proactive-example" aria-label="${t("workbench.proactive.example-label")}"><figcaption>${t("workbench.suggestions.title")}</figcaption><p>${icon("sparkles")}<strong>${t("workbench.proactive.example")}</strong><small>${t("workbench.proactive.example-kind")}</small></p></figure>
    <ul class="proactive-promises"><li>${t("workbench.proactive.promise-reads")}</li><li>${t("workbench.proactive.promise-only-reads")}</li><li>${t("workbench.proactive.promise-model")}</li><li>${t("workbench.proactive.promise-quiet")}</li></ul>
    ${renderButton({ variant: "primary", label: t.text("workbench.proactive.turn-on"), attrs: { "data-proactive": "on" } })}`;
}

/** Why it is not looking now, with the way on. */
function renderStopped({ paused_until, stopped, model }: ProactiveStatus, { daily_tokens }: AssistantProactive): string {
  const act = (label: string, what: string, variant: "primary" | "secondary" = "secondary") => ({ label, variant, size: "sm" as const, attrs: { "data-proactive": what } });
  if (!model) return renderAlert({ title: t.text("workbench.proactive.no-model"), body: t.text("workbench.proactive.no-model-about"), actions: [act(t.text("workbench.proactive.choose-model"), "models", "primary")] });
  if (paused_until) return renderAlert({ title: t.text("workbench.proactive.paused"), body: t.text("workbench.proactive.paused-about"), actions: [act(t.text("workbench.proactive.resume-now"), "resume")] });
  if (stopped === "used_enough") return renderAlert({ title: t.text("workbench.proactive.used-enough", { limit: tokens(daily_tokens!) }), body: t.text("workbench.proactive.used-enough-about"), actions: [act(t.text("workbench.proactive.change-limit"), "limit")] });
  if (stopped === "use_unknown") return renderAlert({ title: t.text("workbench.proactive.use-unknown"), body: t.text("workbench.proactive.use-unknown-about"), actions: [act(t.text("workbench.proactive.remove-limit"), "limit:none"), act(t.text("workbench.proactive.change-model"), "models")] });
  return "";
}

function renderLimit({ daily_tokens }: AssistantProactive, { today, per_look }: ProactiveStatus, open: boolean): string {
  const chosen = daily_tokens === null ? t.text("workbench.proactive.no-limit") : t.text("workbench.proactive.tokens", { tokens: tokens(daily_tokens) });
  const used = today.tokens === null ? t.text("workbench.proactive.used-untold") : t.text("workbench.proactive.used-today", { tokens: tokens(today.tokens) });
  const own = daily_tokens !== null && !(LIMITS as readonly number[]).includes(daily_tokens);
  return renderSettingRow({ name: t.text("workbench.proactive.limit"), hint: per_look === null ? used : [used, t.text("workbench.proactive.per-look", { tokens: tokens(per_look) })].join(" · "), attrs: { "data-proactive-limit": true },
    fold: { label: chosen, open, body: `<div class="proactive-limit"><div class="mw-choice-group" role="radiogroup" aria-label="${t("workbench.proactive.limit")}">${
      renderChoice({ role: "radio", label: t.text("workbench.proactive.no-limit"), selected: daily_tokens === null, attrs: { "data-proactive": "limit:none" } })}${
      LIMITS.map(limit => renderChoice({ role: "radio", label: tokens(limit), selected: daily_tokens === limit, attrs: { "data-proactive": `limit:${limit}` } })).join("")}</div>
      <form data-proactive-own><label>${t("workbench.proactive.own-limit")}${renderInput({ name: "tokens", type: "number", size: "sm", ...(own ? { value: String(daily_tokens) } : {}), attrs: { min: 1, step: 1, inputmode: "numeric" } })}</label>${
        renderButton({ variant: "secondary", size: "sm", type: "submit", label: t.text("workbench.proactive.keep-limit") })}</form></div>` } });
}

/** What came of the last time it looked at one project today, or why it said nothing there (decision 159). */
function placeWords({ at, said, quiet, outcome }: ProactivePlaceToday): string {
  const time = dateArg(at, "time");
  if (outcome === "running") return t.text("workbench.proactive.place-running");
  if (outcome !== "done") return t.text("workbench.proactive.place-unfinished", { time });
  if (said) return t.text("workbench.proactive.place-said", { time, said });
  return quiet === "in_hand" ? t.text("workbench.proactive.place-in-hand", { time }) : quiet === "too_little" ? t.text("workbench.proactive.place-too-little", { time }) : t.text("workbench.proactive.place-nothing", { time });
}
const renderPlacesToday = (places: readonly ProactivePlaceToday[]): string => places.length ? `<span class="proactive-places">${places.map(place => `<span><b>${escapeHtml(place.title)}</b>${escapeHtml(placeWords(place))}</span>`).join("")}</span>` : "";

/** The page once read. `limitOpen`: the limit stays open while the person chooses one. */
export function renderProactiveBody(preference: AssistantProactive, status: ProactiveStatus, notificationsHref: string, limitOpen = false): string {
  if (!preference.enabled) return renderOff();
  const { today, kinds, places } = status, out = places.filter(place => place.out), rest = places.filter(place => !place.out);
  // Held back, opening a project begins nothing: only that it has not looked is said then.
  const waits = !status.model || status.paused_until || status.stopped || !kinds.some(({ on }) => on);
  const progress = today.progress === "running" ? t.text("workbench.proactive.today-running")
    : today.progress === "failed" ? t.text("workbench.proactive.today-failed")
    : today.progress === "stopped" ? t.text("workbench.proactive.today-stopped")
    : today.progress === "unknown" ? t.text("workbench.proactive.today-unknown") : "";
  const looked = !today.projects ? waits ? t.text("workbench.proactive.not-yet-today") : t.text("workbench.proactive.not-yet")
    : today.said ? t.text("workbench.proactive.today-said", { projects: today.projects, said: today.said })
    : progress || t.text("workbench.proactive.today-nothing", { projects: today.projects });
  const switchOf = (what: string, name: string, checked: boolean) => renderSwitch({ checked, attrs: { "data-proactive": what, "aria-label": name } });
  const days = [...new Set([...A_DAY, preference.daily_suggestions])].sort((a, b) => a - b);
  return `${renderStopped(status, preference)}
    ${renderSettingsSection({ body: renderSettingRow({ name: looked, ...(today.said && progress ? { hint: progress } : {}), detail: renderPlacesToday(today.places), control: switchOf("off", t.text("workbench.proactive.title"), true) }) })}
    ${renderSettingsSection({ title: t.text("workbench.proactive.kinds"), id: "proactive-kinds-title", lead: `<p class="mw-settings-section__note">${t("workbench.proactive.kinds-about")}</p>`,
      body: kinds.map(({ name, description, on }, at) => renderSettingRow({ name, hint: description, control: switchOf(`kind:${at}`, name, on) })).join("") || `<p class="mw-settings-section__note">${t("workbench.proactive.no-kinds")}</p>` })}
    ${renderSettingsSection({ title: t.text("workbench.proactive.how-much"), id: "proactive-much-title", body:
      renderSettingRow({ name: t.text("workbench.proactive.a-day"), control: renderSelect({ size: "sm", attrs: { "data-proactive": "a-day", "aria-label": t.text("workbench.proactive.a-day") },
        optionsHtml: days.map(n => `<option value="${n}"${n === preference.daily_suggestions ? " selected" : ""}>${t("workbench.proactive.n-a-day", { n })}</option>`).join("") }) })
      + renderSettingRow({ name: t.text("workbench.proactive.speak-up"), hint: t.text("workbench.proactive.speak-up-about"), control: switchOf("speak-up", t.text("workbench.proactive.speak-up"), preference.speak_up) })
      + renderSettingRow({ name: t.text("workbench.proactive.quiet"), hint: t.text("workbench.proactive.quiet-about"), control: `<a class="mw-btn mw-btn--secondary mw-btn--sm" href="${escapeHtml(notificationsHref)}">${t("workbench.proactive.quiet-open")}${icon("chevron-right")}</a>` })
      + renderLimit(preference, status, limitOpen) })}
    ${renderSettingsSection({ title: t.text("workbench.proactive.when-not"), id: "proactive-not-title", body:
      (status.paused_until ? "" : renderSettingRow({ name: t.text("workbench.proactive.not-today"), control: renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.proactive.pause"), attrs: { "data-proactive": "pause" } }) }))
      + out.map(({ project_id, title }) => renderSettingRow({ name: title, hint: t.text("workbench.proactive.left-out"), control: renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.proactive.take-in"), attrs: { "data-proactive": `take-in:${project_id}` } }) })).join("")
      + (rest.length ? renderSettingRow({ name: t.text("workbench.proactive.leave-out"), hint: t.text("workbench.proactive.leave-out-about"), control: renderSelect({ size: "sm", attrs: { "data-proactive": "leave-out", "aria-label": t.text("workbench.proactive.leave-out") },
        optionsHtml: `<option value="">${t("workbench.proactive.choose-project")}</option>${rest.map(({ project_id, title }) => `<option value="${escapeHtml(project_id)}">${escapeHtml(title)}</option>`).join("")}` }) }) : "") })}`;
}
