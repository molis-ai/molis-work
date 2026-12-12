// The parts for choosing a look (docs/design/appearance-selection/README.md; 113 ⑩ replaced plan C's try-then-apply with click to use, undo in the
// toast): the look card and the specimen card. Settings › Interface and language is the product page that draws them; the component board shows them
// beside its own samples (`src/board/catalog-appearance.ts`). Every control inside is an existing one: these parts only place them.
import { escapeHtml, renderBadge, renderButton, renderField, renderInput, renderStateRing, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderMenu, renderMenuItem } from "./overlay.js";

/** The words a part is drawn in: the page's own reader (a key and its values in, the text out). */
export type LookSay = (key: string, values?: Readonly<Record<string, string | number>>) => string;
export type LookTheme = "light" | "dark";

/** The recommended font's name as a look card says it: the baseline font is the system sans. */
export const BASELINE_FONT_NAME = "workbench.font.system-sans";

export interface AppearanceLook {
  readonly id: string;
  readonly name: string;
  readonly editable?: boolean;
  readonly previewSkin?: string;
  readonly by: string;
}

export interface LookCardState {
  readonly inUse?: boolean;
  readonly fails?: boolean;
  readonly pressed?: boolean;
  readonly menuOpen?: boolean;
  readonly more?: boolean;
  readonly name?: string;
  readonly fontName?: string;
}

/**
 * One look as a card: the picture the look draws of itself, its name and where it came from, the type it suggests, and what state it is in, said in
 * words. The whole card is one button; the more-actions button beside it is the card's other control, not inside the first.
 */
export function renderLookCard(say: LookSay, look: AppearanceLook, state: LookCardState = {}): string {
  const t = (text: string, values?: Record<string, string | number>) => escapeHtml(say(text, values));
  const name = state.name ?? look.name;
  const badges = [
    `<span class="mw-look-card__current"${state.inUse ? "" : " hidden"}>${renderBadge({ label: say("workbench.appearance-picker.use"), tone: "success" })}</span>`,
    state.fails ? renderBadge({ label: say("workbench.settings-connector-account.check-failed"), tone: "warning" }) : "",
  ].join("");
  const picture = `<span class="mw-look-card__view" data-look="${escapeHtml(look.id)}"${look.previewSkin ? ` data-ui-skin="${escapeHtml(look.previewSkin)}"` : ""} aria-hidden="true"><span class="mw-look-card__sheet"><span class="mw-look-card__sample">Aa 你好 12</span><i class="mw-look-card__line"></i><i class="mw-look-card__line"></i><span class="mw-look-card__marks"><i class="mw-look-card__button"></i><i class="mw-look-card__dot"></i><i class="mw-look-card__dot"></i><i class="mw-look-card__dot"></i></span></span></span>`;
  const mine = look.editable === true;
  const items = renderMenuItem({ label: say("workbench.appearance-picker.duplicate-as-mine"), iconName: "copy" })
    + (mine ? renderMenuItem({ label: say("workbench.appearance-picker.export"), iconName: "download" }) + renderMenuItem({ label: say("workbench.context-onboarding.remove"), iconName: "trash", danger: true, disabled: state.inUse, ...(state.inUse ? { description: say("workbench.appearance-picker.a-look-in-use-can-t-be") } : {}) }) : "");
  const more = renderButton({ label: say("workbench.appearance-picker.more-actions-name", { name }), variant: "ghost", size: "sm", icon: "more", iconOnly: true, attrs: { "aria-haspopup": "menu", "aria-expanded": String(Boolean(state.menuOpen)), "data-compose-menu-toggle": "" } });
  return `<div class="mw-look-card" data-look-card="${escapeHtml(look.id)}">
    <button type="button" class="mw-look-card__pick" aria-pressed="${Boolean(state.pressed)}"${state.inUse ? " data-look-in-use" : ""}>
      ${picture}
      <span class="mw-look-card__text"><span class="mw-look-card__name">${escapeHtml(name)}</span><span class="mw-look-card__meta">${t("workbench.appearance-picker.by-suggests-font", { by: look.by, font: state.fontName ?? say(BASELINE_FONT_NAME) })}</span></span>
      <span class="mw-look-card__badges">${badges}</span>
    </button>
    ${state.more ? `<div class="mw-look-card__more">${more}<div class="mw-compose__menu" data-compose-menu${state.menuOpen ? " data-menu-held" : " hidden"}>${renderMenu({ items })}</div></div>` : ""}
  </div>`;
}

