import { UI_FORMAT_VERSIONS, type UiSkinFile, type UiTokenValue } from "@molis-ai/molis-work-contracts/platform/ui";
import { fontTokenDeclarations, parseSkinFile, resolveSkin, skinTokenDeclarations, type UiResolvedFont, type UiResolvedSkin, escapeHtml, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { BASELINE_FONT, BASELINE_SKIN, BASELINE_SPEC, jaFontOverrides, type LookTheme, APPEARANCE_PARTS_STYLES, renderLookCanvas, renderLookCard, renderLookGroup, renderLookProof, type AppearanceLook, type LookCardState, type LookProofOptions } from "@molis-ai/molis-work-design-system";
import { section, specimen, type CatalogSay } from "./catalog-parts.js";

// The looks the board draws its look cards and specimens in (docs/design/appearance-selection/README.md「组件板新增」, FSS-67). None of their
// colours, corners or type is written here: Pure Studio is the interface's baseline (`baseline.ts`, the files in `resources/`), and a sample look is a
// skin file whose every value names another role of that baseline, read by the SDK's parser and resolved over the baseline by `resolveSkin`, as an author's
// skin is. Folio, the rounded type and every real second look come with batch 16; a look the board is given later is one more `BoardLook` and nothing else.

const THEMES: readonly LookTheme[] = ["light", "dark"];

/** A board sample can use a localized label; the actual product passes the look name as text. */
interface BoardLook {
  readonly id: string;
  readonly skin: UiResolvedSkin;
  readonly font: UiResolvedFont;
  readonly name: string;
  readonly editable?: boolean;
}

/** What a sample look re-points: the paint (colours, written for both themes) and the corners (shared). Each value is another baseline role. */
interface SampleRecipe {
  readonly id: string;
  readonly paint: Readonly<Record<string, string>>;
  readonly corners: Readonly<Record<string, string>>;
}

const SAMPLES: readonly SampleRecipe[] = [
  { id: "teal", paint: { page: "hue-cyan-soft", accent: "hue-cyan", "accent-strong": "hue-cyan", "accent-soft": "hue-cyan-soft", action: "hue-cyan", "action-hover": "hue-steel" }, corners: { "r-card": "r-dialog", "r-control": "r-row" } },
  { id: "warm", paint: { page: "hue-orange-soft", accent: "hue-orange", "accent-strong": "hue-brown", "accent-soft": "hue-orange-soft", action: "hue-brown", "action-hover": "hue-orange" }, corners: { "r-card": "r-row", "r-control": "r-tag" } },
];

/** A resolved baseline writes every role, so it is also what its file said: the file a sample is resolved over. */
const BASELINE_FILE: UiSkinFile = {
  format_version: UI_FORMAT_VERSIONS.skin,
  id: BASELINE_SKIN.ref.id,
  revision: BASELINE_SKIN.ref.revision,
  spec: BASELINE_SKIN.spec,
  name: BASELINE_SKIN.name,
  recommended_font: BASELINE_SKIN.recommended_font,
  light: BASELINE_SKIN.light,
  dark: BASELINE_SKIN.dark,
  shared: BASELINE_SKIN.shared,
  terminal: BASELINE_SKIN.terminal,
};

const reference = (roles: Readonly<Record<string, string>>): Readonly<Record<string, UiTokenValue>> =>
  Object.fromEntries(Object.entries(roles).map(([name, role]) => [name, { role }]));

/** A sample is a build defect when it does not parse or resolve: the board is a development page, and says which file and field. */
function sampleSkin({ id, paint, corners }: SampleRecipe): UiResolvedSkin {
  const file = `board/sample-${id}.json`;
  const source = JSON.stringify({
    format_version: UI_FORMAT_VERSIONS.skin,
    id: `sample-${id}`,
    revision: 1,
    spec: { id: BASELINE_SPEC.id, revision: BASELINE_SPEC.revision },
    name: { literal: id },
    recommended_font: BASELINE_SKIN.recommended_font,
    light: reference(paint),
    dark: reference(paint),
    shared: reference(corners),
    terminal: {},
  });
  const parsed = parseSkinFile(source, BASELINE_SPEC, { file });
  const resolved = parsed.ok ? resolveSkin(BASELINE_SPEC, BASELINE_FILE, parsed.value) : parsed;
  if (!resolved.ok) throw new Error(`Invalid board sample skin ${id}: ${resolved.problems.map(problem => `${problem.file} ${problem.path} ${problem.code}`).join(", ")}`);
  return resolved.value;
}

const sample = (id: string): UiResolvedSkin => sampleSkin(SAMPLES.find((recipe) => recipe.id === id)!);

const BASE_LOOK: BoardLook = { id: "base", skin: BASELINE_SKIN, font: BASELINE_FONT, name: "Pure Studio" };
const TEAL_LOOK: BoardLook = { id: "teal", skin: sample("teal"), font: BASELINE_FONT, name: "Blue-green Workbench", editable: true };
const WARM_LOOK: BoardLook = { id: "warm", skin: sample("warm"), font: BASELINE_FONT, name: "Warm draft", editable: true };
const BOARD_LOOKS: readonly BoardLook[] = [BASE_LOOK, TEAL_LOOK, WARM_LOOK];

/**
 * The selectors that give an element a look's tokens in a theme. An element with no `data-look-theme` wears the page's theme and the page itself may wear
 * the look (`<html data-look>`); one with `data-look-theme` keeps that theme whatever the page does. `look` null is every look. The page's own layers
 * write the shell tokens again on its body (`body.immersive-workbench`, `:root, body…`), so a page that wears a look gives them to its body too.
 */
function lookScope(look: string | null, theme: LookTheme): string {
  const is = look === null ? "[data-look]" : `[data-look="${look}"]`;
  const dark = ":root[data-resolved-theme=\"dark\"]";
  return theme === "light"
    ? `${is}:not([data-look-theme]), ${is}[data-look-theme="light"], html${is}:not([data-look-theme]) > body`
    : `${dark} ${is}:not([data-look-theme]), ${dark}${is}:not([data-look-theme]), ${is}[data-look-theme="dark"], ${dark}${is}:not([data-look-theme]) > body`;
}

/** The structural layers write these roles as a reference to another role (`--desk: var(--page)`); an element that re-skins itself writes them again, for the reference is read where it is declared. */
const aliasDeclarations = (): string => BASELINE_SPEC.groups.flatMap((group) => group.roles).flatMap((role) => (role.alias_of === undefined ? [] : [`--${role.name}: var(--${role.alias_of});`])).join(" ");

/** What a look says differently from the baseline in a theme, role by role. */
const differences = (look: BoardLook, theme: LookTheme): string => [
  ...look.skin.roles.flatMap(({ name }) => {
    const mine = skinTokenDeclarations(look.skin, { theme, names: [name] });
    return mine === skinTokenDeclarations(BASELINE_SKIN, { theme, names: [name] }) ? [] : [mine];
  }),
  ...Object.keys(look.font.tokens).flatMap((name) => {
    const mine = fontTokenDeclarations(look.font, [name]);
    return mine === fontTokenDeclarations(BASELINE_FONT, [name]) ? [] : [mine];
  }),
].join(" ");

/**
 * Every token a look sets, as the rules that give them to `[data-look]`. The baseline is written whole once for each theme and each other look writes only
 * what differs from it, after: the board does not carry the same five kilobytes for each look.
 */
function lookRules(looks: readonly BoardLook[] = BOARD_LOOKS): string {
  const whole = THEMES.map((theme) => `${lookScope(null, theme)} { color-scheme: ${theme}; ${skinTokenDeclarations(BASELINE_SKIN, { theme })} ${aliasDeclarations()} ${fontTokenDeclarations(BASELINE_FONT)} }`);
  const baseJa = jaFontOverrides(BASELINE_FONT);
  const wholeJa = baseJa ? [`:is(${lookScope(null, "light")}, ${lookScope(null, "dark")}):lang(ja) { ${baseJa} }`] : [];
  const own = looks.flatMap((look) => {
    const themed = THEMES.flatMap((theme) => {
      const css = differences(look, theme);
      return css === "" ? [] : [`${lookScope(look.id, theme)} { ${css} }`];
    });
    const ja = jaFontOverrides(look.font);
    const jaRule = ja && ja !== baseJa ? [`:is(${lookScope(look.id, "light")}, ${lookScope(look.id, "dark")}):lang(ja) { ${ja} }`] : [];
    return [...themed, ...jaRule];
  });
  return [...whole, ...wholeJa, ...own].join("\n  ");
}

// The board's look samples (`catalog-appearance-looks.ts`) over the rules of the look card and the specimen card, which the product serves
// (`styles/look-parts.ts`).

const APPEARANCE_SPECIMEN_STYLES = `
  .mw-look-grid--room { padding-bottom: 0; }
  .mw-look-sides { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-start; }
  .mw-look-sides > figure { display: grid; gap: 6px; flex: 1 1 260px; min-width: 0; max-width: 340px; margin: 0; }
  .mw-look-sides figcaption { color: var(--muted); font-size: 12px; }
  .mw-look-narrow { width: min(280px, 100%); }
  .mw-look-narrow .mw-look-proof.mw-card { width: 100%; }
  .mw-look-fade { display: grid; gap: 12px; justify-items: start; min-width: 0; max-width: 520px; }
  .mw-look-fade__now { margin: 0; color: var(--ink); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
  .mw-look-fade__clock { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; margin: 0; color: var(--muted); font-size: 12px; line-height: 18px; }
  .mw-look-fade__clock code { padding: 1px 6px; border-radius: var(--r-tag); background: var(--control-fill); color: var(--ink-soft); font: 11px/18px var(--font-mono); }
  @media (max-width: 760px), (pointer: coarse) {
    .mw-look-grid--room { padding-bottom: calc(3 * 44px); }
  }
`;

export const APPEARANCE_BOARD_STYLES = `${lookRules()}${APPEARANCE_PARTS_STYLES}${APPEARANCE_SPECIMEN_STYLES}`;

// The board's look sections: the look card and the specimen card (`primitives/look-parts.ts`, drawn by Settings › Interface and language) in the board's
// sample looks (catalog-appearance-looks.ts), and the fade when the look changes.

/** Long enough to meet the narrowest card and the narrowest line, in both languages. */
const LONG_NAME = "workbench.catalog-appearance.a-look-with-a-very-long-name";
const LONG_FONT = "workbench.catalog-appearance.a-suggested-font-whose-name-is-also";

const LOOK_NAMES: Record<string, string> = {
  teal: "workbench.catalog-appearance-looks.blue-green-desk",
  warm: "workbench.catalog-appearance-looks.warm-draft",
};

function boardLook(say: CatalogSay, look: BoardLook): AppearanceLook {
  return { ...look, name: LOOK_NAMES[look.id] ? say(LOOK_NAMES[look.id]) : look.name,
    by: say(look.editable ? "workbench.catalog-appearance-looks.mine" : "workbench.immersive-shell.built") };
}

function lookCardSection(say: CatalogSay): string {
  const card = (look: BoardLook, state: LookCardState) => renderLookCard(say, boardLook(say, look), { ...state, more: true });
  return section("look-card", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-appearance.a-row-of-looks-in-use-in"), renderLookGroup(say, card(BASE_LOOK, { inUse: true, pressed: true }) + card(TEAL_LOOK, {}) + card(WARM_LOOK, { fails: true })))}
    ${specimen(say("workbench.catalog-appearance.most-crowded-a-long-name-in-a"), renderLookGroup(say, card(WARM_LOOK, { fails: true, name: say(LONG_NAME), fontName: say(LONG_FONT) }), " mw-look-grid--narrow"))}
    ${specimen(say("workbench.catalog-appearance.more-actions-a-separate-button-in-the"), renderLookGroup(say, card(TEAL_LOOK, { inUse: true, menuOpen: true }), " mw-look-grid--narrow mw-look-grid--room"))}
  </div>`);
}

function lookProofSection(say: CatalogSay): string {
  const card = (options: Omit<LookProofOptions, "look"> & { look: BoardLook }) => renderLookProof(say, { ...options, look: boardLook(say, options.look) });
  const side = (theme: LookTheme, caption: string) => `<figure><figcaption>${escapeHtml(say(caption))}</figcaption>${renderLookCanvas(say, boardLook(say, TEAL_LOOK), boardLook(say, TEAL_LOOK).name, theme)}</figure>`;
  return section("look-proof", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-appearance.the-look-in-use-a-click-changes-it"), card({ look: BASE_LOOK }))}
    ${specimen(say("workbench.catalog-appearance.after-a-click-another-look-in-use"), card({ look: TEAL_LOOK }))}
    ${specimen(say("workbench.catalog-appearance.light-and-dark-side-by-side-they"), `<div class="mw-look-sides">${side("light", "workbench.context-onboarding.light")}${side("dark", "workbench.context-onboarding.dark")}</div>`)}
    ${specimen(say("workbench.catalog-appearance.most-crowded-a-long-name"), `<div class="mw-look-narrow">${card({ look: WARM_LOOK, name: say(LONG_NAME) })}</div>`)}
  </div>`);
}

/**
 * Putting a look to use changes the whole page at once. The shared fade in look-fade.ts lets the old page colour fade over the new look.
 */
const FADE_LOOK = WARM_LOOK;

function lookFadeSection(say: CatalogSay): string {
  const now = (look: BoardLook) => say("workbench.catalog-appearance.using-name", { name: boardLook(say, look).name });
  // The look the page changes to is the one that differs most from the baseline in the page's own tones, so the change is seen.
  const data = `data-look-fade-look="${FADE_LOOK.id}" data-look-fade-name="${escapeHtml(LOOK_NAMES[FADE_LOOK.id]!)}" data-look-fade-base="${escapeHtml(BASE_LOOK.name)}"`;
  return section("look-fade", say, `<div class="mw-catalog__specimens">
    ${specimen(say("workbench.catalog-appearance.when-a-look-is-used-undone-or"), `<div class="mw-look-fade" data-look-fade ${data}>
      <p class="mw-look-fade__now" role="status" aria-live="polite" data-look-fade-now>${escapeHtml(now(BASE_LOOK))}</p>
      <div class="mw-catalog__row">${renderButton({ label: say("workbench.catalog-appearance.switch-to-name", { name: boardLook(say, FADE_LOOK).name }), variant: "secondary", attrs: { "data-look-fade-to": "" } })}${renderButton({ label: say("workbench.catalog-appearance.switch-back-to-name", { name: BASE_LOOK.name }), variant: "ghost", disabled: true, attrs: { "data-look-fade-back": "" } })}</div>
      <p class="mw-look-fade__clock"><code>--dur-move</code><code>--ease-quint</code><span>${escapeHtml(say("workbench.catalog-appearance.when-the-system-asks-for-reduced-motion"))}</span></p>
    </div>`)}
  </div>`);
}

export function lookSections(say: CatalogSay): string {
  return lookCardSection(say) + lookProofSection(say) + lookFadeSection(say);
}
