import { icon, type PluginIconName, type MwButtonOptions, renderButton, renderStateRing, type StateRingState } from "./state-ring.js";
import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";
import { trySharedUiText } from "./text.js";

export type MwTone = "neutral" | "info" | "success" | "warning" | "danger";

export type MwStatusTone = "idle" | "progress" | "attention" | "hold" | "blocked" | "done" | "quiet";

export function renderStatusMark(options: {
  label: string;
  state?: StateRingState;
  tone?: MwStatusTone;
  icon?: PluginIconName;
  plain?: boolean;
  className?: string;
  labelAttrs?: Record<string, AttrValue>;
}): string {
  return `<span class="${cx(
    "mw-status",
    options.tone && `mw-status--${options.tone}`,
    options.plain && "mw-status--plain",
    options.className,
  )}" data-slot="status">${options.state ? renderStateRing({ state: options.state }) : options.icon ? icon(options.icon) : ""}<span${renderAttrs(options.labelAttrs)}>${escapeHtml(options.label)}</span></span>`;
}

export function renderBadge(options: { label: string; tone?: MwTone; className?: string }): string {
  return `<span class="${cx("mw-badge", `mw-badge--${options.tone ?? "neutral"}`, options.className)}" data-slot="badge">${escapeHtml(options.label)}</span>`;
}

/**
 * A quiet note under a control: one line of small muted text with a mark, for what a choice means or does not do ("choosing a role
 * never grants anything"). Not an alert: it asks nothing of the person. `tone: "warning"` is only for something worth checking before
 * going on, and shows it in shape (an alert mark) as well as colour; anything the person must act on is `renderAlert({ tone: "warning" })`.
 */
export function renderNote(options: { text: string; icon?: PluginIconName; tone?: Extract<MwTone, "neutral" | "warning">; className?: string; attrs?: Record<string, AttrValue> }): string {
  const warning = options.tone === "warning";
  return `<p class="${cx("mw-note", warning && "is-warning", options.className)}" data-slot="note"${renderAttrs(options.attrs)}>${icon(options.icon ?? (warning ? "circle-alert" : "info"))}<span>${escapeHtml(options.text)}</span></p>`;
}

/**
 * A notice. With `actions` it carries the buttons that answer it, in a row under its words (`mw-alert__actions`); they default to
 * ghost, so the caller names the one primary. `state` puts a state mark before the title. `rise` is for the moment it first
 * appears: it rises in and its mark settles; a repaint of the same notice leaves it off so nothing moves again. To send someone
 * back to it, the page adds `is-nudged` (one small hop).
 */
export function renderAlert(options: {
  title: string;
  body?: string;
  tone?: MwTone;
  className?: string;
  state?: StateRingState;
  actions?: readonly MwButtonOptions[];
  rise?: boolean;
  /** Defaults to "status"; null when an enclosing live region already speaks for it. */
  role?: "status" | "alert" | null;
  attrs?: Record<string, AttrValue>;
}): string {
  const role = options.role === undefined ? "status" : options.role;
  const title = options.state
    ? `<strong class="mw-alert__title"><span class="mw-alert__mark" aria-hidden="true">${renderStateRing({ state: options.state })}</span><span>${escapeHtml(options.title)}</span></strong>`
    : `<strong>${escapeHtml(options.title)}</strong>`;
  const actions = options.actions?.length
    ? `<div class="mw-alert__actions">${options.actions.map((action) => renderButton({ ...action, variant: action.variant ?? "ghost" })).join("")}</div>`
    : "";
  return `<div class="${cx("mw-alert", `mw-alert--${options.tone ?? "info"}`, options.rise && "mw-alert--rise", options.className)}" data-slot="alert"${role ? ` role="${role}"` : ""}${renderAttrs(options.attrs)}>${title}${
    options.body ? `<p>${escapeHtml(options.body)}</p>` : ""
  }${actions}</div>`;
}

/**
 * What someone wrote, kept right under the field it came from when the field took another version (`mw-kept`): `who` says whose
 * words these are, `action` puts them back. Once put back the same slot holds the other version, `swapped`, with the way back as
 * its `action`. A long text shows three lines; `more` is the way to the rest, shown only when the text is really cut (the page
 * measures, because how much fits depends on the width). `rise` is for its first appearance, and `index` staggers a group.
 */
