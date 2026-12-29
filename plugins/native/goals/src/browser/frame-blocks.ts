/** The blocks of a Goal frame: what each holds and how its body is read from the item's owner. */
import { WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import type { UiFrameBlockTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";

/** What a row of the page or the frame-asset service offers for a frame. */
export interface FrameAsset {
  readonly kind: string;
  readonly id: string;
  readonly title: string;
  readonly caption: string;
  readonly readingSurface?: string;
  readonly readingObject?: string;
  readonly reading?: FrameReading | null;
  /** The owner view the service read the asset from; one with a source is resolved again before it is added. */
  readonly source?: unknown;
  /** A drag from another document carries only a handle the service resolves. */
  readonly handle?: string;
}
export interface FrameReading { readonly reason?: string; readonly relation?: string; readonly next?: string; readonly status?: string }

/** The workbench's frame-asset service (apps/workbench plugin-frame/frame-assets). */
export interface FrameAssetService {
  list(signal?: AbortSignal): Promise<FrameAsset[]>;
  resolve(asset: FrameAsset, signal?: AbortSignal): Promise<FrameAsset | undefined>;
  drag(value: unknown, signal?: AbortSignal): Promise<FrameAsset | undefined>;
}

/** A block on a Goal's frame, as it is saved. */
export interface FrameBlock {
  readonly id: string;
  readonly kind: string;
  readonly itemId: string;
  readonly readingSurface?: string;
  readonly readingObject?: string;
  readonly title: string;
  readonly caption?: string;
  readonly reading?: FrameReading | null;
  x: number;
  y: number;
}
export interface Camera { x: number; y: number; z: number }
/** A Goal's frame: where it is looked at from, its blocks and the one opened. */
export interface Frame { camera: Camera; blocks: FrameBlock[]; expanded: string }
export type PluginTitleLookup = (surface: string) => string | undefined;

const FRAME_READING_ID = /^[a-zA-Z0-9._:@/-]{1,1000}$/;

export const kindLabel = (kind: string, pluginTitle?: PluginTitleLookup) =>
  kind === "artifact" ? globalThis.t.text("goals.frame-container-client.result") : pluginTitle?.(kind) || kind;

const liveAssetRow = (block: FrameBlock) => [...document.querySelectorAll<HTMLElement>("[data-frame-asset]")].find((row) => row.dataset.frameAsset === block.kind && row.dataset.frameAssetId === block.itemId);
const showBlockError = (body: HTMLElement, error: unknown) => {
  const status = document.createElement("p");
  status.className = "frame-block-status";
  molisWorkRequest.show(status, error, globalThis.t.text("goals.frame-container-client.could-not-open-item"));
  const retry = document.createElement("button");
  retry.type = "button";
  retry.dataset.frameBlockRetry = "";
  retry.textContent = globalThis.t.text("common.control.retry");
  body.replaceChildren(status, retry);
};
const readValue = (block: FrameBlock, row: HTMLElement | undefined, key: keyof FrameReading, attr: string) => block.reading?.[key] || row?.dataset[attr] || "";
const loadReadingBody = (body: HTMLElement, block: FrameBlock, row: HTMLElement | undefined, pluginTitle?: PluginTitleLookup) => {
  const article = document.createElement("article");
  article.className = "frame-reading";
  article.dataset.frameReading = block.kind;
  const reason = readValue(block, row, "reason", "frameReadingReason");
  const relation = readValue(block, row, "relation", "frameReadingRelation");
  const next = readValue(block, row, "next", "frameReadingNext");
  const status = readValue(block, row, "status", "frameReadingStatus");
  const copy = document.createElement("p");
  const parts: string[] = [];
  if (reason) parts.push(reason);
  if (relation) parts.push(globalThis.t.text("goals.frame-container-client.relates-relation", { relation }));
  if (next) parts.push(globalThis.t.text("goals.frame-container-client.next-next", { next }));
  if (status) parts.push(status);
  copy.textContent = parts.length ? parts.join(" ") : block.caption || kindLabel(block.kind, pluginTitle);
  if (copy.textContent) article.append(copy);
  body.replaceChildren(article);
};
/** A frame redraw replaces a block's article while its body is still being read; the new body joins the read already
 *  under way instead of asking the owner again. The share ends when the read settles, so a later open reads afresh. */
const pending = new WeakMap<ReadBlock, Map<string, Promise<string>>>();
const readOnce = (key: string, read: ReadBlock, target: UiFrameBlockTarget) => {
  let reads = pending.get(read);
  if (!reads) pending.set(read, reads = new Map());
  const running = reads.get(key);
  if (running) return running;
  const started = read(target).finally(() => reads.delete(key));
  reads.set(key, started);
  return started;
};
type ReadBlock = (target: UiFrameBlockTarget) => Promise<string>;
let nextLoad = 0;

/** Requests share one authorized read across redraws. Only the latest request may replace a live body. */
export const fillBody = async (
  article: HTMLElement | null, block: FrameBlock | undefined, readBlock: ReadBlock, force = false, pluginTitle?: PluginTitleLookup,
) => {
  const body = article?.querySelector<HTMLElement>("[data-frame-block-body]");
  if (!body || !block) return;
  const stamp = block.kind + ":" + block.itemId;
  if (!force && body.dataset.loaded === stamp) return;
  const token = String(++nextLoad);
  body.dataset.loadToken = token;
  delete body.dataset.loaded;
  const status = document.createElement("p");
  status.className = "frame-block-status";
  status.textContent = globalThis.t.text("goals.frame-container-client.opening");
  body.replaceChildren(status);
  try {
    const row = liveAssetRow(block);
    const surface = (block.readingSurface && WORK_SURFACE.test(block.readingSurface) ? block.readingSurface : "")
      || (row?.dataset.frameReadingSurface && WORK_SURFACE.test(row.dataset.frameReadingSurface) ? row.dataset.frameReadingSurface : "");
    const objectId = (block.readingObject && FRAME_READING_ID.test(block.readingObject) ? block.readingObject : "")
      || (row?.dataset.frameReadingObject && FRAME_READING_ID.test(row.dataset.frameReadingObject) ? row.dataset.frameReadingObject : "");
    const target: UiFrameBlockTarget | null = surface && objectId
      ? { kind: "stage", surface, objectId }
      : block.kind === "artifact" ? { kind: "artifact", version_uuid: block.itemId } : null;
    if (target) {
      const key = target.kind === "stage" ? "stage:" + target.surface + "/" + target.objectId : "artifact:" + target.version_uuid;
      const html = await readOnce(key, readBlock, target);
      if (!body.isConnected || body.dataset.loadToken !== token) return;
      const template = document.createElement("template");
      template.innerHTML = html.trim();
      const reading = template.content.querySelector("[data-frame-reading]");
      if (!reading) throw new Error(target.kind === "stage" ? globalThis.t.text("goals.frame-container-client.could-not-load-item")
        : globalThis.t.text("goals.frame-container-client.could-not-load-artifacts"));
      body.replaceChildren(reading);
    } else {
      loadReadingBody(body, block, row, pluginTitle);
    }
    body.dataset.loaded = stamp;
  } catch (error) {
    if (!body.isConnected || body.dataset.loadToken !== token) return;
    showBlockError(body, error);
  }
};

/** The article of one block on the frame. */
export const blockArticle = (block: FrameBlock, expanded: boolean, pluginTitle?: PluginTitleLookup) => {
  const article = document.createElement("article");
  article.className = "frame-block" + (expanded ? " is-expanded" : "");
  article.dataset.frameBlock = block.id;
  article.tabIndex = 0;
  article.setAttribute("aria-label", block.title);
  article.dataset.frameBlockKind = block.kind;
  article.style.transform = "translate(" + block.x + "px," + block.y + "px)";
  const handle = document.createElement("header");
  handle.className = "frame-block-handle";
  handle.dataset.frameBlockHandle = "";
  const title = document.createElement("strong");
  title.textContent = block.title;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "frame-block-close";
  close.dataset.frameBlockClose = "";
  close.setAttribute("aria-label", globalThis.t.text("goals.frame-container-client.collapse-card"));
  close.innerHTML = svgIcon("x");
  handle.append(title, close);
  const caption = document.createElement("p");
  caption.textContent = block.caption || "";
  const stamp = document.createElement("span");
  stamp.className = "frame-block-kind";
  stamp.textContent = kindLabel(block.kind, pluginTitle);
  const body = document.createElement("div");
  body.className = "frame-block-body";
  body.dataset.frameBlockBody = "";
  article.append(caption, handle, stamp, body);
  return article;
};

const pinnedTab = (tab: string, current: string, label: string) => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "container-tab is-pinned";
  button.dataset.containerTab = tab;
  if (current === tab) button.setAttribute("aria-current", "page");
  const text = document.createElement("span");
  text.textContent = label;
  button.append(text);
  return button;
};
/** The container tabs: the three board views, then one tab for each open Goal frame. */
export const containerTabs = (board: string, goal: string, openIds: readonly string[], goalTitle: (goalId: string) => string) => {
  const fragment = document.createDocumentFragment();
  const current = goal ? "" : board;
  fragment.append(pinnedTab("list", current, globalThis.t.text("goals.frame-container-client.list")),
    pinnedTab("canvas", current, globalThis.t.text("goals.frame-container-client.goal-canvas")),
    pinnedTab("kanban", current, globalThis.t.text("goals.frame-container-client.board")));
  openIds.forEach((goalId) => {
    const tab = document.createElement("div");
    tab.className = "container-tab";
    tab.dataset.containerTab = goalId;
    tab.dataset.frameTab = goalId;
    tab.setAttribute("role", "tab");
    tab.title = goalTitle(goalId);
    if (goal === goalId) tab.setAttribute("aria-current", "page");
    const label = document.createElement("span");
    label.textContent = tab.title;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "container-tab-close";
    close.dataset.containerTabClose = goalId;
    close.setAttribute("aria-label", globalThis.t.text("goals.frame-container-client.close-frame-title", { title: tab.title }));
    close.title = globalThis.t.text("common.control.close");
    close.innerHTML = svgIcon("x");
    tab.append(label, close);
    fragment.append(tab);
  });
  return fragment;
};

/** The asset a click or drag on a page row offers, when the row is one a frame can hold. */
export const readAsset = (target: Element | null): FrameAsset | null => {
  if (!target) return null;
  if (target.closest("[data-tree-toggle], [data-container-tabs], [data-frame-block]")) return null;
  const row = target.closest<HTMLElement>("[data-frame-asset]");
  if (!row) return null;
  const d = row.dataset;
  const readingSurface = WORK_SURFACE.test(d.frameReadingSurface || "") ? d.frameReadingSurface! : "";
  const readingObject = FRAME_READING_ID.test(d.frameReadingObject || "") ? d.frameReadingObject! : "";
  return {
    kind: d.frameAsset || "",
    id: d.frameAssetId || "",
    title: d.frameAssetTitle || row.querySelector("strong")?.textContent || "",
    caption: d.frameAssetCaption || "",
    readingSurface,
    readingObject,
    reading: { reason: d.frameReadingReason || "", relation: d.frameReadingRelation || "", next: d.frameReadingNext || "", status: d.frameReadingStatus || "" },
  };
};
/** The asset a drop carries from another document, when it carries one. */
export const readTransfer = (event: DragEvent): FrameAsset | null => {
  try {
    const raw = event.dataTransfer?.getData("application/x-molis-work-asset");
    return raw ? JSON.parse(raw) as FrameAsset : null;
  } catch { return null; }
};
