import { ASSISTANT_COLORS, ASSISTANT_SHAPES } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { renderAssistantFace } from "../assistant-face.js";
import { renderLookPicker } from "../settings-names.js";
import { LOOK_PICKER_STYLES } from "../styles/names.js";
import type { CatalogSay } from "@molis-ai/molis-work-design-board";
import { onboardingParts as parts, ONBOARDING_PART_STYLES } from "@molis-ai/molis-work-app-workbench/board-parts";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";

const specimen = (label: string, content: string) => `<div class="mw-catalog__specimen"><span class="mw-catalog__label">${esc(label)}</span>${content}</div>`;

/** The onboarding round's own parts (118-2), in the words the page itself uses. Everything else on that page is a control shown elsewhere on this board. */
export function renderOnboardingSection(say: CatalogSay): string {
  const plugins = ["Pages", "Todo", "Jelly"], plain = { "data-specimen": true };
  const plan = `<div class="ob-plan"><p>${esc(say("workbench.arrange.plan.plugins", { n: 3 }))} ${plugins.map(label => parts.chip({ label })).join(" ")} ${parts.token(say("workbench.arrange.plan.what"), plain)}</p><p>${
    esc(say("workbench.arrange.plan.first", { task: "\u0001" })).replace("\u0001", parts.editable("ob-specimen-task", say("workbench.arrange.tidy.next"), say("workbench.arrange.plan.first-name")))}</p></div>`;
  return `<section class="mw-catalog__section" id="onboarding" data-primitive="onboarding"><h2>${esc(say("workbench.catalog-onboarding.title"))}</h2><p class="mw-catalog__hint">${esc(say("workbench.catalog-onboarding.hint"))}</p><div class="mw-catalog__specimens">${[
    specimen(say("workbench.catalog-onboarding.spoken"), parts.spokenBy(say("workbench.arrange.assistant"), esc(say("workbench.arrange.look.ask")), say("workbench.arrange.look.sub"), parts.picks(say("workbench.arrange.step.appearance"), [
      parts.pick({ label: say("workbench.context-onboarding.light"), icon: "sun", on: true, attrs: plain }), parts.pick({ label: say("workbench.context-onboarding.dark"), icon: "moon", on: false, attrs: plain })]))),
    specimen(say("workbench.catalog-onboarding.faces"), `<div class="ob-faces">${ASSISTANT_SHAPES.map((shape, at) => renderAssistantFace({ face: { shape, color: ASSISTANT_COLORS[at]! }, picture: null })).join("")}</div><div class="ob-faces is-small">${
      ASSISTANT_SHAPES.map((shape, at) => renderAssistantFace({ face: { shape, color: ASSISTANT_COLORS[ASSISTANT_COLORS.length - 1 - at]! }, picture: null })).join("")}</div>`),
    specimen(say("workbench.catalog-onboarding.look"), renderLookPicker({ face: { shape: "pot", color: "green" }, picture: null })),
    specimen(say("workbench.catalog-onboarding.plan"), plan),
    specimen(say("workbench.catalog-onboarding.ticks"), parts.ticks((["done", "running", "waiting", "failed"] as const).map((state, at) => ({ state,
      label: [say("workbench.arrange.adopt.plugins"), say("workbench.arrange.adopt.roles"), say("workbench.arrange.adopt.materials"), say("workbench.arrange.adopt.accounts")][at]!,
      words: [say("workbench.arrange.adopt.done"), say("workbench.arrange.adopt.running"), say("workbench.arrange.adopt.waiting"), say("workbench.arrange.adopt.failed")][at]! })))),
    specimen(say("workbench.catalog-onboarding.mini"), parts.miniWorkbench({ tabs: plugins, title: say("workbench.context-onboarding.new-project"), input: say("workbench.arrange.ask.example"), lit: 2 })),
  ].join("")}</div></section>`;
}

export const ONBOARDING_SECTION_STYLES = `${ONBOARDING_PART_STYLES}${LOOK_PICKER_STYLES}
  .ob-faces { display: flex; flex-wrap: wrap; gap: 14px; & > .mw-assistant-face { width: 56px; height: 56px; } &.is-small { margin-block-start: 14px; & > .mw-assistant-face { width: 18px; height: 18px; } } }`;
