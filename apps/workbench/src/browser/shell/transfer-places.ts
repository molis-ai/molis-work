import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import type { UiTransferAnchor, UiTransferBox } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import type { TransferFrame } from "../plugin-frame/transfer.js";
import { boxInFrame } from "./transfer-check.js";

/** Where a transfer lands: an element of the page (it catches it), or a box inside a frame (the frame catches it, `arrive`). */
export interface TransferPlace {
  readonly element?: Element;
  readonly box?: UiTransferBox;
  readonly arrive?: () => void;
}

/** On screen now: drawn, not hidden or folded away into the bar's 「更多」, and at least partly in the window. */
export function shown(element: Element | null | undefined): element is HTMLElement {
  if (!element?.isConnected || element.closest("[hidden], [data-tucked], [inert]")) return false;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
}

const first = (...candidates: Array<() => Element | null | undefined>) => {
  for (const candidate of candidates) {
    const element = candidate();
    if (shown(element)) return element;
  }
  return null;
};
const one = (selector: string) => () => document.querySelector(selector);
const each = (selector: string) => [...document.querySelectorAll(selector)].find(shown);
const quoted = (value: string) => `"${CSS.escape(value)}"`;

/** The bottom bar's places (docs/design/whole-product): the person's circle, the space's, the plugins', the input and its status. */
const composer = () => first(one("[data-assistant-context-strip]"), one("[data-assistant-composer] .mw-composer__box"), one("[data-assistant-composer]"));
const launcher = () => first(one('[data-bar-menu="plugins"]'), () => each("[data-tab-add]"));
const switcher = () => first(one('[data-bar-menu="projects"]'));

/**
 * A view of the right column (decision 101): its block when it is open (caught at its title), else its tool in the bar, else the
 * bar's 「更多」 the tool is folded into (on a phone every tool is).
 */
function side(key: string | undefined, folded = true) {
  const block = key ? document.querySelector(`[data-side-panel] [data-side-block=${quoted(key)}]`) : null;
  return first(
    () => block?.querySelector(".mw-side-block__title") ?? block,
    () => key ? document.querySelector(`[data-side-tools] [data-side-tool=${quoted(key)}]`) : null,
    folded ? one("[data-side-tools] [data-side-more]") : () => null,
  );
}
const sideKeyOf = (plugin: string) => document.querySelector<HTMLElement>(`[data-side-tools] [data-side-plugin^=${quoted(plugin + "/")}]`)?.dataset.sideTool;

/** A tab's ear on a strip, else `全部标签 N` when the strip folded it, else the strip's `＋`. */
function tab(match: (ear: HTMLElement) => boolean) {
  const ears = [...document.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].filter(match);
  return first(() => ears.reverse().find(shown), () => each("[data-tab-all]"), () => each("[data-tab-add]"));
}

/** A plugin's or pure-platform surface's page on screen (a pane or a block of the right column), the newest first. */
const surfaceSelector = (plugin: string) =>
  `[data-work-surface][data-plugin-owner=${quoted(plugin)}], [data-work-surface=${quoted(plugin)}]`;
const surfaceOf = (plugin: string) => [...document.querySelectorAll<HTMLElement>(surfaceSelector(plugin))].reverse().find(shown);

/** Whether a plugin has a page in front of the person, and failing that a tab of its own on a strip (for what nobody pressed: it never borrows the launcher). */
export const inFront = (plugin: string) => Boolean(surfaceOf(plugin));
export const hasPlace = (plugin: string) => inFront(plugin) || [...document.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].some((ear) => (ear.dataset.plugin === plugin || ear.dataset.tabOwner === plugin) && shown(ear));

