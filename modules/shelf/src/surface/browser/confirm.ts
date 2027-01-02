import { activeUiIntlLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shortcutOutputName } from "../../action-schema.js";
import { escText, escapeAttr, setText } from "./dom.js";
import { ai, aiLabel, batch, confirmRecipe, isLocalRecipe, wordsFor, type ConfirmRecipe, type ShelfPage } from "./model.js";

const uiText = globalThis.t;

function facts(recipe: ConfirmRecipe, count: number) {
  const local = isLocalRecipe(recipe);
  return {
    read: uiText.text("shelf.confirm.copies-of-count", { count }),
    write: uiText.text("shelf.confirm.save-a-new-result-keep"),
    network: local ? uiText.text("shelf.confirm.off") : uiText.text("shelf.confirm.send-materials-to-the-selected"),
    isolation: local ? uiText.text("shelf.confirm.on-device-extraction-not-sent") : uiText.text("shelf.confirm.no-terminal-or-file-writing"),
  };
}

function actorLine(page: ShelfPage, recipe: ConfirmRecipe): string {
  if (isLocalRecipe(recipe)) return batch(page).length === 1 && page.selected?.kind === "image" ? uiText.text("shelf.confirm.on-device-recognition-not-sent") : uiText.text("shelf.confirm.on-device-extraction-not-sent-2");
  if (ai(page).available) {
    const model = aiLabel(page);
    const line = recipe.recipe === "redact" ? uiText.text("shelf.confirm.redact-first", { model }) : uiText.text("shelf.confirm.model-processes-the-selected-materials", { model });
    return line + (wordsFor(page, recipe.recipe) ? " " + uiText.text("shelf.confirm.your-words") : "");
  }
  const reason = ai(page).reason;
  return reason || uiText.text("shelf.bar.configure-an-ai-model-first");
}

/** The plate is the same node across choices, so it springs across instead of blinking. */
function movePlate(page: ShelfPage, seg: HTMLElement, instant: boolean): void {
  const plate = seg.querySelector<HTMLElement>("[data-shelf-seg-plate]");
  const active = seg.querySelector<HTMLElement>('[aria-checked="true"]');
  if (!plate) return;
  if (instant) plate.style.transition = "none";
  if (!active) plate.style.width = "0px";
  else {
    plate.style.width = active.offsetWidth + "px";
    plate.style.transform = "translateX(" + (active.offsetLeft - seg.clientLeft) + "px)";
  }
  if (instant) page.lifetime.frame(() => { plate.style.transition = ""; });
}

function paintChoices(page: ShelfPage, recipe: ConfirmRecipe): void {
  const { bench, pending } = page;
  const wrap = bench.querySelector<HTMLElement>("[data-shelf-choice]");
  const seg = bench.querySelector<HTMLElement>("[data-shelf-seg]");
  if (!wrap || !seg) return;
  const imageText = recipe.recipe === "extract_text" && batch(page).some(item => item.kind === "image");
  const list = recipe.recipe === "extract_text" && !imageText ? [] : (recipe.choices || []);
  wrap.hidden = list.length === 0;
  if (!list.length) { seg.innerHTML = ""; delete seg.dataset.shelfRecipe; return; }
  setText(bench, "[data-shelf-choice-label]", recipe.choice_label ?? "");
  seg.setAttribute("aria-label", recipe.choice_label || recipe.label);
  const current = pending ? pending.option : recipe.default_choice;
  const selected = list.find(choice => choice.id === current);
  setText(bench, "[data-shelf-choice-hint]", selected?.hint ?? recipe.choice_hint ?? "");
  const languages = bench.querySelector<HTMLSelectElement>("[data-shelf-ocr-language]")!;
  languages.hidden = !imageText;
  seg.hidden = imageText;
  if (imageText) {
    const locale = activeUiIntlLocale();
    const names = new Intl.DisplayNames(locale, { type: "language" });
    const choices = list.filter(choice => choice.id !== recipe.default_choice)
      .map(({ id }) => new Option(names.of(id) || id, id))
      .sort((a, b) => a.text.localeCompare(b.text, locale));
    languages.replaceChildren(new Option(uiText.text("shelf.recipe.extract-text.choice.auto"), recipe.default_choice), ...choices);
    languages.value = current || recipe.default_choice || "";
    languages.onchange = () => {
      if (!page.pending) return;
      page.pending.option = languages.value;
      page.choices[recipe.recipe] = languages.value;
    };
    return;
  }
  if (!seg.dataset.shelfSegKeys) {
    seg.dataset.shelfSegKeys = "1";
    page.lifetime.listen(seg, "keydown", (event) => {
      const key = event as KeyboardEvent;
      if (page.stage.classList.contains("is-run") || key.isComposing || key.altKey || key.ctrlKey || key.metaKey || key.shiftKey || !page.pending) return;
      const radios = [...seg.querySelectorAll<HTMLButtonElement>('button[role="radio"][data-shelf-choice-id]')];
      if (!radios.length) return;
      const currentIdx = Math.max(0, radios.indexOf(key.target as HTMLButtonElement));
      let nextIdx = -1;
      if (key.key === "ArrowRight" || key.key === "ArrowDown") nextIdx = (currentIdx + 1) % radios.length;
      else if (key.key === "ArrowLeft" || key.key === "ArrowUp") nextIdx = (currentIdx - 1 + radios.length) % radios.length;
      else if (key.key === "Home") nextIdx = 0;
      else if (key.key === "End") nextIdx = radios.length - 1;
      if (nextIdx < 0) return;
      key.preventDefault();
      const target = radios[nextIdx]!;
      const option = target.dataset.shelfChoiceId ?? null;
      page.pending = { ...page.pending, option };
      page.choices[page.pending.recipe] = option ?? "";
      fillConfirm(page);
      target.focus();
    });
  }
  const rebuild = seg.dataset.shelfRecipe !== recipe.recipe;
  if (rebuild) {
    seg.dataset.shelfRecipe = recipe.recipe;
    seg.innerHTML = '<span class="shelf-seg-plate" data-shelf-seg-plate aria-hidden="true"></span>' + list.map((choice) =>
      '<button type="button" class="shelf-seg-item" role="radio" tabindex="-1" data-shelf-choice-id="' + escapeAttr(choice.id) + '">' + escText(choice.title) + "</button>").join("");
  }
  const items = [...seg.querySelectorAll<HTMLButtonElement>("[data-shelf-choice-id]")];
  const hasChecked = items.some((item) => item.dataset.shelfChoiceId === current);
  items.forEach((item, index) => {
    const checked = item.dataset.shelfChoiceId === current;
    item.setAttribute("aria-checked", String(checked));
    item.tabIndex = checked || (!hasChecked && index === 0) ? 0 : -1;
  });
  movePlate(page, seg, rebuild);
}

