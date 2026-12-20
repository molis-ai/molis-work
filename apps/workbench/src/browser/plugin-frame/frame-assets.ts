import { WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { UiFrameBlock, UiStageProjection, UiPageData, UiFrameAssetConsumer, UiFrameAssetReference, UiFrameBlockTarget, UiSerializedFrameAsset } from "@molis-ai/molis-work-contracts/platform/ui";
import { framePage } from "./document.js";
import { frameLayout } from "./over-frame.js";
import { readFrameAssetsPage, readFrameData, validStageInput } from "./view.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

export interface FrameAsset {
  kind: string; id: string; title: string; caption: string; readingSurface: string; readingObject: string;
  reading: { reason: string; relation: string; next: string; status: string };
  reference: UiFrameAssetReference;
  source: HTMLElement;
}
type DragSource = { root: HTMLElement; current(reference: UiFrameAssetReference): boolean };
const sources = new Map<string, DragSource>();
const route = (path: string) => (document.body.dataset.routePrefix ?? "") + path;
const key = (ref: UiFrameAssetReference) => ref.kind + "\0" + ref.id;
const FRAME_ASSET_KIND = /^[a-z][a-z0-9-]{0,100}$/;
const FRAME_READING_ID = /^[a-zA-Z0-9._:@/-]{1,1000}$/;
// R8: caps sequential frame-asset page fetches per producer so a buggy or malicious producer emitting
// unbounded unique `next_input` cursors cannot stall or flood the shell.
const MAX_FRAME_ASSET_PAGES = 20;
const reference = (value: unknown): value is UiFrameAssetReference => Boolean(value && typeof value === "object"
  && "kind" in value && typeof value.kind === "string" && value.kind.length <= 100
  && "id" in value && typeof value.id === "string" && value.id.length > 0 && value.id.length <= 1000);

/** Allow only display fields of declared items to cross to a different page. */
function assetItem(item: Omit<UiSerializedFrameAsset, "sourceId">, source: HTMLElement): FrameAsset[] {
  if (!item || !reference(item.reference) || item.reference.id !== item.id || typeof item.kind !== "string" || !FRAME_ASSET_KIND.test(item.kind)) return [];
  const text = (value: unknown) => typeof value === "string" ? value : "";
  const { reason, relation, next, status } = item.reading ?? {};
  const readingSurface = text(item.readingSurface), readingObject = text(item.readingObject);
  return [{ kind: item.kind, id: item.id, title: text(item.title), caption: text(item.caption), source,
    reference: { kind: item.reference.kind, id: item.id },
    readingSurface: WORK_SURFACE.test(readingSurface) ? readingSurface : "",
    readingObject: FRAME_READING_ID.test(readingObject) ? readingObject : "",
    reading: { reason: text(reason), relation: text(relation), next: text(next), status: text(status) } }];
}

/** The picker opens a temporary page for the declared producer even when its frame has never been mounted. */
async function* load(root: HTMLElement, signal?: AbortSignal, consumerPageId?: string, scope?: FrameScope): AsyncGenerator<FrameAsset> {
  let input: UiPageData["request"] = framePage(root)?.assets;
  if (!root.isConnected || !root.dataset.pluginProducer || !input) throw new Error("View unavailable");
  const producer = root.dataset.pluginProducer;
  const grant = await molisWorkRequest<{ page_id: string }>(route("/api/host/plugin-pages"), { scope, signal, body: {
    plugin_id: root.dataset.pluginOwner, producer,
    mount: { contribution_id: root.dataset.pluginContribution, surface: root.dataset.pluginSurface, target_slot_id: root.dataset.pluginSlot },
  } });
  try {
    let pages = 0;
    const seen = new Set<string>([JSON.stringify(Object.entries(input).sort())]);
    do {
      const assets: UiStageProjection["frame_assets"] = consumerPageId
        ? await readFrameAssetsPage(root, route, grant.page_id, consumerPageId, scope, { input, signal })
        : ((await readFrameData(root, route, grant.page_id, scope, { input, signal })).data as UiStageProjection | undefined)?.frame_assets;
      if (root.dataset.pluginProducer !== producer) throw new Error("View unavailable");
      if (!assets || !Array.isArray(assets.items)) return;
      for (const item of assets.items) yield* assetItem(item, root);
      input = assets.next_input;
      if (input !== undefined) {
        if (++pages >= MAX_FRAME_ASSET_PAGES) break;
        if (!validStageInput(input)) throw new Error("View unavailable");
        const cursorKey = JSON.stringify(Object.entries(input).sort());
        if (seen.has(cursorKey)) throw new Error("View unavailable");
        seen.add(cursorKey);
      }
    } while (input);
  } finally {
    void molisWorkRequest(route("/api/host/plugin-pages/" + encodeURIComponent(grant.page_id)), { method: "DELETE", body: {}, keepalive: true }).catch(() => { /* Leaving the document revokes its temporary page too. */ });
  }
}

export const frameAssets = {
  async list(signal?: AbortSignal, consumerPageId?: string, scope?: FrameScope): Promise<FrameAsset[]> {
    const items = new Map<string, FrameAsset>();
    for (const root of document.querySelectorAll<HTMLElement>("[data-plugin-producer]:not([data-pane-clone])")) {
      if (!framePage(root)?.assets) continue;
      try {
        const owned: FrameAsset[] = [];
        for await (const asset of load(root, signal, consumerPageId, scope)) owned.push(asset);
        for (const asset of owned) items.set(key(asset.reference), asset);
      } catch (error) {
        if (signal?.aborted) throw error;
        /* Withdrawn, unauthorized (403) or unreadable owners contribute no candidates, including their old payload. */
      }
    }
    return [...items.values()];
  },
  async resolve(asset: FrameAsset, signal?: AbortSignal, consumerPageId?: string, scope?: FrameScope): Promise<FrameAsset | undefined> {
    for await (const current of load(asset.source, signal, consumerPageId, scope)) if (key(current.reference) === key(asset.reference)) return current;
  },
  async localDrag(value: { handle: string; reference: UiFrameAssetReference }, signal?: AbortSignal, consumerPageId?: string, scope?: FrameScope): Promise<FrameAsset | undefined> {
    const source = sources.get(value.handle);
    if (!source?.current(value.reference)) return;
    for await (const asset of load(source.root, signal, consumerPageId, scope)) if (key(asset.reference) === key(value.reference)) return source.current(value.reference) ? asset : undefined;
  },
  async drag(value: unknown, signal?: AbortSignal, consumerPageId?: string, scope?: FrameScope): Promise<FrameAsset | undefined> {
    if (!value || typeof value !== "object" || !("handle" in value) || typeof value.handle !== "string"
      || !("reference" in value) || !reference(value.reference)) return;
    return frameAssets.localDrag({ handle: value.handle, reference: value.reference }, signal, consumerPageId, scope);
  },
};

/** Each visible producer has one short drag handle; it is neither a page credential nor write authority. */
export function pageFrameAssets(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement) {
  const producer = root.dataset.pluginProducer;
  let handle = "";
  let rows = new Map<string, FrameAsset>();
  const controls = new Map<string, HTMLElement>();
  const clear = () => { sources.delete(handle); handle = ""; for (const node of controls.values()) node.remove(); controls.clear(); };
  // Whether the page around this document is shown comes with the scope (its parent says so); only this frame is measured here.
  const visible = () => scope.alive && scope.visible && root.isConnected && !frame.hidden && frame.checkVisibility({ visibilityProperty: true });
  const current = () => visible() && producer === root.dataset.pluginProducer;
  const publish = () => port.postMessage({ type: "frame-asset-source", handle } satisfies FrameDown);
  const renew = () => {
    if (handle && current()) return;
    clear();
    if (producer && current() && rows.size) {
      handle = crypto.randomUUID(); const active = handle;
      sources.set(active, { root, current: ref => handle === active && current() && rows.has(key(ref)) });
    }
    publish();
  };
  const project = (page: UiPageData) => {
    if (page.object || !framePage(root)?.assets) return;
    const assets = (page.data as UiStageProjection | undefined)?.frame_assets;
    clear();
    rows = new Map();
    if (Array.isArray(assets?.items)) {
      for (const item of assets.items) for (const asset of assetItem(item, root)) rows.set(key(asset.reference), asset);
    }
    renew();
  };
  scope.observe(new MutationObserver(renew), root, { attributes: true, attributeFilter: ["data-plugin-producer"] });
  scope.observe(new MutationObserver(renew), frame, { attributes: true, attributeFilter: ["hidden"] });
  scope.whenVisible(() => { renew(); return () => { clear(); publish(); }; });
  scope.own(clear);
  const layout = (message: Extract<FrameUp, { type: "frame-asset-layout" }>) => {
    // The first empty layout asks for the current handle after the child's listeners are ready.
    if (message.handle === "") { publish(); return; }
    if (message.handle !== handle || !current() || !Array.isArray(message.slots) || message.slots.length > rows.size) return;
    const kept = new Set<string>(), owner = frame.getBoundingClientRect(), bounds = root.getBoundingClientRect();
    for (const slot of message.slots) {
      if (!slot || !reference(slot.reference)) continue;
      const id = key(slot.reference), asset = rows.get(id), box = slot.box;
      if (!asset || kept.has(id) || !box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)
        // R8: allow touch-friendly 44px drag slots up to 64px while rejecting oversized overlays over the iframe.
        || box.width < 20 || box.height < 20 || box.width > 64 || box.height > 64 || box.x < 0 || box.y < 0
        || box.x + box.width > owner.width || box.y + box.height > owner.height) continue;
      kept.add(id);
      let node = controls.get(id);
      if (!node) {
        node = document.createElement("span"); node.dataset.hostFrameDrag = asset.reference.id; node.draggable = true;
        node.title = asset.title; node.setAttribute("aria-label", asset.title); node.textContent = "⠿";
        node.style.cssText = "position:absolute;display:grid;place-items:center;width:20px;height:20px;z-index:1;cursor:grab;user-select:none;border-radius:4px;background:var(--surface);color:var(--muted);font-size:18px;line-height:1;pointer-events:auto";
        const active = handle, ref = asset.reference;
        node.addEventListener("dragstart", event => {
          if (!event.isTrusted || handle !== active || !current() || !event.dataTransfer) { event.preventDefault(); return; }
          event.dataTransfer.setData("application/x-molis-work-asset", JSON.stringify({ handle: active, reference: ref }));
          event.dataTransfer.effectAllowed = "copy";
        });
        node.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); });
        root.append(node); controls.set(id, node);
      }
      Object.assign(node.style, { left: owner.left - bounds.left + box.x + (box.width - 20) / 2 + "px", top: owner.top - bounds.top + box.y + (box.height - 20) / 2 + "px" });
    }
    for (const [id, node] of controls) if (!kept.has(id)) { node.remove(); controls.delete(id); }
  };
  return { layout, project };
}

