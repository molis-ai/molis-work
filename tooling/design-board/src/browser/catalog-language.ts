/// <reference lib="dom" />
// The board's design-language chapter (`primitives/catalog-language.ts`): the index's find field, the measured contrast of each
// ink on each surface, and the three motion specimens that go through `molisCraft`. Presentation only.
import { catalogBrowserSay as say } from "./catalog-say.js";
type Craft = { turn(node: Element, back?: boolean): void; ask(node: Element): void; carry(from: Element, change: () => unknown): unknown };
const craft = () => (globalThis as typeof globalThis & { molisCraft?: Partial<Craft> }).molisCraft;
const all = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) => [...scope.querySelectorAll<T>(selector)];

/** Any CSS colour as the three channels the screen shows: one pixel is painted with it and read back. */
function channels(context: CanvasRenderingContext2D, colour: string) {
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = "#000";
  context.fillStyle = colour;
  context.fillRect(0, 0, 1, 1);
  return Array.from(context.getImageData(0, 0, 1, 1).data);
}
const luminance = (rgb: number[]) => rgb.slice(0, 3)
  .map(value => value / 255).map(value => value <= .03928 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
  .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index]!, 0);

// Read the painted swatch, including alpha for translucent washes. CSS mode copies a usable reference.
function swatchHex(button: HTMLElement, context: CanvasRenderingContext2D): string {
  const rgba = channels(context, getComputedStyle(button).backgroundColor);
  if (rgba[3] === 255) rgba.pop();
  return "#" + rgba.map(part => part.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function measureSwatches(context: CanvasRenderingContext2D): void {
  const css = document.querySelector<HTMLButtonElement>(".mw-board-format [aria-pressed=true]")?.value === "CSS";
  for (const button of all<HTMLButtonElement>("#palette [data-color]")) {
    const sample = button.closest(".mw-swatch")!;
    const hex = swatchHex(button, context);
    const variable = `var(${button.dataset.color})`;
    const value = css ? variable : hex;
    button.dataset.catalogName = value;
    button.title = say("workbench.catalog-board.studio.copy", { value });
    button.setAttribute("aria-label", `${sample.querySelector("strong")!.textContent} · ${button.title}`);
    if (button.getAttribute("aria-pressed") === "true") showPaint(button, context);
    if (!button.previousElementSibling) {
      sample.querySelector("code")!.textContent = value;
      sample.querySelector("[data-color-note]")!.textContent = css ? hex : variable;
    }
  }
}

function showPaint(button: HTMLElement, context: CanvasRenderingContext2D): void {
  const palette = button.closest<HTMLElement>("#palette")!;
  const token = button.dataset.color!;
  const sample = button.closest(".mw-swatch")!;
  const hex = swatchHex(button, context);
  const value = button.dataset.catalogName!;
  const copy = palette.querySelector<HTMLButtonElement>("[data-color-copy]")!;
  const rgb = channels(context, getComputedStyle(button).backgroundColor);
  const paper = channels(context, getComputedStyle(document.body).backgroundColor);
  const alpha = rgb[3]! / 255;
  const visible = rgb.map((channel, i) => channel * alpha + (1 - alpha) * paper[i]!);
  palette.style.setProperty("--swatch", `var(${token})`);
  palette.style.setProperty("--on-swatch", luminance(visible) > .18 ? "black" : "white");
  palette.querySelector("[data-color-role]")!.textContent = sample.querySelector("strong")!.textContent;
  palette.querySelector("[data-color-reference]")!.textContent = value === hex ? token : hex;
  copy.dataset.catalogName = value;
  copy.title = button.title;
  copy.querySelector("span")!.textContent = value;
}

function wirePalette() {
  const palette = document.getElementById("palette");
  if (!palette) return;
  const paints = all(paintSelector, palette);
  const select = (choice: HTMLElement) => {
    for (const paint of paints) paint.setAttribute("aria-pressed", String(choice === paint));
  };
  select(palette.querySelector('[data-color="--accent"]')!);
  palette.addEventListener("click", event => {
    const paint = (event.target as Element).closest<HTMLElement>(paintSelector);
    if (!paint) return;
    select(paint);
    const context = document.createElement("canvas").getContext("2d");
    if (context) showPaint(paint, context);
  });
  const filters = all("[data-family]", palette);
  const families = all(".mw-catalog__specimens > figure", palette);
  const filter = (button: HTMLElement) => {
    for (const b of filters) b.setAttribute("aria-pressed", String(b === button));
    families.forEach((family, index) => {
      family.hidden = Number(button.dataset.family) !== (index < 4 ? 0 : index === 4 ? 1 : 2);
    });
  };
  for (const button of filters) button.addEventListener("click", () => filter(button));
  if (filters[0]) filter(filters[0]);
}

const paintSelector = "button[data-color]";

/** Each cell says what it measures now, so a theme, a skin or a changed token is checked by looking at the board. */
function measureContrast(): void {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!context) return;
  for (const sample of all(".mw-craft-radius")) {
    sample.querySelector("small")!.textContent = getComputedStyle(sample).borderTopLeftRadius;
  }
  measureSwatches(context);
  for (const cell of all("[data-lang-contrast]")) {
    const style = getComputedStyle(cell);
    const [light, dark] = [luminance(channels(context, style.color)), luminance(channels(context, style.backgroundColor))].sort((a, b) => b - a);
    const ratio = (light! + .05) / (dark! + .05);
    cell.querySelector("small")!.textContent = ratio.toFixed(1) + " : 1";
    cell.toggleAttribute("data-lang-low", ratio < 4.5);
  }
}

/**
 * The find field looks through every chapter's sections; with nothing typed, the directory lists the sections of the chapter
 * on this page under its name and only the names of the others. A chapter with nothing left steps aside.
 */
function wireFind(): void {
  const field = document.querySelector<HTMLInputElement>("[data-catalog-find]");
  const index = field?.closest<HTMLElement>("[data-catalog-index]");
  if (!field || !index) {
    return;
  }
  const page = index.dataset.catalogPage ?? "all";
  const groups = all<HTMLAnchorElement>("[data-catalog-group]", index);
  const links = all<HTMLAnchorElement>("[data-catalog-section]", index);
  const chapters = index.querySelector("details");
  let expanded = false;
  const apply = () => {
    const wanted = field.value.trim().toLowerCase();
    index.toggleAttribute("data-searching", !!wanted);
    if (chapters && index.matches(":popover-open")) chapters.open = !!wanted || expanded;
    const counts = new Map<string, number>();
    for (const link of links) {
      const chapter = link.dataset.catalogIn ?? "";
      const here = page === "all" || page === chapter;
      const hit = wanted
        ? [link.textContent, link.getAttribute("title"), link.dataset.catalogSection].some(text => text?.toLowerCase().includes(wanted))
        : here;
      link.hidden = !hit;
      if (hit) {
        counts.set(chapter, (counts.get(chapter) ?? 0) + 1);
      }
    }
    for (const group of groups) {
      group.hidden = wanted !== "" && !counts.get(group.dataset.catalogGroup ?? "");
    }
    const none = index.querySelector<HTMLElement>("[data-catalog-none]");
    if (none) {
      none.hidden = wanted === "" || counts.size > 0;
    }
  };
  field.addEventListener("input", apply);
  field.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "Enter" && field.value.trim()) {
      index.querySelector<HTMLElement>("a[data-catalog-section]:not([hidden])")?.click();
    }
    if (event.key === "Escape" && field.value) {
      event.preventDefault();
      field.value = "";
      apply();
    }
  });
  // Float the same directory above the board. The index keeps its links and current section.
  const open = (search: boolean) => {
    if (!index.matches(":popover-open")) {
      expanded = chapters?.open ?? false;
      index.popover = "auto";
      index.showPopover();
    }
    if (search) { field.focus(); field.select(); }
    else index.querySelector<HTMLElement>("[data-catalog-home]")?.focus();
  };
  index.addEventListener("toggle", () => {
    if (index.matches(":popover-open")) return;
    index.removeAttribute("popover");
    field.value = "";
    if (chapters) chapters.open = expanded;
    apply();
  });
  index.addEventListener("click", event => {
    if ((event.target as Element).closest("a") && index.matches(":popover-open")) index.hidePopover();
  });
  document.querySelector("[data-catalog-browse]")?.addEventListener("click", () => open(false));
  document.querySelector("[data-catalog-search]")?.addEventListener("click", () => open(true));
  document.addEventListener("keydown", event => {
    const target = event.target as HTMLElement | null;
    const shortcut = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
    const slash = event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey && !target?.closest("input, textarea, select, [contenteditable]");
    if ((!shortcut && !slash) || document.querySelector("dialog:modal")) return;
    event.preventDefault();
    open(true);
  });
}

