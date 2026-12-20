import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { homeButton, isPlacementControl, renderPositionGroup, type HomeControl } from "./project-home-render.js";
import { reconcileSurfaceRows } from "./project-home-rows.js";
import { mountDiscussionObjects } from "./project-position-discussion.js";
import { createPositionPeek } from "./project-position-peek.js";
import { createPositionCorrections } from "./project-position-corrections.js";
import { positionMenuKey } from "./project-position-menu.js";

export type PositionView = {
  paint(data: SurfaceHomeDisplay, index?: number): void; clear(): void; destroy(): void; expanded(): boolean; suspend(): void;
  recovery(): ReturnType<ReturnType<typeof createPositionCorrections>["recovery"]>; update(): Promise<void>;
};
type PositionOptions = { source(): Record<string, unknown>; group?: number; batched?: boolean; defaults?: boolean; headerOnly?: boolean; visibilityRoot?: HTMLElement; onPaint?(): void; onNavigate?(): void };
export type ReadPosition = <Result>(body: Record<string, unknown>, signal: AbortSignal) => Promise<Result>;
export type PositionMount = (root: HTMLElement, read: ReadPosition, options: PositionOptions) => PositionView;
export interface PositionHost {
  navigationFrom(source: HTMLElement): (result: unknown) => boolean;
  changed(): void;
  receipt(message: string): void;
}