export function renderKept(options: {
  who: string;
  text: string;
  /** Said instead of the text when it is empty ("you cleared this field"). */
  blankText?: string;
  action: MwButtonOptions;
  swapped?: boolean;
  more?: { label: string; open?: boolean; attrs?: Record<string, AttrValue> };
  rise?: boolean;
  index?: number;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  const more = options.more
    ? renderButton({ variant: "link", className: "mw-kept__more", label: options.more.label, attrs: { "aria-expanded": options.more.open ? "true" : "false", ...options.more.attrs } })
    : "";
  return `<div class="${cx("mw-kept", options.swapped && "is-swapped", options.rise && "mw-kept--rise", options.className)}" data-slot="kept"${
    options.index ? ` style="--i:${Math.max(0, Math.trunc(options.index))}"` : ""
  }${renderAttrs(options.attrs)}><div class="mw-kept__head"><span class="mw-kept__who">${escapeHtml(options.who)}</span>${renderButton({ ...options.action, variant: options.action.variant ?? "ghost" })}</div><p class="${cx(
    "mw-kept__text",
    !options.text && "is-blank",
    options.more?.open && "is-open",
  )}">${escapeHtml(options.text || options.blankText || "")}</p>${more}</div>`;
}

/**
 * The dot on a step that holds something to look at (`mw-step-dot`), so a change on another step can be found: it goes inside
 * the step's number, and its name joins the step button's. It is not shown on the current step, where the thing is in view.
 */
export function renderStepDot(options: { label: string; className?: string }): string {
  const label = escapeHtml(options.label);
  return `<i class="${cx("mw-step-dot", options.className)}" data-slot="step-dot" role="img" aria-label="${label}" title="${label}"></i>`;
}

export function renderEmpty(options: {
  icon?: PluginIconName;
  title: string;
  body: string;
  action?: string;
  className?: string;
}): string {
  return `<div class="${cx("mw-empty", options.className)}" data-slot="empty">${
    options.icon ? `<span class="mw-empty__mark">${icon(options.icon)}</span>` : ""
  }<h2>${escapeHtml(options.title)}</h2><p>${escapeHtml(options.body)}</p>${options.action ?? ""}</div>`;
}

/** The one toast's markup (styles: `.mw-toast`). A success or a failure carries its state mark; a failure also nudges once. */
export function renderToast(options: { message: string; tone?: MwTone; action?: { label: string; attrs?: Record<string, AttrValue> }; className?: string; attrs?: Record<string, AttrValue> }): string {
  const state = options.tone === "success" ? "done" : options.tone === "danger" ? "failed" : "";
  const action = options.action ? `<button type="button" class="mw-toast__action"${renderAttrs(options.action.attrs)}>${escapeHtml(options.action.label)}</button>` : "";
  return `<div class="${cx("mw-toast", options.tone === "danger" && "is-error", options.className)}" data-slot="toast" role="status"${state ? ` data-mw-state="${state}"` : ""}${renderAttrs(options.attrs)}><span>${escapeHtml(options.message)}</span>${action}</div>`;
}

export function renderSpinner(options: { label?: string; className?: string } = {}): string {
  return `<span class="${cx("mw-spinner", options.className)}" data-slot="spinner" data-ring-mounted aria-hidden="${options.label ? "false" : "true"}"${
    options.label ? ` role="status" aria-label="${escapeHtml(options.label)}"` : ""
  }>${renderStateRing({ state: "running" })}</span>`;
}

export function renderSkeleton(options: { className?: string } = {}): string {
  return `<span class="${cx("mw-skeleton", options.className)}" data-slot="skeleton" aria-hidden="true"></span>`;
}

export function renderProgress(options: { value: number; max?: number; label?: string; className?: string }): string {
  const max = options.max ?? 100;
  const value = Math.max(0, Math.min(options.value, max));
  return `<div class="${cx("mw-progress", options.className)}" data-slot="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${value}"${
    options.label ? ` aria-label="${escapeHtml(options.label)}"` : ""
  }><span style="width:${(value / max) * 100}%"></span></div>`;
}

export function renderKbd(keys: string): string {
  return `<kbd class="mw-kbd" data-slot="kbd">${escapeHtml(keys)}</kbd>`;
}

export function renderSeparator(options: { className?: string } = {}): string {
  return `<hr class="${cx("mw-separator", options.className)}" data-slot="separator">`;
}

export function renderAvatar(options: { label: string; className?: string }): string {
  const initial = Array.from(options.label.trim())[0] || "?";
  return `<span class="${cx("mw-avatar", options.className)}" data-slot="avatar" aria-label="${escapeHtml(options.label)}">${escapeHtml(initial)}</span>`;
}

/**
 * A 3 × 3 position mark: `row` counts up from the bottom row, `column` from the left (1 to 3 each; anything else is pulled into
 * range). The one lit cell is filled in `tone` and the others are hollow outlines, so the place reads without colour. The words
 * are the caller's: `label` is what a screen reader hears, `rowLabel`/`columnLabel` title the axes beside the large size. The SDK
 * does not know what the axes mean (the Risk plugin uses impact × likelihood).
 */
export function renderSeverityGrid(options: {
  row: number;
  column: number;
  tone?: Extract<MwTone, "neutral" | "warning" | "danger">;
  size?: "small" | "large";
  label: string;
  rowLabel?: string;
  columnLabel?: string;
  className?: string;
}): string {
  const place = (value: number) => Math.min(3, Math.max(1, Math.round(Number.isFinite(value) ? value : 1)));
  const row = place(options.row), column = place(options.column), size = options.size ?? "small";
  let cells = "";
  for (let r = 3; r >= 1; r -= 1) for (let c = 1; c <= 3; c += 1) cells += r === row && c === column ? '<i class="is-lit"></i>' : "<i></i>";
  const grid = `<span class="mw-severity-grid__cells" aria-hidden="true">${cells}</span>`;
  const axes = size === "large" && (options.rowLabel || options.columnLabel)
    ? `<span class="mw-severity-grid__axes" aria-hidden="true">${options.rowLabel ? `<span class="mw-severity-grid__row-label">${escapeHtml(options.rowLabel)}</span>` : ""}${
      options.columnLabel ? `<span class="mw-severity-grid__column-label">${escapeHtml(options.columnLabel)}</span>` : ""}</span>`
    : "";
  return `<span class="${cx("mw-severity-grid", `mw-severity-grid--${size}`, `mw-severity-grid--${options.tone ?? "neutral"}`, options.className)}" data-slot="severity-grid" role="img" aria-label="${
    escapeHtml(options.label)}">${grid}${axes}</span>`;
}

/** How loudly something asks for attention: `strong` is counted, `gentle` is a dot, and anything quieter shows nothing. */
export type NoticeLevel = "strong" | "gentle";

/**
 * The bell that opens the list of notices. `label` is the whole accessible sentence (“通知，3 条未读”); `count` is what the
 * corner shows for strong notices (99 at most, then “99+”), and a gentle one shows a dot.
 * A plugin that draws notices declares `ui.style_features: ["notices"]`. The base stylesheet handles `dimmed` automatically.
 */
export function renderNoticeBell(options: { label: string; count?: number; level?: NoticeLevel; attrs?: Record<string, AttrValue> }): string {
  const count = options.count ?? 0;
  const corner = !count ? "" : options.level === "gentle"
    ? '<span class="mw-notice-bell__dot" aria-hidden="true"></span>'
    : `<span class="mw-notice-bell__count" aria-hidden="true">${count > 99 ? "99+" : count}</span>`;
  return `<span class="mw-notice-bell">${renderButton({ label: options.label, icon: "bell", iconOnly: true, variant: "ghost", attrs: { title: options.label, ...options.attrs } })}${corner}</span>`;
}

/**
 * One notice: what happened (one line), an optional line that helps decide, where it came from and when, then what can be
 * done about it. An unread one carries a dot; one that is dealt with is drawn `dimmed` and keeps its buttons readable.
 */
export function renderNotice(options: {
  title: string;
  body?: string;
  /** Source and time in one line, for example “日程 · 10 分钟前”. */
  meta: string;
  icon?: PluginIconName;
  unread?: boolean;
  dimmed?: boolean;
  /** The buttons under the notice, already drawn: one that goes to the thing, and "later". */
  actions?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<li class="${cx("mw-notice", options.className)}"${options.unread ? " data-unread" : ""}${options.dimmed ? " data-dimmed" : ""}${renderAttrs({ tabindex: 0, ...options.attrs })}>
    <span class="mw-notice__mark" aria-hidden="true">${icon(options.icon ?? "bell")}</span>
    <span class="mw-notice__copy"><strong>${escapeHtml(options.title)}</strong>${options.body ? `<span>${escapeHtml(options.body)}</span>` : ""}<small>${escapeHtml(options.meta)}</small></span>
    ${options.actions ? `<span class="mw-notice__actions">${options.actions}</span>` : ""}
  </li>`;
}

/** The list the bell opens: a title, what applies to all of them, the notices, and what to show when there are none. */
export function renderNoticeList(options: {
  title: string;
  /** Buttons beside the title, already drawn (mark all read, settings). */
  tools?: string;
  /** The notices, drawn with `renderNotice`. */
  items: string;
  /** Shown in place of the list when `items` is empty. */
  empty?: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
}): string {
  return `<section class="${cx("mw-notices", options.className)}" aria-label="${escapeHtml(options.title)}"${renderAttrs(options.attrs)}>
    <header><h3>${escapeHtml(options.title)}</h3>${options.tools ?? ""}</header>
    ${options.items ? `<ul>${options.items}</ul>` : options.empty ?? ""}
  </section>`;
}

export function renderSheet(options: {
  labelledBy: string;
  title: string;
  description?: string;
  body: string;
  footer: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
  closeLabel?: string;
}): string {
  const close = renderButton({
    variant: "ghost",
    size: "icon",
    icon: "x",
    iconOnly: true,
    label: options.closeLabel ?? trySharedUiText("common.control.close") ?? "×",
    className: "mw-dialog__close",
    attrs: { "data-dialog-close": true },
  });
  return `<dialog class="${cx("mw-sheet", options.className)}" data-slot="sheet" aria-labelledby="${escapeHtml(options.labelledBy)}"${renderAttrs(options.attrs)}>
    <form method="dialog" class="mw-form mw-sheet__shell">
      <header class="mw-form__header"><div><h2 id="${escapeHtml(options.labelledBy)}">${escapeHtml(options.title)}</h2>${
        options.description ? `<p>${escapeHtml(options.description)}</p>` : ""
      }</div>${close}</header>
      <div class="mw-form__body">${options.body}</div>
      <footer class="mw-form__footer">${options.footer}</footer>
    </form>
  </dialog>`;
}

export function renderPopover(options: {
  body: string;
  className?: string;
  attrs?: Record<string, AttrValue>;
  preview?: boolean;
}): string {
  return `<div class="${cx("mw-popover", options.className)}" data-slot="popover"${
    options.preview ? "" : ` popover="auto"`
  }${renderAttrs(options.attrs)}>${options.body}</div>`;
}

/** `attrs` carries what places the menu: an `id` and `popover` for one anchored under its button (`data-anchored-menu`). */
export function renderMenu(options: { items: string; className?: string; labelledBy?: string; attrs?: Record<string, AttrValue> }): string {
  return `<div class="${cx("mw-menu", options.className)}" data-slot="menu" role="menu"${
    options.labelledBy ? ` aria-labelledby="${escapeHtml(options.labelledBy)}"` : ""
  }${renderAttrs(options.attrs)}>${options.items}</div>`;
}

/** A stable id for a described item that was given none: the same label and description give the same id on every render. */
function describedItemIdent(label: string, description: string): string {
  let hash = 0x811c9dc5;
  for (const char of `${label}\u0000${description}`) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return `mw-menu-item-${hash.toString(36)}`;
}

/**
 * A menu item; `checked` makes it a checkbox item whose leading slot holds the tick, `shortcut` sits at the far end.
 * `description` is a quiet second line under the name (`mw-menu__desc`): what choosing it does, or why it cannot be chosen.
 * A described item's accessible name is its label alone (`aria-labelledby` → `<id>-label`) and the line is its description
 * (`aria-describedby` → `<id>-desc`), so a screen reader says the name, then the consequence, instead of one run-on sentence.
 * `id` names the two; without one it is derived from the label and the description, so an item drawn twice on one page (the
 * same menu in two places) needs one from its caller. K2's composer client gives `<composer id>-delivery-<mode>`.
 * The description line's rules are in the served primitive styles: it aims for one or two lines and wraps, never cut, and
 * stays `--muted` on an item that cannot be chosen, since it is then the reason.
 */
export function renderMenuItem(options: {
  label: string;
  description?: string;
  id?: string;
  iconName?: Parameters<typeof icon>[0];
  danger?: boolean;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  /** A short state beside the label (「读不了」), drawn as the board's badge before the shortcut. */
  badge?: { label: string; tone: "warning" | "neutral" };
  attrs?: Record<string, AttrValue>;
}): string {
  const checkable = options.checked !== undefined;
  const lead = checkable ? `<span class="mw-menu__check" aria-hidden="true">${options.checked ? icon("check") : ""}</span>` : options.iconName ? icon(options.iconName) : "";
  const ident = options.description ? escapeHtml(options.id ?? describedItemIdent(options.label, options.description)) : "";
  const label = options.description
    ? `<span id="${ident}-label">${escapeHtml(options.label)}</span><small class="mw-menu__desc" id="${ident}-desc">${escapeHtml(options.description)}</small>`
    : escapeHtml(options.label);
  return `<button type="button" class="${cx("mw-menu__item", options.danger && "mw-menu__item--danger", options.description && "mw-menu__item--described")}" role="${checkable ? "menuitemcheckbox" : "menuitem"}"${
    checkable ? ` aria-checked="${options.checked}"` : ""
  }${options.description ? ` aria-labelledby="${ident}-label" aria-describedby="${ident}-desc"` : ""}${options.disabled ? " disabled" : ""}${renderAttrs(options.attrs)}>${lead}<span data-slot="menu-item-label">${label}</span>${
    options.badge ? renderBadge({ label: options.badge.label, tone: options.badge.tone }) : ""
  }${
    options.shortcut ? `<span class="mw-menu__shortcut">${escapeHtml(options.shortcut)}</span>` : ""
  }</button>`;
}

export function renderPreviewCard(options: {
  title: string;
  body: string;
  className?: string;
}): string {
  return `<article class="${cx("mw-preview-card", options.className)}" data-slot="preview-card"><strong>${escapeHtml(options.title)}</strong><p>${escapeHtml(options.body)}</p></article>`;
}

/** Disclosure height (specs/visual-ui-experience §disclosure-segmented, VUX-22). A collapsible opens to its natural height:
 * the details content is a one-row grid that goes 0fr → 1fr and clips, its body is the row (min-height 0, clipped) with its
 * bottom space fixed inside it, so only the row moves (no padding is animated), no max-height is guessed, a body that grows while open just grows, and a reversal midway
 * continues from the height it reached. The chevron turns on the same `[open]`. Closed, the body is skipped and cannot take
 * focus. Without `::details-content` (older engines) it opens at once, as before. Another disclosure whose details hold one
 * body opens the same way through `disclosureHeight(details, body)`. */
export const disclosureHeight = (details: string, body: string) => `${details}::details-content{display:grid;grid-template-rows:0fr;overflow:clip;transition:grid-template-rows var(--dur-move) var(--ease-quint),content-visibility var(--dur-move) allow-discrete}${details}[open]::details-content{grid-template-rows:1fr}${body}{min-height:0;overflow:clip}@media (prefers-reduced-motion:reduce){${details}::details-content,${details}>*{transition:none}}`;

/** A round's process (VUX-13): a quiet line per run of steps (`group`, its steps in one `groupBody`) that opens to each step,
 * and a step with something behind it (`step`, its detail in `stepBody`) that opens from its own line. One grammar wherever a
 * process is shown (the Assistant's, the Coding timeline): the group's chevron before its words and a step's after them, both
 * turning on `[open]`, 12px meta type at the Assistant thread's 1.6 line height, 2px between rows, the shared hover and focus ring, and both opening to their natural height
 * (`disclosureHeight`), at once under reduced motion. Selectors are given within `scope` (a descendant prefix, or ""). */
export const processFold = (scope: string, { group, groupBody, step, stepBody }: { group: string; groupBody: string; step: string; stepBody: string }) => {
  const g = `${scope} ${group}`, s = `${scope} ${step}`, both = `${scope} :is(${group},${step})`;
  return `${disclosureHeight(both, `${scope} :is(${groupBody},${stepBody})`)}${g}{font-size:12px;line-height:1.6;color:var(--muted)}${both}>summary{width:fit-content;max-width:100%;margin-left:-4px;border-radius:6px;list-style:none;cursor:pointer}${both}>summary::-webkit-details-marker{display:none}${g}>summary{padding:2px 4px}${s}>summary{padding:0 4px}${g}>summary::before,${s}>summary::after{content:"›";flex:none;transition:transform var(--dur-hover) var(--ease-quint)}${g}>summary::before{display:inline-block;width:12px}${g}[open]>summary::before,${s}[open]>summary::after{transform:rotate(90deg)}${both}>summary:hover{background:var(--nav-hover)}${g}>summary:hover{color:var(--ink-soft)}${both}>summary:focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset,-1px)}${g}[data-state="failed"]>summary{color:var(--danger)}${g}[data-state="unknown"]>summary{color:var(--tone-attention)}${scope} ${groupBody}>*{padding:2px 0 0 12px}`;
};

/**
 * The prompt's two buttons, the same markup `renderButton` draws for a secondary text button (a test holds the two equal). Written out
 * here so a page bundle that uses only the prompt does not take the icon set `renderButton` brings along.
 */
const choice = (label: string, name: "resume" | "dismiss") =>
  `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-slot="button" data-resume-prompt="${name}"><span data-slot="button-label">${escapeHtml(label)}</span></button>`;

/**
 * The resume prompt (U2), as the connections page's 接着改／放弃改动 has it: an info alert and, under it, two secondary buttons, the
 * step first. `title` says what was set up ("刚才去配了模型，已经好了"), `resume` names the step ("接着发送"), `dismiss`
 * declines it. The page handles the two buttons (`data-resume-prompt="resume"` and `"dismiss"`) and removes the prompt after either.
 */
export function renderResumePrompt(options: { title: string; body?: string; resume: string; dismiss: string; className?: string }): string {
  return `<div class="${cx("mw-resume-prompt", options.className)}" data-slot="resume-prompt" role="group" aria-label="${escapeHtml(options.title)}">`
    + `<div class="mw-alert mw-alert--info" role="status"><strong>${escapeHtml(options.title)}</strong>${options.body ? `<p>${escapeHtml(options.body)}</p>` : ""}</div>`
    + `<div class="mw-resume-prompt__actions">${choice(options.resume, "resume")}${choice(options.dismiss, "dismiss")}</div>`
    + `</div>`;
}

/** The need is pending, already met on entry, just met elsewhere, or the source is gone. */
export type ReturnBarState = "waiting" | "look" | "ready" | "gone";

/** The two independent actions at the start of the workbench input (specs/draft-and-return §9, U4). */
export function renderReturnBar(options: { body: string; back: string; stay: string; label: string; inactive?: boolean; state?: ReturnBarState; className?: string }): string {
  const state = options.state ?? "waiting";
  const back = renderButton({ label: options.back, variant: "ghost", icon: state === "gone" ? "x" : "back", attrs: {
    "data-return-bar-back": "", "aria-label": options.back, "aria-description": options.body, "data-craft-tip": options.back + " · " + options.body,
  } });
  const stay = renderButton({ label: options.stay, variant: "ghost", icon: "x", iconOnly: true, attrs: {
    "data-return-bar-stay": "", "data-craft-tip": "", ...(state === "gone" ? { hidden: "" } : {}),
  } });
  return `<div class="${cx("mw-return-bar", options.className)}" data-slot="return-bar" data-return-bar${options.inactive ? " inert" : ""} data-return-bar-state="${state}" role="group" aria-label="${escapeHtml(options.label)}">`
    + `<span class="mw-return-bar__paper" aria-hidden="true"></span><div class="mw-return-bar__actions">${back}${stay}</div>`
    + `<span class="mw-sr-only" data-return-bar-body aria-live="polite">${escapeHtml(options.body)}</span></div>`;
}
