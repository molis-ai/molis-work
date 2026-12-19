import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ComposerControl } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { escapeHtml, icon, renderButton, type MwComposerAiLabels, type MwComposerLabels, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ComposerChoice } from "./composer-rules.js";
import { renderMenu, renderMenuGroup, renderMenuItem } from "./primitives/overlay.js";

/**
 * The parts the unified input's client puts in as it goes (specs/unified-input-voice/implementation-plan.md §3.6, K2), drawn with
 * the board's menu and upload rows; the board's specimens draw the same functions, so a specimen is what a page shows.
 */

/** 62-1A. The folder and the project's access for this turn, never an editable path. */
export function renderComposerFolderChip(name: string, scope: string, removeLabel: string): string {
  const remove = renderButton({ label: removeLabel, icon: "x", iconOnly: true, variant: "ghost", size: "icon", attrs: { title: removeLabel, "data-command-remove": "" } });
  return `<div class="mw-cmdchip mw-composer__folder" data-composer-chip><span class="mw-cmdchip__name" title="${escapeHtml(name)}">${icon("folder")}<span>${escapeHtml(name)}</span></span><span class="mw-cmdchip__source">${escapeHtml(scope)}</span>${remove}</div>`;
}

const MODES: readonly [AgentSteerMode, Parameters<typeof icon>[0]][] = [["next-boundary", "message"], ["interrupt", "zap"], ["after-run", "clock"]];

/** The keys written beside a delivery: 补充 is the plain Enter that sends (user 2026-12-03), 下一轮再做 ⌘⇧↵ on a Mac and Ctrl+Shift+↵
 * elsewhere; interrupting has none (§1 item 2). */
export function composerShortcuts(mac: boolean): Readonly<Partial<Record<AgentSteerMode, string>>> {
  return mac ? { "next-boundary": "↵", "after-run": "⌘⇧↵" } : { "next-boundary": "↵", "after-run": "Ctrl+Shift+↵" };
}

/**
 * The ▾ menu (GLOSSARY: 补充, 打断并改向, 下一轮再做): each mode with what choosing it does, or, when the target does not take it now,
 * the reason in its place and the item not choosable. Items are named `<id>-delivery-<mode>`, so two composers on one page never
 * share an id.
 */
export function renderComposerDeliveryMenu(id: string, labels: MwComposerAiLabels, choices: Readonly<Record<AgentSteerMode, ComposerChoice>>, mac: boolean): string {
  const keys = composerShortcuts(mac);
  return renderMenu({ items: renderMenuGroup({ label: labels.deliveryGroup, items: MODES.map(([mode, iconName]) => {
    const choice = choices[mode];
    return renderMenuItem({ id: `${id}-delivery-${mode}`, label: labels.modes[mode].name, iconName, description: choice.available ? labels.modes[mode].description : choice.reason,
      disabled: !choice.available, ...(keys[mode] ? { shortcut: keys[mode] } : {}), attrs: { "data-composer-delivery": mode } });
  }).join("") }) });
}

/** One group of the ＋ menu: a registered source (its plugin's name and its own), this page's commands, or the files. */
export interface ComposerMenuSource { readonly provider: string; readonly title: string }
/** A `/` command; `at` is its place in the page's own list when the menu shows only some of them. */
export interface ComposerMenuCommand { readonly slash: string; readonly label: string; readonly hint?: string; readonly keywords?: readonly string[]; readonly icon?: Parameters<typeof icon>[0]; readonly add?: false; readonly at?: number;
  /** The `/` menu group it is listed under; `warning` a short state beside it (「读不了」). */
  readonly group?: string; readonly warning?: string }
/** The `/` menu's groups in order, each with what it says while it has no command, and the menu's closing line (Coding A2). */
export interface ComposerMenuGroups { readonly groups?: readonly { readonly label: string; readonly empty?: string }[]; readonly note?: string }

/** One command as a menu row: its name first, what it does under it, a warning beside it, and the `/word` that finds it where a shortcut stands. */
function commandItem(command: ComposerMenuCommand, at: number): string {
  return renderMenuItem({ label: command.label, ...(command.icon ? { iconName: command.icon } : {}), ...(command.hint ? { description: command.hint, id: `mw-composer-command-${at}` } : {}),
    ...(command.warning ? { badge: { label: command.warning, tone: "warning" as const } } : {}), shortcut: `/${command.slash}`, attrs: { "data-composer-command": String(at) } });
}