/** A child proposes only small empty slots. The Host owns their references, labels and native dragstart. */
export function childFrameAssets(port: MessagePort, scope: FrameScope, root: HTMLElement): void {
  let handle = "", last = "";
  let targets: HTMLElement[] = [];
  const schedule = frameLayout(scope, { get size() { return targets.length; } }, {
    anchors: () => targets,
    measure() {
      const slots = targets.flatMap(slot => {
        if (!slot.isConnected) return [];
        const row = slot.closest<HTMLElement>("[data-frame-asset][data-frame-subject-kind]"); if (!row) return [];
        const rect = slot.getBoundingClientRect(), hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const shown = !document.body.hidden && slot.checkVisibility() && Boolean(hit && slot.contains(hit));
        return [{ reference: { kind: row.dataset.frameSubjectKind!, id: row.dataset.frameAssetId! }, box: shown ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null }];
      });
      const value = JSON.stringify({ handle, slots });
      if (last !== value) { last = value; port.postMessage({ type: "frame-asset-layout", handle, slots } satisfies FrameUp); }
    },
  });
  scope.listen(port, "message", event => {
    const message = (event as MessageEvent<FrameDown>).data;
    if (message.type === "frame-asset-source" && message.handle !== handle) { handle = message.handle; last = ""; schedule(); }
  });
  scope.whenVisible(() => {
    const collect = () => {
      targets = [...root.querySelectorAll<HTMLElement>("[data-frame-drag-slot]")];
      schedule();
    };
    const observer = new MutationObserver(collect);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-frame-drag-slot"] });
    last = "";
    collect();
    return () => { observer.disconnect(); targets = []; schedule(); handle = ""; last = ""; };
  });
}

