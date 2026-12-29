/// <reference lib="dom" />
import { catalogBrowserSay as say } from "./catalog-say.js";
import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import { createLookFade } from "@molis-ai/molis-work-design-system/browser";
import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";

const all = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document) => [...scope.querySelectorAll<T>(selector)];

// The board's design-language chapter (`primitives/catalog-language.ts`): the index's find field, the measured contrast of each
// ink on each surface, and the three motion specimens that go through `molisCraft`. Presentation only.
type Craft = { turn(node: Element, back?: boolean): void; ask(node: Element): void; carry(from: Element, change: () => unknown): unknown };
const craft = () => (globalThis as typeof globalThis & { molisCraft?: Partial<Craft> }).molisCraft;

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
function surfaceHex(element: Element, context: CanvasRenderingContext2D): string {
  const rgba = channels(context, getComputedStyle(element, element.classList.contains("mw-color-dot") ? "::before" : null).backgroundColor);
  if (rgba[3] === 255) rgba.pop();
  return "#" + rgba.map(part => part.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function measureSwatches(context: CanvasRenderingContext2D): void {
  const css = document.querySelector<HTMLButtonElement>(".mw-board-format [aria-pressed=true]")?.value === "CSS";
  const swatches = all<HTMLButtonElement>("#palette [data-color]").map(button => ({ button, hex: surfaceHex(button, context) }));
  for (const { button, hex } of swatches) {
    const sample = button.closest(".mw-swatch")!;
    const variable = `var(${button.dataset.color})`;
    const value = css ? variable : hex;
    button.dataset.catalogName = value;
    button.title = say("workbench.catalog-board.studio.copy", { value });
    button.setAttribute("aria-label", `${sample.querySelector("strong")!.textContent} · ${button.title}`);
    if (!button.previousElementSibling) {
      sample.querySelector("code")!.textContent = value;
      sample.querySelector("[data-color-note]")!.textContent = css ? hex : variable;
    }
  }
  const shown = swatches.find(({ button }) => button.getAttribute("aria-pressed") === "true");
  if (shown) showPaint(shown.button, shown.hex, context);
}

function showPaint(button: HTMLElement, hex: string, context: CanvasRenderingContext2D): void {
  const palette = button.closest<HTMLElement>("#palette")!;
  const token = button.dataset.color!;
  const sample = button.closest(".mw-swatch")!;
  const value = button.dataset.catalogName!;
  const copy = palette.querySelector<HTMLButtonElement>("[data-color-copy]")!;
  palette.style.setProperty("--swatch", `var(${token})`);
  // These surfaces are mixed from the swatch just set.
  const inks = all(".mw-ink-example > div", palette).map(ink => ({ ink, hex: surfaceHex(ink, context) }));
  palette.querySelector("[data-color-role]")!.textContent = sample.querySelector("strong")!.textContent;
  palette.querySelector("[data-color-reference]")!.textContent = value === hex ? token : hex;
  copy.dataset.catalogName = value;
  copy.title = button.title;
  copy.querySelector("span")!.textContent = value;
  for (const { ink, hex } of inks) ink.querySelector("code")!.textContent = hex;
}

function wirePalette() {
  const palette = document.getElementById("palette");
  if (!palette) return;
  const paints = all(paintSelector, palette);
  const select = (choice: HTMLElement) => {
    for (const paint of paints) paint.setAttribute("aria-pressed", String(choice === paint));
  };
  select(palette.querySelector('.mw-garden-grid [data-color]')!);
  palette.addEventListener("click", event => {
    const paint = (event.target as Element).closest<HTMLElement>(paintSelector);
    if (!paint) return;
    select(paint);
    const context = document.createElement("canvas").getContext("2d");
    if (context) showPaint(paint, surfaceHex(paint, context), context);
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

/**
 * Each cell says what it measures now, so a theme, a skin or a changed token is checked by looking at the board. Everything is
 * read before anything is written: a read after a write makes the browser work out the whole board's styles again, once per cell.
 */
function measureContrast(): void {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!context) return;
  const radii = all(".mw-craft-radius").map(sample => ({ sample, radius: getComputedStyle(sample).borderTopLeftRadius }));
  const contrasts = all("[data-lang-contrast]").map(cell => {
    const style = getComputedStyle(cell);
    const [light, dark] = [luminance(channels(context, style.color)), luminance(channels(context, style.backgroundColor))].sort((a, b) => b - a);
    return { cell, ratio: (light! + .05) / (dark! + .05) };
  });
  measureSwatches(context);
  for (const { sample, radius } of radii) sample.querySelector("small")!.textContent = radius;
  for (const { cell, ratio } of contrasts) {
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

// 空间传递 on the board (batch 128-1): pick where things go, press something on the page, and the frame's own parts catch it
// through `molisCraft.transfer`. The board only stands in for the shell here: it changes the frame the way the product would
// (a new Shelf row, a tab opened behind, a material in the input) and names the part that catches. The feel sliders set the
// kernel's custom properties on this section, so the rest of the board keeps the product's values.

type Place = { readonly to: Element | null; readonly tone?: "ask" };
const FEEL = ["speed", "arc", "size", "catch", "slow"] as const;
const UNIT: Record<typeof FEEL[number], (value: number) => string> = {
  speed: value => `${value} ms`, arc: value => `${value}%`, size: value => `${value} px`, catch: value => `${value}%`, slow: value => `${value}×`,
};
const MAX_TABS = 4;

/** The picture source: a poster drawn in the look's own hues, drawn again when the look changes. */
function paint(canvas: HTMLCanvasElement): void {
  const style = getComputedStyle(canvas), hue = (name: string) => style.getPropertyValue(`--hue-${name}`).trim() || style.getPropertyValue("--ink").trim();
  const context = canvas.getContext("2d");
  if (!context) return;
  const { width, height } = canvas;
  const sky = context.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, hue("indigo"));
  sky.addColorStop(1, hue("orange"));
  context.fillStyle = sky;
  context.fillRect(0, 0, width, height);
  context.fillStyle = hue("yellow");
  context.beginPath();
  context.arc(width * .72, height * .5, height * .18, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = hue("green");
  context.fillRect(0, height * .7, width, height * .3);
  context.fillStyle = style.getPropertyValue("--paper").trim();
  context.fillRect(width * .12, height * .2, width * .34, height * .07);
  context.fillRect(width * .12, height * .33, width * .22, height * .05);
}

export function wireCatalogTransfer(): void {
  const root = document.querySelector<HTMLElement>("[data-transfer]");
  const first = root?.querySelector<HTMLElement>("[data-transfer-bench]");
  if (!root || !first) return;
  const initial = first.innerHTML;
  let destination = "shelf";
  const bench = () => root.querySelector<HTMLElement>("[data-transfer-bench]")!;
  const repaint = () => root.querySelectorAll<HTMLCanvasElement>("[data-transfer-paint]").forEach(paint);
  repaint();
  new MutationObserver(repaint).observe(document.documentElement, { attributes: true });
  new MutationObserver(repaint).observe(document.body, { attributes: true, attributeFilter: ["data-ui-skin"] });

  const feel = (id: typeof FEEL[number]) => Number(root.querySelector<HTMLInputElement>(`[data-transfer-feel="${id}"] input`)!.value);
  const tune = () => {
    const slow = feel("slow"), speed = feel("speed");
    root.style.setProperty("--dur-arrive", `${speed * slow}ms`);
    root.style.setProperty("--dur-moment", `${Math.round(speed * 640 / 420) * slow}ms`);
    root.style.setProperty("--transfer-arc", String(feel("arc") / 100));
    root.style.setProperty("--transfer-token", `${feel("size")}px`);
    root.style.setProperty("--transfer-catch", String(feel("catch") / 100));
    for (const id of FEEL) {
      const field = root.querySelector(`[data-transfer-feel="${id}"]`)!, input = field.querySelector<HTMLInputElement>("input")!;
      input.style.setProperty("--slider-progress", `${(Number(input.value) - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100}%`);
      field.querySelector("output")!.value = UNIT[id](Number(input.value));
    }
  };
  root.addEventListener("input", (event) => { if ((event.target as Element).closest("[data-transfer-feel]")) tune(); });
  tune();

  /* Where it lands, as the shell would find it now: an open list, else the tool that opens it; a new tab, else 「全部 N」. */
  const place = (title: string, count: number): Place => {
    const frame = bench(), one = <T extends Element = HTMLElement>(selector: string) => frame.querySelector<T>(selector);
    if (destination === "shelf") {
      const shelf = one('[data-side-block="shelf"]'), list = shelf?.querySelector("ul");
      if (!shelf || shelf.hidden || shelf.hasAttribute("data-folded") || !list) return { to: one('[data-ws-tool="shelf"]') };
      for (let index = 0; index < count; index += 1) list.prepend(Object.assign(document.createElement("li"), { tabIndex: 0, textContent: title }));
      return { to: list.firstElementChild };
    }
    if (destination === "side") {
      const column = one(".mw-side-column")!, reading = one('[data-side-block="reading"]')!;
      reading.querySelector("[data-transfer-reading]")!.textContent = title;
      if (reading.hidden) { reading.hidden = false; column.hidden = false; column.append(reading); }
      reading.removeAttribute("data-folded");
      return { to: reading.querySelector(".mw-side-block__body") };
    }
    if (destination === "input") {
      const box = one(".mw-capsule .mw-composer__box")!, chip = one<HTMLTemplateElement>("[data-transfer-chip]")!.content.querySelector("ul")!;
      let list = box.querySelector(".mw-composer__files");
      if (!list) { list = chip.cloneNode(false) as Element; box.prepend(list); }
      let added: Element | null = null;
      for (let index = 0; index < count; index += 1) {
        const item = chip.firstElementChild!.cloneNode(true) as HTMLElement, name = item.querySelector<HTMLElement>(".mw-composer__name")!;
        name.textContent = title;
        name.title = title;
        list.append(item);
        added ??= item;
      }
      return { to: added };
    }
    if (destination === "tab") {
      const tabs = one("[data-transfer-tabs]")!, all = one("[data-transfer-all]")!;
      for (let index = 0; index < count; index += 1) {
        const tab = tabs.firstElementChild!.cloneNode(true) as HTMLElement;
        tab.setAttribute("aria-selected", "false");
        tab.tabIndex = -1;
        tab.querySelector("span")!.textContent = title;
        tabs.append(tab);
      }
      const opened = [...tabs.children] as HTMLElement[];
      opened.forEach((tab, index) => { tab.hidden = index >= MAX_TABS; });
      all.hidden = opened.length <= MAX_TABS;
      all.textContent = say("workbench.catalog-board.tr.all-tabs", { n: opened.length });
      return { to: all.hidden ? opened.at(-1)! : all };
    }
    if (destination === "ask") {
      const turn = one(".mw-capsule__state")!;
      turn.dataset.state = "wait";
      return { to: turn, tone: "ask" };
    }
    return { to: frame.querySelectorAll(".mw-bar-circle")[1] ?? null };
  };

  const send = (from: Element | null, point?: { x: number; y: number }, count = 1, key?: string) => {
    const title = from?.querySelector("strong")?.textContent ?? say("workbench.catalog-board.tr.src-card");
    const { to, tone } = place(title, count);
    // The place may just have opened (the side column): measure once the frame has been laid out again.
    requestAnimationFrame(() => window.molisCraft?.transfer(from, to, { ...(point ? { point } : {}), count, ...(key ? { coalesceKey: key } : {}), ...(tone ? { tone } : {}) }));
  };

  root.addEventListener("click", (event) => {
    const origin = event.target as Element, hit = <T extends HTMLElement = HTMLElement>(selector: string) => origin.closest<T>(selector);
    const choice = hit("[data-transfer-to]"), from = hit("[data-transfer-from]"), run = hit("[data-transfer-run]");
    if (choice) {
      destination = choice.dataset.transferTo!;
      for (const option of root.querySelectorAll<HTMLElement>("[data-transfer-to]")) {
        option.classList.toggle("is-current", option === choice);
        option.setAttribute("aria-pressed", String(option === choice));
      }
      return;
    }
    if (from) return send(from, event.detail ? { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY } : undefined);
    if (hit("[data-composer-remove]")) return hit(".mw-upload")?.remove();
    if (hit("[data-transfer-recommended]")) {
      for (const input of root.querySelectorAll<HTMLInputElement>("[data-transfer-feel] input")) input.value = input.defaultValue;
      return tune();
    }
    if (!run) return;
    const card = root.querySelector('[data-transfer-from="card"]');
    if (run.dataset.transferRun === "three") [0, 90, 180].forEach(delay => setTimeout(() => send(card, undefined, 1, `three-${destination}`), delay));
    if (run.dataset.transferRun === "many") send(card, undefined, 3);
    if (run.dataset.transferRun === "quiet") send(null);
    if (run.dataset.transferRun === "reset") { bench().innerHTML = initial; repaint(); }
  });
  root.addEventListener("change", (event) => {
    const still = (event.target as Element).closest<HTMLInputElement>("[data-transfer-still]");
    if (still) document.documentElement.toggleAttribute("data-craft-still", still.checked);
  });
}

// The board's look parts made to feel real (primitives/catalog-appearance.ts): choosing a look card, the card's menu letting go, and the fade when the whole
// page changes look. Presentation only; nothing here is a product control, and nothing is stored: a reload is the default look again.


/** Picking a card presses it and lets go of the others: on a product page that click is what puts the look to use. */
function wireCards(): void {
  for (const group of all("[data-look-cards]")) {
    group.addEventListener("click", (event) => {
      const target = event.target as Element;
      const pick = target.closest<HTMLElement>(".mw-look-card__pick");
      if (pick) {
        for (const other of all(".mw-look-card__pick", group)) other.setAttribute("aria-pressed", String(other === pick));
        return;
      }
      // Choosing from a card's menu closes it and gives the focus back to the button that opened it.
      const item = target.closest<HTMLButtonElement>(".mw-look-card .mw-menu__item");
      if (!item || item.disabled) return;
      const menu = item.closest<HTMLElement>("[data-compose-menu]");
      const toggle = menu?.parentElement?.querySelector<HTMLElement>("[data-compose-menu-toggle]");
      if (!menu || !toggle || menu.hasAttribute("data-menu-held")) return;
      menu.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      toggle.focus();
    });
  }
}

/**
 * The page, words and focus change together. The shared fade lets the old page colour fade over the live controls.
 */
function wireFade(): void {
  const stage = document.querySelector<HTMLElement>("[data-look-fade]");
  const now = stage?.querySelector<HTMLElement>("[data-look-fade-now]");
  const to = stage?.querySelector<HTMLButtonElement>("[data-look-fade-to]");
  const back = stage?.querySelector<HTMLButtonElement>("[data-look-fade-back]");
  const look = stage?.dataset.lookFadeLook;
  if (!stage || !now || !to || !back || !look) return;
  const root = document.documentElement;
  const fade = createLookFade();
  const label = () => {
    const words = (globalThis as typeof globalThis & { t: UiTextTool }).t.text;
    const name = root.dataset.look === look ? words(stage.dataset.lookFadeName!) : words(stage.dataset.lookFadeBase!);
    now.textContent = words("workbench.catalog-appearance.using-name", { name });
  };
  const show = (worn: boolean) => {
    if (worn) root.dataset.look = look;
    else delete root.dataset.look;
    label();
    to.disabled = worn;
    back.disabled = !worn;
    (worn ? back : to).focus();
  };
  const change = (worn: boolean) => {
    stage.dataset.fade = fade(() => show(worn)) ? "fade" : "direct";
  };
  to.addEventListener("click", () => change(true));
  back.addEventListener("click", () => change(false));
}

export function wireCatalogAppearance(): void {
  wireCards();
  wireFade();
}

// The board's composed patterns (`primitives/catalog-patterns.ts`) made to feel real: picking and sorting the data table, adding
// and removing tags, and the drop zone's two faces. Presentation only; nothing here is a product control.

/** Called once by the board script, after the board is on the page. */
export function wireCatalogPatterns(): void {
  document.querySelectorAll<HTMLElement>(".mw-catalog [data-dt]").forEach((table) => {
    const picks = () => all<HTMLInputElement>("[data-dt-pick]", table);
    const every = table.querySelector<HTMLInputElement>("[data-dt-all]");
    const sync = () => {
      const chosen = picks().filter((box) => box.checked).length;
      picks().forEach((box) => box.closest("tr")?.setAttribute("aria-selected", String(box.checked)));
      table.toggleAttribute("data-picked", chosen > 0);
      const count = table.querySelector("[data-dt-count]");
      if (count) count.textContent = String(chosen);
      if (every) { every.checked = chosen === picks().length; every.indeterminate = chosen > 0 && chosen < picks().length; }
    };
    table.addEventListener("change", (event) => {
      if ((event.target as Element).matches("[data-dt-all]")) picks().forEach((box) => { box.checked = every?.checked ?? false; });
      sync();
    });
    table.addEventListener("click", (event) => {
      const origin = event.target as Element;
      if (origin.closest("[data-dt-clear]")) { picks().forEach((box) => { box.checked = false; }); sync(); every?.focus(); return; }
      const sorter = origin.closest<HTMLElement>("[data-dt-sort]");
      const head = sorter?.closest("th");
      const body = table.querySelector("tbody");
      if (!sorter || !head || !body) return;
      const order = head.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
      all("th[aria-sort]", table).forEach((cell) => cell.setAttribute("aria-sort", cell === head ? order : "none"));
      const key = sorter.dataset.dtSort ?? "";
      const value = (row: HTMLElement) => row.dataset[key] ?? "";
      const rows = all<HTMLTableRowElement>("tr", body).sort((a, b) => {
        const left = value(a), right = value(b);
        const compared = Number.isNaN(Number(left)) ? left.localeCompare(right, document.documentElement.lang || undefined) : Number(left) - Number(right);
        return order === "ascending" ? compared : -compared;
      });
      body.append(...rows);
    });
  });

  document.querySelectorAll<HTMLElement>(".mw-catalog [data-tags]").forEach((field) => {
    const input = field.querySelector<HTMLInputElement>("[data-tags-input]");
    const suggestions = field.nextElementSibling;
    if (!input) return;
    const names = () => all(".mw-tag", field).map((tag) => tag.firstChild?.textContent ?? "");
    const add = (name: string) => {
      const label = name.trim();
      if (!label || names().includes(label)) return;
      const tag = document.createElement("span");
      tag.className = "mw-tag";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.tagRemove = "";
      remove.setAttribute("aria-label", say("workbench.catalog-board.ex.pat-tag-remove", { label }));
      const glyph = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      glyph.setAttribute("aria-hidden", "true");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#icon-x");
      glyph.append(use);
      remove.append(glyph);
      tag.append(document.createTextNode(label), remove);
      input.before(tag);
      suggestions?.querySelector<HTMLElement>(`[data-tag-add="${CSS.escape(label)}"]`)?.remove();
    };
    input.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === ",") && !event.isComposing) { event.preventDefault(); add(input.value); input.value = ""; }
      if (event.key === "Backspace" && !input.value) input.previousElementSibling?.closest(".mw-tag")?.remove();
    });
    field.addEventListener("click", (event) => {
      const remove = (event.target as Element).closest(".mw-tag [data-tag-remove]");
      remove?.closest(".mw-tag")?.remove();
      if (remove || event.target === field) input.focus();
    });
    suggestions?.addEventListener("click", (event) => {
      const chosen = (event.target as Element).closest<HTMLElement>("[data-tag-add]");
      if (chosen) { add(chosen.dataset.tagAdd ?? ""); input.focus(); }
    });
  });

  // The live zone counts enters and leaves, so crossing its own children does not flicker; a drop lists the files' names.
  document.querySelectorAll<HTMLElement>(".mw-catalog [data-drop-live]").forEach((zone) => {
    let depth = 0;
    const list = zone.closest(".mw-catalog__section")?.querySelector("[data-drop-list]");
    const mark = (on: boolean) => zone.toggleAttribute("data-dropping", on);
    zone.addEventListener("dragenter", (event) => { event.preventDefault(); depth += 1; mark(true); });
    zone.addEventListener("dragover", (event) => event.preventDefault());
    zone.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) mark(false); });
    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      depth = 0;
      mark(false);
      const sample = list?.querySelector("[data-drop-sample]");
      for (const file of event.dataTransfer?.files ?? []) {
        const row = sample?.cloneNode(true) as HTMLElement | undefined;
        const text = row?.querySelector(":scope > span:nth-child(2)");
        if (!row || !text || !list) return;
        row.removeAttribute("data-drop-sample");
        row.querySelector("use")?.setAttribute("href", "#icon-file");
        text.replaceChildren(file.name, Object.assign(document.createElement("small"), { textContent: `${Math.max(1, Math.round(file.size / 1024))} KB` }));
        list.prepend(row);
      }
    });
  });
}
