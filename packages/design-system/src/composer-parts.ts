import { COMPOSER_CHIP_STYLES, COMPOSER_PATTERN_STYLES } from "./styles/controls.js";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ComposerControl } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { escapeHtml, icon, renderButton, type MwComposerAiLabels, type MwComposerLabels, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ComposerChoice } from "./composer-rules.js";
import { renderMenu, renderMenuGroup, renderMenuItem } from "./primitives/index.js";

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

// The attachment strip's picture layout (Coding A3): one row of 40px previews that scrolls sideways rather than growing the box;
// each preview is the button that opens the picture (44px under a coarse pointer); a refusal wraps to a second line, never cut.
export const COMPOSER_PICTURES_STYLES = `
  .mw-composer__files.is-pictures { display: flex; gap: 8px; width: auto; overflow-x: auto; }
  .mw-composer__files.is-pictures > .mw-upload { flex: none; gap: 8px; max-width: 240px; min-height: 0; padding: 4px 0 4px 4px; background: var(--surface-soft); }
  .mw-composer__files.is-pictures .mw-mark { width: 40px; height: 40px; border-radius: calc(var(--r-row) - 2px); box-shadow: 0 0 0 1px var(--line); background: var(--wash); }
  .mw-composer__files.is-pictures .mw-upload > span:nth-child(2) { gap: 2px; font-size: 12px; }
  .mw-composer__files.is-pictures .mw-composer__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-soft); }
  .mw-composer__files.is-pictures small { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 11px; line-height: 1.35; overflow-wrap: anywhere; }
  .mw-composer__files.is-pictures .is-failed .mw-mark { box-shadow: 0 0 0 1.5px var(--red); }
  button.mw-composer__name { all: unset; cursor: pointer; min-width: 0; max-width: 100%; justify-self: start; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border-radius: var(--r-control); }
  button.mw-composer__name:is(:hover, [aria-expanded=true]) { color: var(--accent-strong); }
  button.mw-composer__name:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  .mw-composer__open { all: unset; place-self: stretch; border-radius: inherit; cursor: zoom-in; transition: box-shadow var(--dur-hover) var(--ease-quint); }
  .mw-composer__open:hover { box-shadow: 0 0 0 1px var(--line-strong), var(--lift-1); }
  .mw-composer__open:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  @media (max-width: 600px), (pointer: coarse) { button.mw-composer__name { min-height: 44px; min-width: min(44px, 100%); } }
  @media (pointer: coarse) { .mw-composer__files.is-pictures .mw-mark { width: 44px; height: 44px; } }
`;

/**
 * The unified input's shell (specs/unified-input-voice/implementation-plan.md §3.6, K1's specimen rules), served in the workbench
 * sheet from K2 on with the patterns it is built from. The home bar's one-line capsule grown to rows (`--r-composer`, `--lift-1`,
 * `--line-strong` on focus). States are one attribute on `.mw-composer`, `data-state`: `sending`, `running`, `failed`, `unknown`
 * or `disabled`; focus is `:focus-within`, never an attribute.
 *
 * Its menus (＋ and the delivery ▾) hang from the whole composer, not from their button, so they are as wide as it allows and,
 * on a phone, open above the receiver row instead of over it (D-track desk). Scene controls sit beside ＋ and fold behind 更多 in
 * a narrow composer, a panel that rises from the bar like the menus.
 *
 * At rest on a phone or in a short window (≤ 600px wide, ≤ 560px tall; user 2026-11-08) it is one row, `composerRestRules()`.
 */
