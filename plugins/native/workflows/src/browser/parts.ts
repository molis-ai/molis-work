import { dateArg, escapeHtml as esc, t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The few pieces every part of the page is drawn with. */

export const button = (label: string, action: string, attrs: Record<string, string> = {}, look = "secondary") =>
  `<button type="button" class="mw-btn mw-btn--${look} mw-btn--sm" data-wf="${action}"${Object.entries(attrs).map(([name, value]) => ` data-${name}="${esc(value)}"`).join("")}>${label}</button>`;
export const when = (iso: string) => t.text("workflows.page.at", { time: dateArg(iso, "datetime") });
/** `own`: an attribute that tells this note from the one that takes its place, so what comes of a step is drawn new, and seen to come in. */
export const note = (html: string, own = "") => `<div class="wf-note"${own && ` ${own}`}>${html}</div>`;
export const problem = (html: string, actions: string) => `<div class="wf-problem" role="status"><span>${html}</span>${actions}</div>`;