/** A plugin's name as its own page or tab says it here. */
export const nameOf = (plugin: string) => {
  const fromSurface = surfaceOf(plugin)?.dataset.workSurfaceLabel
    ?? document.querySelector<HTMLElement>(surfaceSelector(plugin))?.dataset.workSurfaceLabel;
  if (fromSurface) return fromSurface;
  const tabs = [...document.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].filter(
    (ear) => ear.dataset.plugin === plugin || ear.dataset.tabOwner === plugin,
  );
  const ear = tabs.find((one) => one.dataset.tabKind === "plugin") ?? tabs[0];
  return ear?.querySelector<HTMLElement>(".tab-item-name")?.textContent?.trim() || ear?.getAttribute("title")?.trim() || "";
};

/**
 * Where `anchor` is on screen now (specs/spatial-transfer §5.2), falling back through what is visible: an open list, its folded
 * tool, the tab, the `＋`. `origin` is the frame that asked, whose own registered places come first. Null when the page has
 * nowhere to show it (then nothing flies).
 */
export async function placeOf(anchor: UiTransferAnchor, frames: ReadonlySet<TransferFrame>, origin?: TransferFrame): Promise<TransferPlace | null> {
  const at = (element: Element | null | undefined): TransferPlace | null => element ? { element } : null;
  const inFrame = async (frame: TransferFrame, id: string): Promise<TransferPlace | null> => {
    const box = boxInFrame(await frame.anchor(id), frame.frame);
    return box ? { box, arrive: () => frame.landed(id) } : null;
  };
  switch (anchor.kind) {
    case "shelf": return at(side(sideKeyOf(PLATFORM_RECEIVE_STATION)));
    case "side-panel": {
      const key = anchor.tab ?? (anchor.plugin_key ? sideKeyOf(anchor.plugin_key) : undefined);
      return at(key ? side(key) : first(() => each("[data-side-panel] .mw-side-block__title"), one("[data-side-tools] [data-side-more]")));
    }
    // The open matter's contents, else the space's circle, where its matters are switched (never the folded tools: the matter's
    // view is offered only while one is open).
    case "work-item": return at(first(() => side("item-contents", false), switcher));
    case "assistant-composer": return at(composer());
    case "attention-stack": return at(first(one('[data-assistant-block="attention"]'), one("[data-work-state]"), composer));
    case "background-tasks": return at(first(one("[data-work-state]"), composer));
    case "project-switcher": return at(switcher());
    case "plugin-launcher": return at(launcher());
    case "settings-entry": return at(first(one("[data-bar-you]"), switcher));
    case "tab-strip": return at(tab((ear) => anchor.tab_id ? ear.dataset.tabId === anchor.tab_id : !anchor.surface || ear.dataset.plugin === anchor.surface || ear.dataset.tabOwner === anchor.surface));
    // A place a page registered is the page's own: only the frame that asks can name it.
    case "anchor": return origin ? inFrame(origin, anchor.id) : null;
    case "plugin": {
      if (anchor.anchor_id) {
        for (const frame of [...frames].filter((one) => one.pluginId === anchor.plugin_id && one.visible())) {
          const precise = await inFrame(frame, anchor.anchor_id);
          if (precise) return precise;
        }
      }
      const page = surfaceOf(anchor.plugin_id);
      const paneTab = page?.dataset.paneTab;
      const ear = paneTab ? document.querySelector(`.tab-item[data-tab-id=${quoted(paneTab)}]`) : null;
      if (page) {
        const title = page.closest("[data-side-block]")?.querySelector(".mw-side-block__title");
        if (shown(ear) || shown(title)) return at(shown(ear) ? ear : title);
        // A pane with no ear on screen: the top of its page, where the pane itself shows what came.
        const box = page.getBoundingClientRect();
        return { box: { x: box.left + box.width / 2 - 60, y: box.top + 12, width: 120, height: 32 }, arrive: () => undefined };
      }
      return at(first(
        () => [...document.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")].reverse().find((one) => one.dataset.plugin === anchor.plugin_id && shown(one)),
        () => side(sideKeyOf(anchor.plugin_id)),
        launcher,
      ));
    }
  }
}