type FrameAssetsConsumerMessage = Extract<FrameUp, { type: "frame-assets-list" | "frame-assets-resolve" | "frame-assets-drag" | "frame-assets-read-block" | "frame-assets-cancel" }>;

/** Trusted parent consumer bridge for container frames (picker, cross-pane drag resolution, inert block preview). */
export function pageFrameAssetsConsumer(
  port: MessagePort,
  scope: FrameScope,
  pageId: string,
  routePrefix: (path: string) => string,
  visible: () => boolean,
) {
  const tokenToElement = new Map<string, HTMLElement>();
  const elementToToken = new WeakMap<HTMLElement, string>();
  const active = new Map<number, AbortController>();
  const tokenOf = (element: HTMLElement): string => {
    let token = elementToToken.get(element);
    if (!token) {
      token = crypto.randomUUID();
      elementToToken.set(element, token);
      tokenToElement.set(token, element);
    }
    return token;
  };
  const serialize = (asset: FrameAsset): UiSerializedFrameAsset => ({
    kind: asset.kind,
    id: asset.id,
    title: asset.title,
    caption: asset.caption,
    readingSurface: asset.readingSurface,
    readingObject: asset.readingObject,
    reading: asset.reading,
    reference: asset.reference,
    sourceId: tokenOf(asset.source),
  });
  const cancelAll = () => {
    for (const controller of active.values()) controller.abort();
    active.clear();
    tokenToElement.clear();
  };
  scope.own(cancelAll);
  return async (message: FrameAssetsConsumerMessage): Promise<void> => {
    const id = message.id;
    if (!Number.isSafeInteger(id) || id <= 0) return;
    if (message.type === "frame-assets-cancel") {
      active.get(id)?.abort();
      active.delete(id);
      return;
    }
    if (active.has(id)) return;
    const controller = new AbortController();
    active.set(id, controller);
    const signal = AbortSignal.any([scope.signal, controller.signal]);
    const send = (payload: Omit<Extract<FrameDown, { type: "frame-assets-result" }>, "type" | "id">) => {
      if (scope.alive && !controller.signal.aborted) port.postMessage({ type: "frame-assets-result", id, ...payload } satisfies FrameDown);
    };
    try {
      if (!visible()) throw new Error("View hidden");
      await molisWorkRequest(routePrefix("/api/host/plugin-page-check"), {
        body: {}, scope, signal, headers: { "x-molis-plugin-page": pageId },
      });
      scope.assertCurrent(signal);
      if (message.type === "frame-assets-list") {
        const assets = await frameAssets.list(signal, pageId, scope);
        scope.assertCurrent(signal);
        send({ assets: assets.map(serialize) });
      } else if (message.type === "frame-assets-resolve") {
        const source = typeof message.sourceId === "string" ? tokenToElement.get(message.sourceId) : undefined;
        if (!source || !reference(message.reference)) { send({ asset: null }); return; }
        const resolved = await frameAssets.resolve({
          kind: "", id: message.reference.id, title: "", caption: "", readingSurface: "", readingObject: "",
          reading: { reason: "", relation: "", next: "", status: "" }, reference: message.reference, source,
        }, signal, pageId, scope);
        scope.assertCurrent(signal);
        send({ asset: resolved ? serialize(resolved) : null });
      } else if (message.type === "frame-assets-drag") {
        const resolved = await frameAssets.drag(message.value, signal, pageId, scope);
        scope.assertCurrent(signal);
        send({ asset: resolved ? serialize(resolved) : null });
      } else if (message.type === "frame-assets-read-block") {
        const target = message.target;
        if (!target || typeof target !== "object") throw new Error("Invalid block target");
        let block: UiFrameBlock;
        if (target.kind === "stage") {
          if (!WORK_SURFACE.test(target.surface) || !FRAME_READING_ID.test(target.objectId)) throw new Error("Invalid block target");
          block = await molisWorkRequest<UiFrameBlock>(
            routePrefix("/api/stage/" + encodeURIComponent(target.surface) + "/objects/" + encodeURIComponent(target.objectId) + "?surface=frame-block"),
            { headers: { "x-molis-plugin-page": pageId }, scope, signal },
          );
        } else if (target.kind === "artifact") {
          if (!isUuid(target.version_uuid)) throw new Error("Invalid block target");
          block = await molisWorkRequest<UiFrameBlock>(
            routePrefix("/artifacts/versions/" + target.version_uuid),
            { headers: { "x-molis-work-fragment": "frame-block", "x-molis-plugin-page": pageId }, scope, signal },
          );
        } else {
          throw new Error("Invalid block target");
        }
        scope.assertCurrent(signal);
        send({ block });
      }
    } catch (error) {
      if (scope.alive && !controller.signal.aborted) {
        send({ error: error instanceof Error ? error.message : "Frame asset operation failed" });
      }
    } finally {
      if (active.get(id) === controller) active.delete(id);
    }
  };
}

