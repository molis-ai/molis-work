import type { UiKeptMemoryAbout, UiPageMemory } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mountNoted } from "../memory/noted.js";
import { COVER_WORDS, watchCover } from "./card-cover.js";
import { crosses, rect } from "./card-cover.js";
import { childPlaces, frameLayout, overFrame } from "./over-frame.js";
import { checkPageGrant, isSafePositiveId, validBox } from "./port-rpc.js";
import type { FrameHost, FrameScope, MemoryKeptDown, MemoryKeptUp } from "./types.js";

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
  const places = childPlaces(scope, (id, box) => send({ type: "memory-kept-layout", id, box }), close, "surface-slot");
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
  type Box = Extract<MemoryKeptUp, { type: "memory-kept-layout" }>["box"];
  /** `asked`: the places the page has open, also while one is still being looked into. */
  const slots = new Map<number, Slot>(), boxes = new Map<number, Box>(), asked = new Set<number>();
  const layout = frameLayout(scope, slots, { anchors: () => [frame], measure() {
    const owner = frame.getBoundingClientRect();
    for (const [id, slot] of slots) {
      const box = boxes.get(id), shown = visible() && validBox(box) && box.width > 0;
      // Only as far as the conversation shows its place: scrolled out from under it, the line would stand on the page's input.
      slot.holder.style.visibility = shown && overFrame(root, owner, slot.holder, slot.content, box, false, box.clip) ? "" : "hidden";
    }
  } });
  const close = (id: number) => { const slot = slots.get(id); asked.delete(id); slots.delete(id); boxes.delete(id); slot?.lifetime.dispose(); slot?.holder.remove(); layout(); };
  scope.own(() => { for (const id of [...slots.keys()]) close(id); });
  const mount = (id: number): Slot | undefined => {
    const holder = document.createElement("div"), content = document.createElement("div");
    holder.dataset.hostMemorySlot = String(id);
    holder.style.cssText = "position:absolute;overflow:hidden;visibility:hidden;z-index:1;width:0;height:0";
    content.style.cssText = "position:absolute";
    holder.append(content); root.append(holder);
    const lifetime = host.mountPluginClient(holder);
    if (!lifetime) { holder.remove(); return undefined; }
    // The page moves its place as it likes: a press right after that, or on what something lies over, is not taken for the person's. Looked at while
    // the line is open, when there is something to press: each row of buttons with where the memory is used, for as much as can be seen of them.
    const rows = () => { const seen = rect(holder.getBoundingClientRect()); return [...content.querySelectorAll<HTMLElement>("details[open] .memory-noted")].filter(row => { const box = rect(row.getBoundingClientRect()); return crosses(box, seen) && box.top >= seen.top - 1 && box.bottom <= seen.bottom + 1; }); };
    let watching: AbortController | undefined, refused: ReturnType<typeof watchCover> | undefined;
    const watch = () => {
      if (!content.querySelector("details[open]")) { watching?.abort(); watching = undefined; return; }
      if (watching) return;
      watching = new AbortController(); refused = watchCover(document, rows, { signal: watching.signal, still: true });
    };
    content.addEventListener("toggle", watch, { capture: true, signal: lifetime.signal }); lifetime.own(() => watching?.abort());
    content.addEventListener("click", event => {
      const row = (event.target as Element).closest("[data-memory-noted]")?.closest<HTMLElement>(".memory-noted");
      if (!row) return;
      const reason = event.isTrusted && watching && rows().includes(row) ? refused!() : "covered";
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
    if (!validAbout(message.about) || !asked.has(id) && asked.size >= 1) return;
    asked.add(id);
    try { await checkPageGrant(route, pageId, scope); scope.assertCurrent(); } catch { if (!slots.has(id)) asked.delete(id); return; }
    // Given back meanwhile: nothing is left to stand on.
    if (!asked.has(id)) return;
    let slot = slots.get(id);
    if (!slot) { slot = mount(id); if (!slot) { asked.delete(id); return; } slots.set(id, slot); }
    const { session_id, scene, since } = message.about;
    void slot.line({ session: { kind: scene, id: session_id, project_id: host.projectId?.() || null, plugin_id: pluginId }, since }).then(layout, layout);
  };
  return Object.assign(receive, { sync: () => layout() });
}