export const COMPOSER_STYLES = `${COMPOSER_PATTERN_STYLES}${COMPOSER_PICTURES_STYLES}${COMPOSER_CHIP_STYLES}
  .mw-source-preview {
    position: fixed; z-index: 60; overflow: auto; overflow-wrap: anywhere; color: var(--ink);
    &:not([data-positioned]) { visibility: hidden; }
    > small { display: block; margin-block-start: 2px; color: var(--muted); font-size: 12px; }
    > p:not([data-problem]) { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; }
    &[role=dialog] > p[data-inline] { display: block; white-space: pre-wrap; }
    > p:empty { display: none; }
    > p[data-problem] { color: var(--tone-attention); }
    > button:first-child { float: inline-end; margin-block-start: -6px; }
    > button:last-child { margin-block-start: 10px; }
  }
  [data-mw-highlight] { background-color: var(--accent-soft); color: var(--ink); }
  /* The list at an answer's end (CUI-11): the sources it cites, then those only attached. */
  .mw-cite-sources {
    max-width: 100%; color: var(--muted); font-size: 12px;
    > summary { width: fit-content; padding-block: 3px; cursor: pointer; }
  }
  .mw-cite-sources__item {
    display: block; max-width: min(100%, 36ch); height: 24px; margin-block: 3px; padding: 0 8px; border: 0; border-radius: 7px;
    background: var(--wash); color: var(--ink-soft); font: inherit; font-size: 11px; text-align: start; cursor: pointer;
    overflow: hidden; white-space: nowrap; text-overflow: ellipsis; transition: background-color var(--dur-hover) var(--ease-quint);
    &:hover { background: var(--nav-active); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); }
  }
  .mw-cite-sources__attached { margin-block-start: 6px; }
  .mw-citation {
    display: inline-flex; justify-content: center; align-items: center; padding: 0 4px; min-width: 18px; min-height: 18px;
    margin-inline: 2px; background: var(--rail); color: var(--ink-soft); border: 0; border-radius: 6px; cursor: pointer;
    font-size: 11px; vertical-align: text-top; font-variant-numeric: tabular-nums;
    &:is(:hover, [aria-expanded=true]) { background-color: var(--control-fill-hover); color: var(--ink); }
    &:focus-visible { outline: var(--focus-stroke); }
  }
  /* Keep the inline number level with its claim. Only its hit area grows to 44px. */
  @media (pointer: coarse) {
    .mw-citation {
      min-width: 44px; min-height: 44px; vertical-align: middle;
      border: 12px solid transparent; background-clip: padding-box; border-radius: 18px;
    }
  }

  .mw-composer { position: relative; display: grid; gap: 6px; width: min(640px, 100%); min-width: 0; container: mw-composer / inline-size; }
  /* Who it goes to: a soft tag beside ＋ in the bottom bar (user 2026-11-10, one input), its glyph and name; "发给：" is spoken, not drawn. */
  .mw-composer__to { display: flex; align-items: center; flex: 0 1 auto; min-width: 0; }
  .mw-composer__to-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .mw-composer__to .mw-tag { gap: 6px; min-width: 0; max-width: min(100%, 220px); height: 30px; padding: 0 8px 0 7px; border-radius: 8px; background: var(--surface-soft, var(--wash)); box-shadow: none; font-size: 13px; }
  .mw-composer__to .mw-tag > svg { flex: none; width: 14px; height: 14px; color: var(--ink-soft); }
  .mw-composer__to [data-composer-receiver] { display: block; width: auto; height: auto; min-width: 28px; min-height: 28px; padding: 0; color: inherit; font: inherit; overflow: hidden; text-overflow: ellipsis; }
  .mw-composer__to .mw-tag > span { overflow: hidden; text-overflow: ellipsis; }
  /* The receiver's reset (start a new one instead) is a real target, 28px, in the tag's own place: the margins take back what the row would grow by. */
  .mw-composer__to [data-tag-remove] { width: 28px; height: 28px; margin: -2px -5px -2px -3px; }
  /* The scene controls (and 更多 in a narrow box) stand at the end of the bar, beside send; ＋ and who it goes to lead. */
  .mw-composer__start > :is(.mw-composer__more, .mw-composer__controls) { margin-inline-start: auto; }
  .mw-composer__box { display: grid; min-width: 0; border-radius: var(--r-composer, 15px); background: var(--paper); box-shadow: 0 0 0 1px var(--line), var(--lift-1); transition: box-shadow var(--dur-hover) var(--ease-quint), background-color var(--dur-hover) var(--ease-quint); }
  .mw-composer__box:focus-within { box-shadow: 0 0 0 1px var(--line-strong), var(--lift-1); }
  .mw-composer__box[data-dropping] { box-shadow: 0 0 0 2px var(--accent), var(--lift-1); }
  /* While it eases between one row and rows, what is already laid out for the end stays inside it (the menus hang from the composer). */
  .mw-composer__box[data-settling] { overflow: clip; }
  .mw-composer__files { width: auto; padding: 6px 6px 0; }
  /* A read picture shows itself in its row's mark; a row being read is quieter until it is. */
  .mw-composer__files .mw-mark { overflow: hidden; }
  .mw-composer__thumb { width: 100%; height: 100%; object-fit: cover; }
  .mw-upload.is-reading .mw-mark { color: var(--muted); }
  .mw-composer__restore { margin: 0; padding: 8px 12px 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mw-composer__restore .mw-btn--link { min-height: 0; padding: 0; vertical-align: baseline; }
  .mw-composer__text { display: flex; padding: 10px 12px 0; }
  /* The page sheets style every bare textarea (a border and a field's fill); the field here is the box itself, so one id-weight
     \`:not\` takes those off, as the button group's joined corners do. */
  .mw-composer__text > .mw-composer__input:not(#mw-composer) { flex: 1; min-width: 0; min-height: 2lh; padding: 0; border: 0; border-radius: 0; outline: 0; background: transparent; box-shadow: none; color: var(--ink); font: inherit; font-size: 13px; line-height: 20px; }
  .mw-composer__input::placeholder { color: var(--muted); }
  .mw-composer__status { display: flex; align-items: baseline; gap: 8px; min-width: 0; padding: 8px 12px 0; color: var(--ink-soft); font-size: 12px; line-height: 18px; text-wrap: pretty; }
  .mw-composer__status > .mw-status { flex: none; }
  .mw-composer__status > span:not(.mw-status) { flex: 1; min-width: 0; }
  .mw-composer__status .mw-btn--link { flex: none; min-height: 0; padding: 0; }
  .mw-composer__status:has(> .mw-btn--primary) { align-items: center; column-gap: 12px; }
  .mw-composer__status > .mw-btn--primary { flex: none; max-width: 100%; white-space: normal; }
  /* The foot is no wider than its box: what does not fit is shortened inside it (the longest setting first), never pushed out. */
  .mw-composer__foot { display: flex; align-items: center; gap: 6px; min-width: 0; min-height: 44px; padding: 6px 8px 8px; }
  .mw-composer__start, .mw-composer__end, .mw-composer__controls { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .mw-composer__start { flex: 1; }
  .mw-composer__choice { display: contents; }
  .mw-composer__choice > svg { display: none; }
  /* A scene control is as wide as its choice and gives way when the bar is crowded, the longest first; a short one stays whole. */
  .mw-composer__controls .mw-select-picker { flex: 0 1 auto; width: auto; min-width: 4.5rem; max-width: 15rem; }
  .mw-composer__controls .mw-select-picker__trigger { width: 100%; min-width: 0; }
  /* The bar is one size: its own touch rule (600px and below, or a finger) sizes all of it, so a page's wider narrow rule (760px) does not enlarge its settings alone beside a desktop ＋ and send. */
  @media (min-width: 601px) and (pointer: fine) { .mw-composer__controls .mw-select { min-height: var(--control-h, 32px); font-size: 13px; } }
  .mw-composer__end { flex: none; max-width: 100%; }
  .mw-composer__end [data-composer-mode] > svg { display: none; }
  /* Send and Add share a stable hit area, including the longer English label. */
  .mw-composer__end .mw-btn-group > [data-composer-send] { min-width: 4.5em; }
  @container mw-composer (max-width: 480px) {
    .mw-composer__foot { flex-wrap: wrap; }
    /* Add, receiver, reset and More need four touch targets plus two gaps.
       If they do not fit, actions remain at the bottom edge, on their own line. */
    .mw-composer__start { flex-basis: calc(4 * 44px + 8px); }
    .mw-composer__start .mw-tag > svg { display: none; }
    .mw-composer__end { margin-inline-start: auto; }
    .mw-composer__end .mw-btn-group { min-width: 0; }
    .mw-composer__end [data-composer-send] [data-slot=button-label] { white-space: normal; overflow-wrap: anywhere; }
  }
  .mw-composer__more { display: none; }
  .mw-composer .mw-compose__anchor { position: static; }
  .mw-composer .mw-compose__menu { top: auto; right: 0; bottom: calc(100% + 6px); left: auto; width: min(340px, 100%); }
  .mw-composer__start .mw-compose__menu { right: auto; left: 0; }
  .mw-composer .mw-compose__menu .mw-menu { width: 100%; min-width: 0; max-height: min(440px, 60vh, var(--mw-composer-menu-room, 60vh)); overflow-y: auto; animation-name: craft-rise-from-bar; }
  /* A refusal still explains itself: only the disabled name and icon are faint, never the reason beneath. */
  .mw-composer .mw-menu__item:disabled:has(.mw-menu__desc) { opacity: 1; }
  .mw-composer__query { padding: 4px 4px 6px; }
  .mw-composer__query > .mw-input { width: 100%; }
  .mw-composer__line { margin: 0; padding: 6px 10px; color: var(--muted); font-size: 12px; line-height: 18px; }
  /* A short state beside the name (「读不了」): before the shortcut, in its own column when the item has a description. */
  .mw-menu__item > .mw-badge { flex: none; margin-left: 8px; }
  .mw-menu__item--described:has(> .mw-badge) { grid-template-columns: auto minmax(0, 1fr) auto auto; }
  .mw-menu__item--described > .mw-badge { grid-area: 1 / 3; align-self: center; margin-left: 0; }
  .mw-menu__item--described:has(> .mw-badge) .mw-menu__shortcut { grid-area: 1 / 4; }
  /* The / menu's closing line (Coding A2): a plain note under the groups, kept apart by a hairline. */
  .mw-composer__menu-note { margin: 4px 0 0; padding: 8px 10px 4px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; line-height: 18px; text-wrap: pretty; }
  /* The board's command chip (CODING_BASICS_STYLES) above the words, as wide as it says; its prompt folded under them, both on the box's gutter. */
  /* Keep permission and duration legible as the folder name gives way in the narrow composer. */
  .mw-composer__folder .mw-cmdchip__name { font-family: inherit; color: var(--ink); }
  .mw-composer__folder .mw-cmdchip__name span { overflow: hidden; text-overflow: ellipsis; }
  .mw-composer__folder .mw-cmdchip__source { white-space: nowrap; }
  .mw-composer__folder .mw-btn { flex: none; }
  .mw-composer__box > .mw-cmdchip { justify-self: start; max-width: calc(100% - 24px); margin: 10px 12px 0; }
  .mw-composer__box > .mw-cmdprompt { margin: 0 12px; }
  /* The one action that can unblock a send sits above the whole input, outside its focus ring. */
  .mw-composer-requirement {
    box-sizing: border-box; display: flex; align-items: center; gap: 10px; min-width: 0; margin-bottom: 9px;
    padding: 6px 7px 6px 16px; border-radius: 25px; background: var(--paper); color: var(--ink);
    box-shadow: 0 0 0 1px var(--line), var(--lift-1); font-size: 13px; font-weight: 500; line-height: 1.45;
    pointer-events: auto; animation: craft-rise var(--dur-move) var(--ease-quint);
  }
  .mw-composer-requirement > svg { flex: none; width: 16px; height: 16px; color: var(--amber); }
  .mw-composer-requirement > span { min-width: 0; overflow-wrap: anywhere; }
  .mw-composer-requirement > .mw-btn {
    flex: none; flex-direction: row-reverse; gap: 6px; margin-inline-start: auto; max-width: 54%; min-height: 32px;
    padding: 4px 13px; border-radius: 22px; font-size: 12px; white-space: normal; overflow-wrap: anywhere;
  }
  @media (max-width: 760px), (pointer: coarse) {
    .mw-composer-requirement { padding: 5px 5px 5px 14px; border-radius: 28px; gap: 8px; }
    .mw-composer-requirement > .mw-btn { min-height: 44px; padding-inline: 12px; }
  }
  @container work-input (max-width: 340px) {
    .mw-composer-requirement { gap: 6px; font-size: 12px; }
    .mw-composer-requirement > .mw-btn > svg { display: none; }
  }
  @media (prefers-reduced-motion: reduce) { .mw-composer-requirement { animation: none; } }
  /* The page's line above the box (\`notice\`): what holds for the next send. Read-only takes the box's outline too, focused or not; a failure's outline comes first. */
  .mw-composer__notice { display: flex; align-items: center; gap: 8px; margin: 0 2px 6px; color: var(--muted); font-size: 12px; line-height: 18px; animation: craft-rise var(--dur-move, 250ms) var(--ease-quint); }
  .mw-composer__notice > svg { flex: none; width: 14px; height: 14px; }
  .mw-composer__notice-text { flex: 1; min-width: 0; }
  .mw-composer__notice > .mw-btn { flex: none; }
  .mw-composer[data-notice="readonly"]:not([data-state="failed"]) .mw-composer__box, .mw-composer[data-notice="readonly"]:not([data-state="failed"]) .mw-composer__box:focus-within { box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent) 22%, var(--line)), var(--lift-1); }
  .mw-composer[data-state="failed"] .mw-composer__box { box-shadow: 0 0 0 1px color-mix(in srgb, var(--red) 45%, transparent), var(--lift-1); }
  .mw-composer[data-state="disabled"] .mw-composer__box { background: var(--wash); box-shadow: 0 0 0 1px var(--line); }
  .mw-composer[data-state="disabled"] .mw-composer__input:not(#mw-composer) { color: var(--muted); cursor: not-allowed; }
  /* In a narrow box the explanation is the part that must be read: it flows as one paragraph that starts beside the mark and
     wraps under it, with the action following its last words, instead of a thin column squeezed between the two. */
  @container mw-composer (max-width: 480px) {
    .mw-composer__status { display: block; }
    .mw-composer__status > .mw-status { margin-right: 8px; vertical-align: 1px; }
    .mw-composer__status .mw-btn--link { margin-left: 8px; vertical-align: baseline; }
    .mw-composer__status > .mw-btn--primary { display: flex; width: fit-content; margin-block-start: 10px; }
${composerFoldRules("")}
    .mw-composer__notice { flex-wrap: wrap; }
    .mw-composer__notice-text { flex-basis: calc(100% - 22px); }
    .mw-composer__notice > .mw-btn { margin-inline-start: 22px; }
    .mw-composer__notice > .mw-btn + .mw-btn { margin-inline-start: 0; }
  }
  @media (prefers-reduced-motion: reduce) { .mw-composer__box { transition: none; } .mw-composer__controls, .mw-composer__notice { animation: none; } }
  @media (max-width: 600px), (pointer: coarse) {
    .mw-composer__text > .mw-composer__input:not(#mw-composer) { font-size: 16px; line-height: 22px; }
    .mw-composer__foot .mw-btn--sm, .mw-composer__foot .mw-btn--icon { min-height: 44px; }
    .mw-composer__foot .mw-btn--icon-only { width: 44px; min-width: 44px; }
    .mw-composer__status > .mw-btn, .mw-composer__restore .mw-btn--link, .mw-composer__notice > .mw-btn { min-height: 44px; min-width: 44px; }
    .mw-composer__to { gap: 12px; }
    .mw-composer__to .mw-tag:has([data-composer-receiver]) { height: 44px; padding: 0; gap: 0; }
    .mw-composer__to [data-composer-receiver] { min-height: 44px; min-width: 44px; padding-inline: 8px; }
    .mw-composer__to .mw-tag:has([data-composer-receiver]) [data-tag-remove] { flex: none; margin: 0; }
    .mw-composer__to [data-tag-remove] { width: 44px; height: 44px; margin: -10px -13px -10px -11px; }
  }
  @media (max-width: 600px), (max-height: 560px) {${composerRestRules(".mw-composer[data-rest]")}
  }
  @media (max-width: 600px), (max-height: 560px) and (pointer: coarse) {${composerRestTouch(".mw-composer[data-rest]")}
  }`;

