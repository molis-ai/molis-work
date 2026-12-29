import type { UiKeptMemoryAbout, UiPageMemory } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mountNoted } from "../memory/noted.js";
import { COVER_WORDS, watchCover } from "./card-cover.js";
import { childPlaces, frameLayout, overFrame } from "./over-frame.js";
import { checkPageGrant, isSafePositiveId, validBox } from "./port-rpc.js";
import type { FrameBox, FrameHost, FrameScope, MemoryKeptDown, MemoryKeptUp } from "./types.js";

/** The page keeps an empty place under its latest answer. What was kept, its words and its buttons never cross this channel: only how high they are. */
export function childMemory(port: MessagePort, scope: FrameScope): UiPageMemory<HTMLElement> {
  let sequence = 0;
  const slots = new Map<number, HTMLElement>();
  const send = (message: MemoryKeptUp) => port.postMessage(message);
  const close = (id: number) => {
    const element = slots.get(id);
    if (!element) return;
    slots.delete(id); places.untrack(id);
    element.style.removeProperty("height");
    send({ type: "memory-kept-close", id });
  };
  const places = childPlaces(scope, (id, box) => send({ type: "memory-kept-layout", id, box }), close);
  scope.own(() => { for (const id of [...slots.keys()]) close(id); });
  port.addEventListener("message", (event: MessageEvent<MemoryKeptDown>) => {
    if (event.data.type !== "memory-kept-size") return;
    const element = slots.get(event.data.id);
    if (!element) return;
    element.style.height = Math.max(0, event.data.height) + "px";
    if (event.data.opened) element.scrollIntoView({ block: "nearest" });
  });
  return { show(element, about) {
    if (!scope.alive) return;
    let id = [...slots].find(([, place]) => place === element)?.[0];
    if (!about) { if (id !== undefined) close(id); return; }
    if (id === undefined) {
      // One answer is the latest: the line goes from the one before.
      for (const other of [...slots.keys()]) close(other);
      id = ++sequence; slots.set(id, element); element.style.height = "0px"; places.track(id, element);
    }
    send({ type: "memory-kept-show", id, about });
    places.resend(id);
  } };
}

const validAbout = (value: unknown): value is UiKeptMemoryAbout => {
  const { session_id, scene, since } = (value ?? {}) as Record<string, unknown>;
  return [session_id, scene].every(one => typeof one === "string" && one.length > 0 && one.length <= 256) && typeof since === "string" && since.length <= 40 && !Number.isNaN(Date.parse(since));
};

/** The line stands over the page's place, in the shell's own page. The conversation is one of this page's plugin in this page's project, whatever the page says. */
export function pageMemory(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, pageId: string, pluginId: string, route: (path: string) => string, host: FrameHost, visible: () => boolean) {
  type Slot = { readonly holder: HTMLDivElement; readonly content: HTMLDivElement; readonly lifetime: FrameScope; readonly line: ReturnType<typeof mountNoted> };
  const slots = new Map<number, Slot>(), boxes = new Map<number, FrameBox | null>();
  const layout = frameLayout(scope, slots, { anchors: () => [frame], measure() {
    const owner = frame.getBoundingClientRect();
    for (const [id, slot] of slots) {
      const box = boxes.get(id), shown = visible() && validBox(box) && box.width > 0;
      slot.holder.style.visibility = shown && overFrame(root, owner, slot.holder, slot.content, box, false) ? "" : "hidden";
    }
  } });
  const close = (id: number) => { const slot = slots.get(id); slots.delete(id); boxes.delete(id); slot?.lifetime.dispose(); slot?.holder.remove(); layout(); };
  scope.own(() => { for (const id of [...slots.keys()]) close(id); });
  const mount = (id: number): Slot | undefined => {
    const holder = document.createElement("div"), content = document.createElement("div");
    holder.dataset.hostMemorySlot = String(id);
    holder.style.cssText = "position:absolute;overflow:hidden;visibility:hidden;z-index:1;width:0;height:0";
    content.style.cssText = "position:absolute";
    holder.append(content); root.append(holder);
    const lifetime = host.mountPluginClient(holder);
    if (!lifetime) { holder.remove(); return undefined; }
    // The page moves its place as it likes: a press right after that, or on what something lies over, is not taken for the person's.
    const refused = watchCover(document, () => content.childElementCount ? [content] : [], { signal: lifetime.signal, still: true });
    content.addEventListener("click", event => {
      if (!(event.target as Element).closest("[data-memory-noted]")) return;
      const reason = event.isTrusted ? refused() : "covered";
      if (!reason) return;
      event.stopImmediatePropagation(); event.preventDefault();
      window.molisToast?.(uiText.text(COVER_WORDS[reason]));
    }, { capture: true, signal: lifetime.signal });
    const tell = (opened?: true) => { if (scope.alive) port.postMessage({ type: "memory-kept-size", id, height: Math.ceil(content.getBoundingClientRect().height), ...(opened ? { opened } : {}) } satisfies MemoryKeptDown); };
    const observer = new ResizeObserver(() => tell());
    observer.observe(content); lifetime.own(() => observer.disconnect());
    return { holder, content, lifetime, line: mountNoted(content, lifetime.signal, () => tell(true)) };
  };
  const receive = async (message: MemoryKeptUp) => {
    if (!isSafePositiveId(message.id)) return;
    const { id } = message;
    if (message.type === "memory-kept-close") { close(id); return; }
    if (message.type === "memory-kept-layout") { boxes.set(id, message.box); layout(); return; }
    if (!validAbout(message.about) || !slots.has(id) && slots.size >= 1) return;
    try { await checkPageGrant(route, pageId, scope); scope.assertCurrent(); } catch { return; }
    let slot = slots.get(id);
    if (!slot) { slot = mount(id); if (!slot) return; slots.set(id, slot); }
    const { session_id, scene, since } = message.about;
    void slot.line({ session: { kind: scene, id: session_id, project_id: host.projectId?.() || null, plugin_id: pluginId }, since }).then(layout, layout);
  };
  return Object.assign(receive, { sync: () => layout() });
}