export const renderLookGroup = (say: LookSay, cards: string, className = ""): string =>
  `<div class="mw-look-grid${className}" role="group" aria-label="${escapeHtml(say("workbench.env.skin"))}" data-look-cards>${cards}</div>`;

export interface LookProofOptions {
  readonly look: AppearanceLook;
  /** Keeps the canvas in one theme whatever the page does; left out it wears the page's. */
  readonly theme?: LookTheme;
  readonly name?: string;
  readonly scopes?: { readonly skin: string; readonly font: string; readonly mono: string };
}

/** The picture of a look: the lists, forms, buttons, long text, numbers and code a look has to carry. A picture, not a form: inert, and named once as a whole. */
export function renderLookCanvas(say: LookSay, look: AppearanceLook, name: string, theme?: LookTheme, scopes?: LookProofOptions["scopes"]): string {
  const t = (text: string) => escapeHtml(say(text));
  const row = (state: StateRingState, title: string, end: string) => `<li>${renderStateRing({ state })}<span>${t(title)}</span><span>${escapeHtml(end)}</span></li>`;
  return `<div class="mw-look-proof__picture" role="img" aria-label="${escapeHtml(say("workbench.appearance-picker.specimen-name-picture-not-operable", { name }))}">
    <div class="mw-look-proof__canvas" data-look="${escapeHtml(look.id)}"${theme ? ` data-look-theme="${theme}"` : ""}${scopes ? ` data-ui-skin="${escapeHtml(scopes.skin)}" data-ui-font="${escapeHtml(scopes.font)}" data-ui-mono="${escapeHtml(scopes.mono)}"` : ""} inert>
      <div class="mw-look-proof__sheet">
        <h4><span>${t("workbench.appearance-picker.this-week")}</span>${renderBadge({ label: say("workbench.appearance-picker.value-3-items"), tone: "info" })}</h4>
        <ul class="mw-look-proof__rows">${row("done", "workbench.appearance-picker.tidy-the-interview-notes", "09:41")}${row("running", "workbench.appearance-picker.draft-the-q4-plan", say("workbench.assistant-delivery.progress"))}${row("waiting", "workbench.appearance-picker.wait-for-design-review", "11/06")}</ul>
        ${renderField({ label: say("workbench.context-onboarding.project-name"), control: renderInput({ value: say("workbench.appearance-picker.molis-launch"), invalid: true }), error: say("workbench.appearance-picker.a-project-with-this-name-already-exists") })}
        <div class="mw-look-proof__buttons">${renderButton({ label: say("common.control.save"), variant: "primary" })}${renderButton({ label: say("common.control.cancel"), variant: "secondary" })}${renderButton({ label: say("workbench.context-toolbar.more"), variant: "ghost", icon: "more" })}</div>
        <p class="mw-look-proof__read">${t("workbench.appearance-picker.on-4-november-2026-1-284-notes")}</p>
        <pre class="mw-look-proof__code">const look = "<span data-look-code-name>${escapeHtml(look.id)}</span>";  // ${t("workbench.appearance-picker.monospace")}</pre>
      </div>
    </div>
  </div>`;
}

/**
 * The specimen card: the look in use, drawn on a canvas of everything a look has to carry. It offers nothing: a click on a card or a font puts it to
 * use at once (113 ⑩), and the toast that says so is where it is undone.
 */
export function renderLookProof(say: LookSay, options: LookProofOptions): string {
  const { look, theme } = options;
  const name = options.name ?? look.name;
  return `<article class="mw-card mw-look-proof" data-slot="card">
    <header class="mw-card__header"><div><h3 class="mw-card__title">${escapeHtml(say("workbench.settings-appearance.specimen"))}</h3><p class="mw-card__description">${escapeHtml(say("workbench.appearance-picker.use-name", { name }))}</p></div>${renderBadge({ label: say("workbench.appearance-picker.use"), tone: "success" })}</header>
    <div class="mw-card__panel">${renderLookCanvas(say, look, name, theme, options.scopes)}</div>
    <footer class="mw-card__footer"><p class="mw-look-proof__status">${escapeHtml(say("workbench.appearance-picker.click-to-use-every-window-follows"))}</p></footer>
  </article>`;
}