/** The result's file name the drawer promises. */
function outputName(page: ShelfPage, recipe: ConfirmRecipe): string {
  const { pending } = page, selected = batch(page)[0] ?? page.selected;
  if (!selected) return "";
  if (recipe.recipe === "shortcut") return shortcutOutputName(selected.name, recipe.label, uiText.text("shelf.settings.default-action-name"));
  if (recipe.recipe === "extract_text") return selected.kind === "pdf" ? "pdf.md" : selected.kind === "image" ? "ocr.md" : "extract.md";
  return recipe.recipe === "extract_structure" && pending?.option !== "json" ? "extracted.md" : recipe.output_file;
}

function confirmTitle(page: ShelfPage, recipe: ConfirmRecipe): string {
  const { selected } = page;
  if (recipe.recipe !== "extract_text") return recipe.label;
  if (batch(page).length > 1) return uiText.text("shelf.confirm.extract-text");
  return selected?.kind === "pdf" ? uiText.text("shelf.confirm.extract-pdf-text") : selected?.kind === "image" ? uiText.text("shelf.confirm.extract-image-text") : uiText.text("shelf.confirm.extract-text");
}

export function fillConfirm(page: ShelfPage): void {
  const { bench, selected, pending } = page;
  const recipe = confirmRecipe(page);
  if (!recipe || !selected || !pending) return;
  const picked = batch(page);
  const title = confirmTitle(page, recipe);
  const option = recipe.recipe === "extract_text" ? undefined : recipe.choices?.find(choice => choice.id === pending.option);
  setText(bench, "[data-shelf-confirm-title]", option ? title + " · " + option.title : title);
  setText(bench, "[data-shelf-confirm-count]", uiText.text("shelf.confirm.count", { count: picked.length }));
  setText(bench, "[data-shelf-confirm-out]", uiText.text("shelf.confirm.creates-name-your-original-file", { name: outputName(page, recipe) }));
  const fact = facts(recipe, picked.length);
  for (const key of ["read", "write", "network", "isolation"] as const) setText(bench, '[data-shelf-fact="' + key + '"]', fact[key]);
  setText(bench, "[data-shelf-actor]", actorLine(page, recipe));
  setText(bench, "[data-shelf-run]", isLocalRecipe(recipe) ? uiText.text("shelf.confirm.start-extraction") : uiText.text("shelf.confirm.start-processing"));
  bench.querySelector("[data-shelf-back]")?.removeAttribute("hidden");
  setText(bench, "[data-shelf-back]", uiText.text("shelf.confirm.back"));
  paintChoices(page, recipe);
}