export function childFrameAssetsConsumer(port: MessagePort, scope: FrameScope): UiFrameAssetConsumer {
  let seq = 0;
  type Answer = Extract<FrameDown, { type: "frame-assets-result" }>;
  const pending = new Map<number, { resolve(answer: Answer): void; reject(error: Error): void; cleanup(): void }>();
  scope.own(() => {
    for (const entry of [...pending.values()]) {
      entry.cleanup();
      entry.reject(new DOMException("View closed", "AbortError"));
    }
    pending.clear();
  });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "frame-assets-result") return;
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    entry.cleanup();
    if (event.data.error !== undefined) entry.reject(new Error(event.data.error));
    else entry.resolve(event.data);
  });
  const call = (build: (id: number) => FrameAssetsConsumerMessage, signal?: AbortSignal) => new Promise<Answer>((resolve, reject) => {
    if (!scope.alive) { reject(new DOMException("View closed", "AbortError")); return; }
    if (signal?.aborted) { reject(signal.reason || new DOMException("Aborted", "AbortError")); return; }
    const id = ++seq;
    const onAbort = () => {
      if (!pending.delete(id)) return;
      port.postMessage({ type: "frame-assets-cancel", id } satisfies FrameUp);
      reject(signal?.reason || new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    pending.set(id, { resolve, reject, cleanup });
    signal?.addEventListener("abort", onAbort, { once: true });
    port.postMessage(build(id));
  });
  return {
    list: async (signal) => (await call(id => ({ type: "frame-assets-list", id }), signal)).assets ?? [],
    resolve: async (asset, signal) => {
      if (!asset.sourceId) return undefined;
      return (await call(id => ({ type: "frame-assets-resolve", id, sourceId: asset.sourceId!, reference: asset.reference }), signal)).asset ?? undefined;
    },
    drag: async (value, signal) => (await call(id => ({ type: "frame-assets-drag", id, value }), signal)).asset ?? undefined,
    readBlock: async (target: UiFrameBlockTarget, signal?: AbortSignal) => {
      const { block } = await call(id => ({ type: "frame-assets-read-block", id, target }), signal);
      if (!block || block.kind !== target.kind) throw new Error("Missing frame reading");
      return block;
    },
  };
}
