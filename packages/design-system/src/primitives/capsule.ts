import { type AttrValue, escapeHtml, icon, renderAttrs, renderComposer, type MwComposerOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InteractionNextStep } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderInteractionNextSteps } from "../interaction.js";

/**
 * The one input (styles/capsule-composer.ts): the platform's composer with the circle of how things stand at its start, and next steps
 * as its first row, which give way as soon as the person types. The workbench puts its own parts around the same composer
 * (apps/workbench/src/assistant-dock.ts); this draws it still, for the component board and a page's first screen.
 */
export function renderCapsule(options: { composer: MwComposerOptions; status: { state: "wait" | "run" | "idle"; label: string; attrs?: Record<string, AttrValue> }; next?: InteractionNextStep[] }): string {
  const { composer, status, next } = options;
  return `<div class="mw-capsule" data-slot="capsule">${next?.length ? `<div class="assistant-next-row">${renderInteractionNextSteps(next, undefined, { max: next.length })}</div>` : ""}<div class="assistant-composer">${renderComposer(composer)}</div>`
    + `<button type="button" class="mw-capsule__state" data-state="${status.state}" aria-label="${escapeHtml(status.label)}" title="${escapeHtml(status.label)}"${renderAttrs(status.attrs)}>${icon(status.state === "wait" ? "clipboard" : "clock")}</button></div>`;
}