/**
 * The ＋ menu: what goes with the next send — files (when the page takes them), the registered sources grouped by the plugin that
 * offers them, and this page's commands that add something (not those marked `add: false`). `sources` undefined: still being
 * read; a group then says so instead of the menu jumping later.
 */
/** A source by its plugin and its own name; one named as the plugin itself (待办 · 待办) is named once. */
const sourceName = (source: ComposerMenuSource) => source.provider === source.title ? source.title : `${source.provider} · ${source.title}`;

// Keep the host's actions together above sources, whose number can change while the menu is open.
function addControls(controls: readonly ComposerControl[]): string {
  const actions = controls.filter(one => one.kind !== "select").map(one => renderMenuItem({
    label: one.label, disabled: Boolean(one.disabled), attrs: { "data-composer-control": one.id, title: one.kind === "button" ? one.title : undefined },
    ...(one.kind === "toggle" ? { checked: one.on } : one.icon ? { iconName: one.icon } : {}),
  })).join("");
  const choices = controls.filter(one => one.kind === "select").map(one => renderMenuGroup({
    label: one.label, items: one.options.map(option => renderMenuItem({
      label: option.label, checked: one.value === option.value, disabled: Boolean(one.disabled || option.disabled),
      attrs: { "data-composer-control": one.id, "data-composer-option": option.value },
    })).join(""),
  })).join("");
  return (actions ? renderMenuGroup({ items: actions }) : "") + choices;
}

export function renderComposerAddMenu(labels: MwComposerLabels, parts: { files: boolean; sources?: readonly ComposerMenuSource[] | "unavailable" | "parent"; commands: readonly ComposerMenuCommand[]; controls?: readonly ComposerControl[] }): string {
  const files = parts.files ? renderMenuGroup({ items: renderMenuItem({ label: labels.files, iconName: "paperclip", description: labels.filesHint, attrs: { "data-composer-files": "" } }) }) : "";
  const sources = parts.sources === undefined ? line(labels.searching)
    : parts.sources === "parent" ? renderMenuGroup({ items: renderMenuItem({ label: labels.add, iconName: "package", attrs: { "data-composer-parent-sources": "" } }) })
    : parts.sources === "unavailable" || !parts.sources.length ? "" : renderMenuGroup({ items: parts.sources.map((source, index) =>
      renderMenuItem({ label: sourceName(source), iconName: "package", attrs: { "data-composer-source": String(index) } })).join("") });
  const adding = parts.commands.map((command, at) => ({ command, at: command.at ?? at })).filter(({ command }) => command.add !== false);
  const commands = adding.length ? renderMenuGroup({ label: labels.adding ?? labels.commands, items: adding.map(({ command, at }) => commandItem(command, at)).join("") }) : "";
  return renderMenu({ items: files + addControls(parts.controls ?? []) + sources + commands });
}

/**
 * The `/` menu: every command the typed `/words` name, in one scrolling list (none says so). With `menu`, the page's commands with no
 * group come first under its own heading, then each group in its order; a group with none says its `empty` line, only while nothing
 * is typed after `/` (`all`). The page's `note` closes the menu.
 */
export function renderComposerCommands(labels: MwComposerLabels, commands: readonly (ComposerMenuCommand & { at: number })[], menu: ComposerMenuGroups = {}, all = false): string {
  const rows = (list: readonly (ComposerMenuCommand & { at: number })[]) => list.map((command) => commandItem(command, command.at)).join("");
  const named = new Set((menu.groups ?? []).map((group) => group.label));
  const own = commands.filter((command) => !command.group || !named.has(command.group));
  const groups = (menu.groups ?? []).flatMap((group) => {
    const under = commands.filter((command) => command.group === group.label);
    return under.length ? [renderMenuGroup({ label: group.label, items: rows(under) })] : all && group.empty ? [renderMenuGroup({ label: group.label, items: line(group.empty, false) })] : [];
  });
  const items = (own.length ? renderMenuGroup({ label: labels.commands, items: rows(own) }) : "") + groups.join("");
  return renderMenu({ items: (items || line(labels.nothing)) + (menu.note ? `<p class="mw-composer__menu-note">${escapeHtml(menu.note)}</p>` : "") });
}

