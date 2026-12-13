import { type AttrValue, cx, escapeHtml, renderAttrs } from "./html.js";
import { renderButton } from "./button.js";
import { icon, type PluginIconName } from "./icon.js";

/** How loudly something asks for attention: `strong` is counted, `gentle` is a dot, and anything quieter shows nothing. */
export type NoticeLevel = "strong" | "gentle";

/**
 * The bell that opens the list of notices. `label` is the whole accessible sentence (“通知，3 条未读”); `count` is what the
 * corner shows for strong notices (99 at most, then “99+”), and a gentle one shows a dot.
 * A plugin that draws notices declares `ui.style_features: ["notices"]` (and `"resting-state"` when using `dimmed`) for their rules.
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
