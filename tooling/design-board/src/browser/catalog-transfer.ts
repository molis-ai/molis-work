/// <reference lib="dom" />
// 空间传递 on the board (batch 128-1): pick where things go, press something on the page, and the frame's own parts catch it
// through `molisCraft.transfer`. The board only stands in for the shell here: it changes the frame the way the product would
// (a new Shelf row, a tab opened behind, a material in the input) and names the part that catches. The feel sliders set the
// kernel's custom properties on this section, so the rest of the board keeps the product's values.
import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { catalogBrowserSay as say } from "./catalog-say.js";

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