/** The commands a typed `/words` names: each whose name, words, hint or keywords hold them, in the page's order (an empty `/` lists all). */
export function narrowComposerCommands<Command extends ComposerMenuCommand>(commands: readonly Command[], typed: string): (Command & { at: number })[] {
  const words = typed.replace(/^[/、]/u, "").trim().toLocaleLowerCase();
  return commands.map((command, at) => ({ ...command, at }))
    .filter((command) => !words || [command.slash, command.label, command.hint ?? "", ...command.keywords ?? []].join(" ").toLocaleLowerCase().includes(words));
}

/** A source opened in the ＋ menu: its query field and what it found (`items` undefined while it looks, a string when it failed). */
export function renderComposerPick(labels: MwComposerLabels, source: ComposerMenuSource, query: string, items: readonly { title: string; hint?: string }[] | string | undefined): string {
  const name = sourceName(source);
  const found = items === undefined ? line(labels.searching) : typeof items === "string" ? line(items) : items.length === 0 ? line(labels.nothing)
    : items.map((item, index) => renderMenuItem({ label: item.title, ...(item.hint ? { description: item.hint, id: `mw-composer-pick-${index}` } : {}), attrs: { "data-composer-pick": String(index) } })).join("");
  return renderMenu({ items: `<div class="mw-composer__query"><input class="mw-input" type="search" data-composer-query aria-label="${escapeHtml(name)}" placeholder="${escapeHtml(name)}" value="${escapeHtml(query)}"></div>${renderMenuGroup({ label: name, items: found })}` });
}

/**
 * `@` in the text: what was found for the words after it — by the system search (§3.3), each with the plugin it is from, or by the
 * page's own `mentions` (Coding's files), each with where it is. `found` undefined while it looks, a string when it failed. The
 * words are typed in the text itself, so no query field.
 */
export function renderComposerMention(labels: MwComposerLabels, found: readonly { title: string; hint?: string; group?: string; icon?: PluginIconName; disabled?: boolean }[] | string | undefined, iconName: Parameters<typeof icon>[0] = "package"): string {
  if (!found || typeof found === "string" || !found.length)
    return renderMenu({ items: renderMenuGroup({ items: line(found === undefined ? labels.searching : typeof found === "string" ? found : labels.nothing) }) });
  const groups = new Map<string | undefined, string>();
  found.forEach((item, index) => {
    const row = renderMenuItem({ label: item.title, iconName: item.icon ?? iconName, disabled: item.disabled, description: item.hint,
      id: `mw-composer-mention-${index}`, attrs: { "data-composer-mention": String(index) } });
    groups.set(item.group, (groups.get(item.group) ?? "") + row);
  });
  return renderMenu({ items: Array.from(groups, ([label, items]) => renderMenuGroup({ label, items })).join("") });
}

const line = (text: string, live = true) => `<p class="mw-composer__line"${live ? ` role="status"` : ""}>${escapeHtml(text)}</p>`;

export { renderComposerStrip, type ComposerStripItem, type ComposerFill as Fill } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ComposerFill as Fill } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The restored-draft line: when it was written, and how to throw it away. */
export function renderComposerRestore(labels: MwComposerLabels, when: string, fill: Fill): string {
  return `<p class="mw-field__hint mw-composer__restore">${escapeHtml(fill(labels.restored, { time: when }))} · ${renderButton({ label: labels.clear, variant: "link", attrs: { "data-composer-clear": "" } })}</p>`;
}

/**
 * The line above the box (`notice`): a standing condition, not a message, so it is no live region; the text area points at it with
 * `aria-describedby` and it is read when the box has focus. `id` is the composer's own.
 */
export function renderComposerNotice(id: string, notice: { text: string; tone: "readonly" | "info"; icon?: string; action?: { label: string } | null; also?: { label: string } | null }): string {
  const mark = notice.icon ?? (notice.tone === "readonly" ? "lock" : "");
  return `<div class="mw-composer__notice" id="${escapeHtml(id)}" data-tone="${notice.tone}">${mark ? icon(mark as PluginIconName) : ""}<span class="mw-composer__notice-text">${escapeHtml(notice.text)}</span>`
    + `${notice.action ? renderButton({ label: notice.action.label, variant: "secondary", size: "sm", attrs: { "data-composer-notice": "" } }) : ""}`
    + `${notice.action && notice.also ? renderButton({ label: notice.also.label, variant: "ghost", size: "sm", attrs: { "data-composer-notice": "also" } }) : ""}</div>`;
}
