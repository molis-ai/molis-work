import { NOTIFICATION_LEVELS, type NotificationLevel } from "@molis-ai/molis-work-contracts/platform/notifications";
import type { NotificationKindGroup, NotificationKindRef, NotificationQuietRule, NotificationSettings } from "@molis-ai/molis-work-contracts/services/notifications";
import { escapeHtml, format, listArg, renderAlert, renderButton, renderChoice, renderSettingRow, renderSettingsSection, renderSwitch, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { LEVEL_WORD } from "./notification-parts.js";
import { NOTIFICATION_SETTINGS_STYLES } from "./styles/notifications.js";

const LEVEL_ABOUT = {
  strong: "workbench.notification.level-strong-about", gentle: "workbench.notification.level-gentle-about",
  silent: "workbench.notification.level-silent-about", off: "workbench.notification.level-off-about",
} as const satisfies Record<NotificationLevel, string>;

type Kind = NotificationKindGroup["kinds"][number];
export const sameKind = (one: NotificationKindRef, other: NotificationKindRef): boolean => one.owner_id === other.owner_id && one.channel_id === other.channel_id;
export const levelOf = ({ choices }: Pick<NotificationSettings, "choices">, owner_id: string, kind: Kind): NotificationLevel =>
  choices.find(one => sameKind(one, { owner_id, channel_id: kind.channel_id }))?.level ?? kind.recommended;
export const kindName = (group: NotificationKindGroup, kind: Kind): string => `${group.name} · ${kind.name}`;

/** The kinds, group by group: one line each, with the four levels as one choice. The person's level is filled in, the recommended one has a ring. */
export function renderNotificationKinds(settings: Pick<NotificationSettings, "groups" | "choices">): string {
  const row = (group: NotificationKindGroup, kind: Kind) => {
    const now = levelOf(settings, group.owner_id, kind), off = group.plugin === "off", of = `data-owner="${escapeHtml(group.owner_id)}" data-channel="${escapeHtml(kind.channel_id)}"`;
    const dot = (level: NotificationLevel) => { const word = t.text(LEVEL_WORD[level]);
      return `<button type="button" class="notice-dot" role="radio" data-level="${level}" aria-checked="${level === now}" tabindex="${level === now && !off ? 0 : -1}"${level === kind.recommended ? " data-recommended" : ""}${off ? " disabled" : ""} title="${escapeHtml(word)}" aria-label="${
        level === kind.recommended ? t("workbench.notification.level-recommended", { level: word }) : escapeHtml(word)}"><span class="mw-sr-only" aria-hidden="true">${escapeHtml(word)}</span></button>`; };
    return `<div class="notice-kind" data-kind ${of}${off ? " data-off" : ""}><div class="notice-kind__words"><div><strong>${escapeHtml(kind.name)}</strong>${
      off ? "" : `<button type="button" class="notice-try" data-notice-try aria-label="${t("workbench.notification.try-named", { kind: kind.name })}">${t("workbench.notification.try")}</button>`}</div><p>${escapeHtml(kind.description)}</p></div>
      <div class="notice-kind__levels" role="radiogroup" aria-label="${escapeHtml(kindName(group, kind))}">${NOTIFICATION_LEVELS.map(dot).join("")}</div></div>`;
  };
  return `<div class="notice-kinds__head" aria-hidden="true">${NOTIFICATION_LEVELS.map(level => `<span>${t(LEVEL_WORD[level])}</span>`).join("")}</div>${settings.groups.map(group => {
    const changed = group.plugin !== "off" && group.kinds.some(kind => levelOf(settings, group.owner_id, kind) !== kind.recommended);
    return `<div class="notice-kinds__group" data-kind-group="${escapeHtml(group.owner_id)}"><div><h3>${escapeHtml(group.name)}</h3>${group.added ? `<small>${t("workbench.notification.added")}</small>` : ""}${
      group.plugin === "off" ? `<small>${t("workbench.notification.plugin-off")}</small>` : ""}${changed ? renderButton({ variant: "ghost", size: "sm", label: t.text("workbench.notification.use-recommended"), attrs: { "data-notice-recommended": true } }) : ""}</div></div>${
      group.kinds.map(kind => row(group, kind)).join("")}`;
  }).join("")}`;
}

/** What a quiet time does, in words; the person's own wording, when they gave one, is its name. */
export function quietWords(rule: NotificationQuietRule, { groups, pages }: Pick<NotificationSettings, "groups" | "pages">): { name: string; about: string } {
  const page = (id: string) => pages.find(one => one.page_id === id)?.label ?? t.text("workbench.immersive-shell.plugin");
  const when = rule.kind === "hours" ? t.text(rule.from! < rule.to! ? "workbench.notification.quiet-daily" : "workbench.notification.quiet-overnight", { from: clock(rule.from!), to: clock(rule.to!) })
    : rule.kind === "pause" ? "" : rule.surfaces?.length ? t.text("workbench.notification.quiet-in", { pages: listArg(rule.surfaces.map(page)) }) : t.text("workbench.notification.quiet-everywhere");
  const until = rule.until ? t.text("workbench.notification.quiet-until", { until: format.date(rule.until, "month-day-time") }) : "";
  const except = rule.except.map(one => { const group = groups.find(each => each.owner_id === one.owner_id), kind = group?.kinds.find(each => each.channel_id === one.channel_id); return group && kind ? kindName(group, kind) : t.text("workbench.notification.kind-gone"); });
  const said = [when, until].filter(Boolean), still = except.length ? [t.text("workbench.notification.quiet-except", { kinds: listArg(except) })] : [];
  return rule.label ? { name: rule.label, about: [...said, ...still].join(" · ") } : { name: said[0]!, about: [...said.slice(1), ...still].join(" · ") };
}
/** `HH:MM` of the person's clock, as their language writes a time. */
const clock = (time: string) => format.date(`2026-01-01T${time}`, "time");

/** The quiet times that still mean something: one that ended says nothing any more. */
export const currentQuiet = (rules: readonly NotificationQuietRule[], now = Date.now()): NotificationQuietRule[] => rules.filter(rule => !rule.until || Date.parse(rule.until) > now);

export function renderQuietTimes(settings: Pick<NotificationSettings, "groups" | "pages" | "quiet">): string {
  const rules = currentQuiet(settings.quiet), pause = rules.find(rule => rule.kind === "pause" && rule.enabled && !rule.label);
  return rules.filter(rule => rule !== pause).map(rule => { const { name, about } = quietWords(rule, settings);
    return renderSettingRow({ name, ...(about ? { hint: about } : {}), attrs: { "data-quiet-rule": rule.rule_id },
      control: `${renderSwitch({ checked: rule.enabled, attrs: { "data-quiet-enabled": true, "aria-label": t.text("workbench.notification.quiet-on", { name }) } })}${
        renderButton({ variant: "ghost", size: "sm", icon: "trash", iconOnly: true, label: t.text("workbench.notification.quiet-remove", { name }), attrs: { "data-quiet-remove": true } })}` }); }).join("")
    + renderSettingRow({ name: t.text("workbench.notification.mute-hour"), hint: t.text("workbench.notification.mute-about"),
      control: renderButton({ variant: "secondary", size: "sm", label: pause ? t.text("workbench.notification.muted-end", { until: format.date(pause.until!, "time") }) : t.text("workbench.notification.mute-now"), attrs: { "data-quiet-mute": pause?.rule_id ?? "" } }) });
}

const chips = (attribute: string, items: readonly { readonly id: string; readonly label: string }[]) => items.map(({ id, label }) => renderChoice({ label, attrs: { [attribute]: id } })).join("");

/** The kinds a new quiet time may let through: only those that show a banner at all. */
export function renderQuietExceptions(settings: Pick<NotificationSettings, "groups" | "choices">): string {
  const strong = settings.groups.flatMap(group => group.plugin === "off" ? [] : group.kinds.filter(kind => levelOf(settings, group.owner_id, kind) === "strong")
    .map(kind => ({ id: JSON.stringify([group.owner_id, kind.channel_id]), label: kindName(group, kind) })));
  return strong.length ? `<p class="notice-quiet-kinds">${t("workbench.notification.quiet-still")}</p><div class="mw-choice-group" role="group" aria-label="${t("workbench.notification.quiet-still")}">${chips("data-quiet-except", strong)}</div>` : "";
}

function quietForms(settings: NotificationSettings): string {
  const add = `<div data-quiet-exceptions>${renderQuietExceptions(settings)}</div><div class="mw-setting-open__actions">${renderButton({ label: t.text("workbench.notification.quiet-add"), variant: "secondary", size: "sm", type: "submit" })}</div>`;
  const time = (name: "from" | "to", label: string, value: string) => `<label>${label}<input class="mw-input" type="time" name="${name}" value="${value}" required></label>`;
  return `<form data-quiet-form="places">${renderSettingRow({ name: t.text("workbench.notification.quiet-pages"), hint: t.text("workbench.notification.quiet-pages-about"),
    fold: { label: t.text("workbench.notification.quiet-choose-pages"), labelAttrs: { "data-quiet-pages-label": true }, body: `<div class="mw-choice-group" role="group" aria-label="${t("workbench.notification.quiet-pages")}">${chips("data-quiet-page", settings.pages.map(({ page_id, label }) => ({ id: page_id, label })))}</div>${add}` } })}</form>
    <form data-quiet-form="hours">${renderSettingRow({ name: t.text("workbench.notification.quiet-every-day"), hint: t.text("workbench.notification.quiet-every-day-about"),
      fold: { label: t.text("workbench.notification.quiet-choose-hours"), body: `<div class="notice-quiet-hours">${time("from", t("workbench.notification.quiet-from"), "22:00")}${time("to", t("workbench.notification.quiet-to"), "08:00")}</div>${add}` } })}</form>`;
}

/** Shown in the desktop app while the person has it turned off in System Settings: what is missing, and the way there. */
export const renderSystemNoticesOff = (): string => renderAlert({ title: t.text("workbench.notification.system-off"), body: t.text("workbench.notification.system-off-about"), actions: [
  { label: t.text("workbench.notification.system-settings"), variant: "secondary", size: "sm", attrs: { "data-system-settings": true } }, { label: t.text("workbench.notification.system-leave"), size: "sm", attrs: { "data-system-leave": true } }] });

/** The one quiet time that is not the person's to set here: the system's own, which holds back its banners. */
export const renderSystemQuiet = (): string => renderSettingRow({ name: t.text("workbench.notification.quiet-system"), hint: t.text("workbench.notification.quiet-system-about"), control: `<span class="notice-always">${t("workbench.notification.quiet-system-always")}</span>` });

/** Settings › Notifications (125-3a): how each kind reaches the person, and when nothing pops up. Each change is kept as it is made (`browser/settings/notifications/entry.ts`). */
export function renderNotificationSettings(settings: NotificationSettings): string {
  return `<section class="settings-document notice-settings" data-notification-settings aria-labelledby="settings-title"><style>${NOTIFICATION_SETTINGS_STYLES}</style>
    <script type="application/json" data-notification-data>${JSON.stringify(settings).replaceAll("<", "\\u003c")}</script>
    <header class="settings-heading"><h1 id="settings-title">${t("workbench.account-bar.notices")}</h1><p>${t("workbench.notification.settings-about")}</p></header>
    <div data-system-off hidden>${renderSystemNoticesOff()}</div>
    <dl class="notice-levels">${NOTIFICATION_LEVELS.map(level => `<div><dt>${t(LEVEL_WORD[level])}</dt><dd>${t(LEVEL_ABOUT[level])}</dd></div>`).join("")}</dl>
    <div class="notice-kinds" data-notice-kinds>${renderNotificationKinds(settings)}</div>
    <p class="notice-keys">${t("workbench.notification.settings-keys")}</p>
    ${renderSettingsSection({ title: t.text("workbench.notification.quiet"), id: "notice-quiet-title", lead: `<p class="mw-settings-section__note">${t("workbench.notification.quiet-about")}</p>`,
      body: `<div data-system-quiet hidden>${renderSystemQuiet()}</div><div data-quiet-rules>${renderQuietTimes(settings)}</div>${quietForms(settings)}<p class="settings-form-error" role="alert" data-quiet-error hidden></p>` })}
  </section>`;
}