function wireMotion(): void {
  let page = 1, asked: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener("click", event => {
    const origin = event.target as Element;
    const demo = origin.closest<HTMLElement>("[data-lang-demo]")?.dataset.langDemo;
    if (demo === "ask") {
      const node = document.querySelector("[data-lang-ask]");
      if (!node) return;
      const show = (state: string) => all("[data-lang-ask-state]", node).forEach(mark => { mark.hidden = mark.dataset.langAskState !== state; });
      show("attention");
      craft()?.ask?.(node);
      clearTimeout(asked);
      asked = setTimeout(() => show("progress"), 3200);
    }
    if (demo === "forward" || demo === "back") {
      const node = document.querySelector<HTMLElement>("[data-lang-page]");
      if (!node) return;
      page = Math.max(1, page + (demo === "back" ? -1 : 1));
      const number = node.querySelector<HTMLElement>("[data-page-number]");
      if (!number) return;
      number.textContent = String(page);
      craft()?.turn?.(node, demo === "back");
    }
    const stage = origin.closest<HTMLElement>("[data-lang-carry]");
    const open = origin.closest<HTMLElement>("[data-lang-carry-open]"), back = origin.closest("[data-lang-carry-back]");
    if (!stage || !open && !back) return;
    const list = stage.querySelector<HTMLElement>("ul")!, detail = stage.querySelector<HTMLElement>("article")!;
    const title = detail.querySelector<HTMLElement>("[data-lang-carry-title]")!;
    const carried = () => all("[data-craft-carried]", stage).forEach(node => node.removeAttribute("data-craft-carried"));
    const carry = (from: Element, change: () => void) => craft()?.carry ? craft()!.carry!(from, change) : change();
    if (open) carry(open, () => {
      carried(); stage.dataset.langCarryFrom = String(all("[data-lang-carry-open]", stage).indexOf(open));
      title.textContent = open.textContent; title.setAttribute("data-craft-carried", "");
      list.hidden = true; detail.hidden = false;
    });
    else carry(title, () => {
      carried(); all("[data-lang-carry-open]", stage)[Number(stage.dataset.langCarryFrom ?? 0)]?.setAttribute("data-craft-carried", "");
      detail.hidden = true; list.hidden = false;
    });
  });
}

/** Called once by the board script, after the board is on the page. */
export function wireCatalogLanguage(): void {
  wireFind();
  wireMotion();
  wirePalette();
  measureContrast();
  document.querySelector(".mw-board-format")?.addEventListener("click", measureContrast);
  // A theme or skin switch changes what the cells measure.
  const observer = new MutationObserver(measureContrast);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-resolved-theme", "data-ui-skin", "data-look", "style", "class"] });
  observer.observe(document.body, { attributes: true, attributeFilter: ["data-ui-skin"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => requestAnimationFrame(measureContrast));
}