/** `shown`: whether the page holding the positions is shown, as its own lifetime says, so nothing here reads the page around it. */
export function createPositionViews(host: PositionHost & { shown(): boolean }) {
  const visible = (root: HTMLElement) => root.isConnected && !root.closest("[hidden]") && host.shown();
  const mounts = new Set<ReturnType<typeof mount>>();
  const discussionObjects = new Map<HTMLElement, ReturnType<typeof mountDiscussionObjects>>();
  function mount(root: HTMLElement, read: ReadPosition, options: PositionOptions) {
    const { source, group = 0 } = options, doc = root.ownerDocument;
    const onShow = () => root.isConnected && visible(options.visibilityRoot ?? root);
    const markup = new WeakMap<Element, string>(), controls = new Map<string, HomeControl>();
    let reading: AbortController | undefined, clicking: AbortController | undefined, data: SurfaceHomeDisplay | undefined;
    let expanded = false, dirty = true, destroyed = false;
    const peek = createPositionPeek(root, read, host, { source, expanded: () => expanded, visible: () => visible(root),
      displayed: () => data, lookup: key => controls.get(key), navigate: open });
    const corrections = createPositionCorrections(root, { defaults: options.defaults, headerOnly: options.headerOnly,
      send: (correct, signal) => read({ ...source(), correct, ...(expanded ? { expanded: true } : {}) }, signal), changed: host.changed, note: host.receipt });
    const suspend = () => { peek.scrub(); corrections.suspend(); };
    const clearStateNodes = () => {
      root.querySelector("[data-home-position-loading]")?.remove();
      root.querySelector("[data-home-position-error]")?.remove();
    };
    const paintLoading = () => {
      if (data || root.querySelector("[data-home-position-error]")) return;
      if (root.querySelector("[data-home-position-loading]")) return;
      const note = doc.createElement("p");
      note.className = "mw-loading";
      note.dataset.homePositionLoading = "";
      note.setAttribute("role", "status");
      note.textContent = uiText.text("workbench.assistant-tabs.loading");
      root.replaceChildren(note);
    };
    const paintError = (error: unknown) => {
      clearStateNodes();
      const box = doc.createElement("div");
      box.className = "mw-empty mw-empty--error";
      box.dataset.homePositionError = "";
      box.setAttribute("role", "alert");
      const msg = doc.createElement("p");
      const retry = () => void update(true);
      molisWorkRequest.show(msg, error, uiText.text("workbench.position.could-not-read"), { retry });
      box.append(msg);
      if (!stepOf(error)) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "mw-btn mw-btn--secondary mw-btn--sm";
        btn.dataset.homePositionRetry = "";
        btn.textContent = uiText.text("common.control.retry");
        box.append(btn);
      }
      if (data) root.prepend(box);
      else root.replaceChildren(box);
    };
    const paint = (value: SurfaceHomeDisplay, index = group) => {
      peek.scrub();
      clearStateNodes();
      data = value; controls.clear();
      const { html, overflow } = renderPositionGroup(value, index, controls, undefined, corrections.rendering(value));
      reconcileSurfaceRows(root, html + (overflow ? homeButton("expand", uiText.text("workbench.position.more", { count: overflow })) : ""), markup);
      corrections.afterPaint();
      options.onPaint?.();
      void peek.refresh();
    };
    const clear = () => {
      reading?.abort(); clicking?.abort(); reading = clicking = undefined;
      controls.clear(); data = undefined; corrections.clear(); root.replaceChildren(); dirty = true; peek.close();
    };
    const update = async (force = true) => {
      if (destroyed || !onShow() || (!force && (!dirty || reading))) return;
      reading?.abort(); peek.scrub();
      const task = reading = new AbortController();
      if (!data) paintLoading();
      try {
        const recovery = corrections.recovery();
        const value = await read<SurfaceHomeDisplay>({ ...source(), ...(expanded ? { expanded: true } : {}), ...(recovery ? { recovery } : {}) }, task.signal);
        if (task.signal.aborted || reading !== task || !onShow()) return;
        const expand = root.querySelector<HTMLElement>('[data-home-control="expand"]');
        const following = expand === doc.activeElement ? root.querySelectorAll("[data-home-row]").length : -1;
        paint(value); dirty = false;
        if (following >= 0 && doc.activeElement === doc.body) root.querySelectorAll("[data-home-row]")[following]?.querySelector<HTMLElement>("button,summary")?.focus();
      } catch (error) {
        if (task.signal.aborted || reading !== task) return;
        dirty = true;
        paintError(error);
      } finally { if (reading === task) reading = undefined; }
    };
    async function open(click: HomeControl, focus: HTMLElement) {
      if (clicking || !visible(root)) return;
      const task = clicking = new AbortController(), navigate = host.navigationFrom(root);
      focus.setAttribute("aria-busy", "true");
      try {
        const result = await read({ ...source(), click, ...(expanded ? { expanded: true } : {}) }, task.signal);
        if (task.signal.aborted || clicking !== task || !visible(root)) return;
        if (navigate(result)) { peek.close(false); options.onNavigate?.(); }
      } catch {
        if (!task.signal.aborted && clicking === task) await update();
      } finally { focus.removeAttribute("aria-busy"); if (clicking === task) clicking = undefined; }
    }
    const onClick = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-home-position-retry]") && root.contains(target)) {
        void update(true);
        return;
      }
      const hit = target?.closest<HTMLElement>("[data-home-control],[data-presentation-action],.mw-presentation__row-title[aria-haspopup]");
      if (!hit || !root.contains(hit)) return;
      const key = hit.dataset.homeControl ?? hit.dataset.presentationAction ?? hit.closest<HTMLElement>("[data-home-row-peek]")?.dataset.homeRowPeek;
      if (!key) return;
      if (corrections.handle(key, hit, event)) return;
      const menu = hit.closest("details"), focus = menu?.querySelector("summary") ?? hit;
      menu?.removeAttribute("open");
      if (key === "expand") { expanded = true; void update(); return; }
      const click = controls.get(key);
      if (click && (click.target.kind === "peek" || isPlacementControl(click.target.kind))) peek.open(key, focus);
      else if (click) void open(click, focus);
    };
    const keydown = (event: KeyboardEvent) => {
      positionMenuKey(event);
      if ((event.key === "Enter" || event.key === " ") && (event.target as Element)?.matches(".mw-presentation__row-title[aria-haspopup]")) {
        event.preventDefault(); onClick(event);
      }
    };
    root.addEventListener("click", onClick); root.addEventListener("keydown", keydown);
    const entry = { paint, update, clear, recovery: corrections.recovery, expanded: () => expanded, suspend, invalidate() { dirty = true; if (onShow()) void update(); else clear(); },
      destroy() { destroyed = true; clear(); peek.destroy(); root.removeEventListener("click", onClick); root.removeEventListener("keydown", keydown); mounts.delete(entry); } };
    if (!options.batched) mounts.add(entry);
    return entry;
  }
  function discussion(container: HTMLElement, api: Parameters<typeof mountDiscussionObjects>[1]) {
    const previous = discussionObjects.get(container);
    previous?.clear();
    const mounted = mountDiscussionObjects(container, api, mount, visible);
    discussionObjects.set(container, mounted);
    return mounted.bridge;
  }
  const invalidate = () => { for (const entry of mounts) entry.invalidate(); for (const mounted of discussionObjects.values()) mounted.invalidate(); };
  return { mount, invalidate, discussion };
}