/** The scene controls folded behind 更多, opened above the box (a narrow box). */
function composerFoldRules(scope: string): string {
  const at = scope ? scope + " " : "";
  return `
    ${at}.mw-composer__more { display: block; }
    ${at}.mw-composer__controls { position: absolute; bottom: calc(100% + 6px); left: 0; z-index: 5; display: none; flex-wrap: wrap; max-width: 100%; padding: 6px; border-radius: var(--r-card, 12px); background: var(--popover, var(--paper)); box-shadow: var(--lift-3); animation: craft-rise-from-bar var(--dur-move, 250ms) var(--ease-quint); }
    ${at}.mw-composer__more:has(> [aria-expanded="true"]) + .mw-composer__controls { display: flex; }`;
}

/**
 * The composer at rest where height is scarce (user 2026-11-08): no more than a line written, nothing attached or said
 * (`data-rest`, kept by the client) and it is one row inside the box (`--composer-row` says the sheet lays it so): ＋, who it goes to, the input, the scene controls (or 更多), then the end of the bar
 * (the microphone, send). The parts keep their elements and only change place (the foot lets its two groups into the box's columns),
 * so the first word past the line grows it into the rows above with the caret where it was (browser/composer-view.ts eases it).
 * `scope` is the composer at rest: the page sheet gives it under the media query, the board under its own mark.
 */
