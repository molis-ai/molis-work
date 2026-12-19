import { renderButton } from "./button.js";
import { cx, escapeHtml } from "./html.js";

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
