import type { UiAppearanceSelection } from "@molis-ai/molis-work-contracts/platform/ui";
import type { WorkbenchAppearance, WorkbenchAppearanceChoices } from "../appearance-document.js";
import { appearanceRef, ensureAppearanceSheet, setAppearanceScope } from "./appearance-view.js";

const uiText = globalThis.t;

export function sameSelection(one: UiAppearanceSelection, two: UiAppearanceSelection): boolean {
  return appearanceRef(one.skin) === appearanceRef(two.skin) && one.mono?.id === two.mono?.id && one.mono?.revision === two.mono?.revision
    && (one.font.policy === "follow-skin" ? two.font.policy === "follow-skin"
      : two.font.policy === "pinned" && appearanceRef(one.font.scheme) === appearanceRef(two.font.scheme));
}

const skinChoice = (choices: WorkbenchAppearanceChoices, id: string) => choices.skins.find(skin => skin.ref.id === id);

/** The cards and font buttons say which look is in use: that card and those buttons are pressed. */
function drawPickerChoices(root: HTMLElement, current: WorkbenchAppearance): void {
  for (const card of root.querySelectorAll<HTMLElement>("[data-look-card]")) {
    const inUse = card.dataset.lookCard === current.snapshot.skin.id;
    card.querySelector("button")!.setAttribute("aria-pressed", String(inUse));
  }
  const { selection } = current;
  const fontId = selection.font.policy === "pinned" ? selection.font.scheme.id : "follow";
  for (const button of root.querySelectorAll<HTMLElement>("[data-appearance-font], [data-appearance-mono]")) {
    const selected = button.dataset.appearanceFont !== undefined ? fontId === button.dataset.appearanceFont : (selection.mono?.id ?? "") === button.dataset.appearanceMono;
    button.setAttribute("aria-pressed", String(selected));
  }
}

/**
 * Settings › Interface and language (113 ⑩): a click on a skin or font applies it immediately. The summary
 * and its expandable sample follow the same selection. The toast offers undo.
 */
export function mountAppearancePicker(root: HTMLElement, initial: WorkbenchAppearance, apply: (selection: UiAppearanceSelection) => void) {
  const choices = JSON.parse(root.querySelector("[data-appearance-choices]")!.textContent!) as WorkbenchAppearanceChoices;
  const proof = root.querySelector<HTMLElement>(".mw-look-proof")!, canvas = proof.querySelector<HTMLElement>(".mw-look-proof__canvas")!;
  const title = proof.querySelector<HTMLElement>(".mw-card__description")!;
  const recommendation = root.querySelector<HTMLElement>("[data-appearance-recommendation]")!;
  const font = (id: string) => choices.fonts.find(font => font.ref.id === id);
  let current = initial;

  /** The words for a selection: its skin, then its interface and monospace fonts. */
  function name(selection: UiAppearanceSelection): string {
    const scheme = selection.font.policy === "pinned" ? selection.font.scheme : skinChoice(choices, selection.skin.id)?.recommended_font;
    const names = [skinChoice(choices, selection.skin.id)?.name_ref, scheme && font(scheme.id)?.name_ref, selection.mono && font(selection.mono.id)?.name_ref];
    return names.flatMap(ref => ref ? [globalThis.say.text("literal" in ref ? ref : { ...ref, owner: "workbench" })] : []).join(" · ");
  }

  function draw(): void {
    drawPickerChoices(root, current);
    const skin = skinChoice(choices, current.snapshot.skin.id);
    const recommended = skin && font(skin.recommended_font.id);
    recommendation.textContent = recommended ? uiText.text("workbench.settings-appearance.recommended-font", { font: recommended.name }) : "";
    const label = name(current.selection);
    title.textContent = uiText.text("workbench.appearance-picker.use-name", { name: label });
    canvas.parentElement?.setAttribute("aria-label", uiText.text("workbench.appearance-picker.specimen-name-picture-not-operable", { name: label }));
    canvas.querySelector("[data-look-code-name]")!.textContent = current.selection.skin.id;
    setAppearanceScope(canvas, current.snapshot);
  }

  root.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button") : null;
    if (!button) return;
    const base = current.selection;
    const skinId = button.closest<HTMLElement>("[data-look-card]")?.dataset.lookCard;
    let next: UiAppearanceSelection | undefined;
    if (skinId && button.classList.contains("mw-look-card__pick")) next = { ...base, skin: skinChoice(choices, skinId)!.ref };
    else if (button.dataset.appearanceFont !== undefined) next = { ...base, font: button.dataset.appearanceFont === "follow"
      ? { policy: "follow-skin" } : { policy: "pinned", scheme: font(button.dataset.appearanceFont)!.ref } };
    else if (button.dataset.appearanceMono !== undefined) next = { ...base, mono: button.dataset.appearanceMono ? font(button.dataset.appearanceMono)!.ref : null };
    if (next && !sameSelection(next, base)) apply(next);
  });
  const visibility = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    visibility.disconnect();
    void ensureAppearanceSheet(choices.stylesheet).catch(() => { /* Putting a look to use loads its sheet again. */ });
  });
  visibility.observe(root);
  draw();
  return {
    name,
    present(next: WorkbenchAppearance) {
      current = next;
      draw();
    },
  };
}
