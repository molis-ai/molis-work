// The board's look sections: the look card and the specimen card (`primitives/look-parts.ts`, drawn by Settings › Interface and language) in the board's
// sample looks (catalog-appearance-looks.ts), and the fade when the look changes.
import { escapeHtml, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderLookCanvas, renderLookCard, renderLookGroup, renderLookProof, type AppearanceLook, type LookCardState, type LookProofOptions, type LookTheme } from "@molis-ai/molis-work-design-system";
import { section, specimen } from "./catalog-parts.js";
import type { Say } from "./catalog-composer.js";
import { SOFT_LOOK, TEAL_LOOK, WARM_LOOK, type BoardLook } from "./catalog-appearance-looks.js";

/** Long enough to meet the narrowest card and the narrowest line, in both languages. */
const LONG_NAME = "workbench.catalog-appearance.a-look-with-a-very-long-name";
const LONG_FONT = "workbench.catalog-appearance.a-suggested-font-whose-name-is-also";

const LOOK_NAMES: Record<string, string> = {
  teal: "workbench.catalog-appearance-looks.blue-green-desk",
  warm: "workbench.catalog-appearance-looks.warm-draft",
};

function boardLook(say: Say, look: BoardLook): AppearanceLook {
  return { ...look, name: LOOK_NAMES[look.id] ? say(LOOK_NAMES[look.id]) : look.name,
    by: say(look.editable ? "workbench.catalog-appearance-looks.mine" : "workbench.immersive-shell.built") };
}

export function lookCardSection(say: Say): string {
  const card = (look: BoardLook, state: LookCardState) => renderLookCard(say, boardLook(say, look), { ...state, more: true });
  return section("look-card", say("workbench.catalog-appearance.look-card"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-appearance.a-row-of-looks-in-use-in"), renderLookGroup(say, card(SOFT_LOOK, { inUse: true, pressed: true }) + card(TEAL_LOOK, {}) + card(WARM_LOOK, { fails: true })))}
    ${specimen(say("workbench.catalog-appearance.most-crowded-a-long-name-in-a"), renderLookGroup(say, card(WARM_LOOK, { fails: true, name: say(LONG_NAME), fontName: say(LONG_FONT) }), " mw-look-grid--narrow"))}
    ${specimen(say("workbench.catalog-appearance.more-actions-a-separate-button-in-the"), renderLookGroup(say, card(TEAL_LOOK, { inUse: true, menuOpen: true }), " mw-look-grid--narrow mw-look-grid--room"))}
  </div>`);
}

export function lookProofSection(say: Say): string {
  const card = (options: Omit<LookProofOptions, "look"> & { look: BoardLook }) => renderLookProof(say, { ...options, look: boardLook(say, options.look) });
  const side = (theme: LookTheme, caption: string) => `<figure><figcaption>${escapeHtml(say(caption))}</figcaption>${renderLookCanvas(say, boardLook(say, TEAL_LOOK), boardLook(say, TEAL_LOOK).name, theme)}</figure>`;
  return section("look-proof", say("workbench.catalog-appearance.look-specimen"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-appearance.the-look-in-use-a-click-changes-it"), card({ look: SOFT_LOOK }))}
    ${specimen(say("workbench.catalog-appearance.after-a-click-another-look-in-use"), card({ look: TEAL_LOOK }))}
    ${specimen(say("workbench.catalog-appearance.light-and-dark-side-by-side-they"), `<div class="mw-look-sides">${side("light", "workbench.context-onboarding.light")}${side("dark", "workbench.context-onboarding.dark")}</div>`)}
    ${specimen(say("workbench.catalog-appearance.most-crowded-a-long-name"), `<div class="mw-look-narrow">${card({ look: WARM_LOOK, name: say(LONG_NAME) })}</div>`)}
  </div>`);
}

/**
 * Putting a look to use changes the whole page at once. The shared fade in look-fade.ts lets the old page colour fade over the new look.
 */
const FADE_LOOK = WARM_LOOK;

export function lookFadeSection(say: Say): string {
  const now = (look: BoardLook) => say("workbench.catalog-appearance.using-name", { name: boardLook(say, look).name });
  // The look the page changes to is the one that differs most from the baseline in the page's own tones, so the change is seen.
  const data = `data-look-fade-look="${FADE_LOOK.id}" data-look-fade-name="${escapeHtml(LOOK_NAMES[FADE_LOOK.id]!)}" data-look-fade-soft="${escapeHtml(SOFT_LOOK.name)}"`;
  return section("look-fade", say("workbench.catalog-appearance.look-fade"), `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-appearance.when-a-look-is-used-undone-or"), `<div class="mw-look-fade" data-look-fade ${data}>
      <p class="mw-look-fade__now" role="status" aria-live="polite" data-look-fade-now>${escapeHtml(now(SOFT_LOOK))}</p>
      <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-appearance.switch-to-name", { name: boardLook(say, FADE_LOOK).name }), variant: "secondary", attrs: { "data-look-fade-to": "" } })}${renderButton({ label: say("workbench.catalog-appearance.switch-back-to-name", { name: SOFT_LOOK.name }), variant: "ghost", disabled: true, attrs: { "data-look-fade-back": "" } })}</div>
      <p class="mw-look-fade__clock"><code>--dur-move</code><code>--ease-quint</code><span>${escapeHtml(say("workbench.catalog-appearance.when-the-system-asks-for-reduced-motion"))}</span></p>
    </div>`)}
  </div>`);
}

export function lookSections(say: Say): string {
  return lookCardSection(say) + lookProofSection(say) + lookFadeSection(say);
}