export function composerRestRules(scope: string): string {
  return `
    ${scope} { --composer-row: 1; }
    ${scope} > .mw-composer__box { grid-template-columns: auto auto minmax(0, 1fr) auto auto; align-items: center; padding: 2px; }
    ${scope} :is(.mw-composer__foot, .mw-composer__start) { display: contents; }
    ${scope} .mw-compose__anchor { grid-area: 1 / 1; }
    ${scope} .mw-composer__to { grid-area: 1 / 2; padding-inline-start: 2px; }
    ${scope} .mw-composer__to .mw-tag { max-width: 160px; }
    ${scope} .mw-composer__text { grid-area: 1 / 3; padding: 0 6px 0 8px; }
    ${scope} :is(.mw-composer__more, .mw-composer__controls) { grid-area: 1 / 4; margin: 0; }
    ${scope} .mw-composer__end { grid-area: 1 / 5; margin-inline-end: 4px; }
    ${scope} .mw-composer__text > .mw-composer__input:not(#mw-composer) { box-sizing: border-box; height: 32px; min-height: 32px; max-height: 32px; padding-block: 6px; overflow: hidden; resize: none; }
    ${scope} .mw-composer__input::placeholder { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }`;
}

/** At rest under a finger (or on a phone): the input is the same 44px target as the buttons beside it. */
export function composerRestTouch(scope: string): string {
  return `
    ${scope} .mw-composer__text > .mw-composer__input:not(#mw-composer) { height: 44px; min-height: 44px; max-height: 44px; padding-block: 11px; font-size: 16px; line-height: 22px; }`;
}
