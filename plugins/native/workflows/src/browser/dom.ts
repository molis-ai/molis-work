import { motionCurve, motionDuration, requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { WorkflowLinkKind } from "../model.js";

const uiText = globalThis.t;

/** Draws `html` into `el`. */
export function fill(el: Element, html: string): void {
  el.innerHTML = html;
}

export const ico = (name: string) => `<svg aria-hidden="true"><use href="#icon-${esc(name)}"></use></svg>`;

export const kindName = (kind: WorkflowLinkKind) =>
  kind === "judgment"
    ? uiText.text("workflows.kind.judgment")
    : kind === "function"
      ? uiText.text("workflows.kind.function")
      : kind === "manual"
        ? uiText.text("workflows.kind.manual")
        : uiText.text("workflows.kind.ai");
export const kindHelp = (kind: WorkflowLinkKind) =>
  kind === "judgment" ? uiText.text("workflows.kind.judgment-help") : kind === "function" ? uiText.text("workflows.kind.function-help") : kind === "manual" ? uiText.text("workflows.kind.manual-help") : uiText.text("workflows.kind.ai-help");

export const MOD = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "") ? "⌘" : "Ctrl";

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
export const when = (iso: string | null | undefined) => {
  if (!iso) return "";
  const date = new Date(iso);
  return uiText.text("common.generated.formatted", { value: dateArg(iso, date.toDateString() === new Date().toDateString() ? "time" : "month-day") });
};

export const required = requiredQuery(selector => `Workflows page: ${selector} is missing`);

/** A copy that shares nothing with the original (the page edits plain data only). */
export const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";

/** Motion: nothing moves for a person who asked for less of it. */
export const calm = () => Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
/** Everything here moves on the product's one curve, as the page's tokens have it (DESIGN.md Motion; POLISH-33). A station
 *  or a link's pill is wider than 32px, so none of them springs (POLISH-35). */
type Clock = () => number;
export const motion = (node: Element | null | undefined, frames: Keyframe[], { duration, delay, ...options }: Omit<KeyframeAnimationOptions, "duration" | "delay"> & { duration: Clock; delay?: Clock }) =>
  (!node || !node.animate || calm()) ? null : node.animate(frames, { easing: motionCurve(), ...options, duration: duration(), ...(delay ? { delay: delay() } : {}) });
export const arrive = (node: HTMLElement | null) => {
  if (!node || calm()) return;
  node.classList.remove("is-arriving"); void node.offsetWidth; node.classList.add("is-arriving");
  node.addEventListener("animationend", () => node.classList.remove("is-arriving"), { once: true });
};
/** The page's clocks, read from the tokens (DESIGN.md Motion): a hover-sized change, a move, and the step between two that follow. */
export const HOVER = () => motionDuration("--dur-hover", 130);
export const MOVE = () => motionDuration("--dur-move", 250);
export const STAGGER = () => motionDuration("--dur-stagger", 60);
export const settle = (node: Element | null | undefined) => motion(node, [{ opacity: 0, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }], { duration: HOVER });

/** The element an event came from (a node of this document), or null for a document, window or text node. */
export const targetOf = (event: Event): Element | null => {
  const target = event.target as Partial<Element> | null;
  return target && typeof target.closest === "function" ? event.target as Element : null;
};
