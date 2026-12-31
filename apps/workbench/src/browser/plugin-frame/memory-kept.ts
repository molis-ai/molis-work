import type { UiKeptMemoryAbout, UiLookedMemoryAbout, UiNamedMemoryAbout, UiPageMemory } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mountNamed } from "../memory/named.js";
import { mountNoted } from "../memory/noted.js";
import { COVER_WORDS, crosses, rect, watchCover } from "./card-cover.js";
import { childPlaces, frameLayout, overFrame } from "./over-frame.js";
import { checkPageGrant, isSafePositiveId, validBox } from "./port-rpc.js";
import type { FrameHost, FrameScope, MemoryKeptDown, MemoryKeptUp } from "./types.js";

type About = UiKeptMemoryAbout | UiLookedMemoryAbout | UiNamedMemoryAbout;
const kept = (about: About): about is UiKeptMemoryAbout => "since" in about, named = (about: About): about is UiNamedMemoryAbout => "name" in about;
/** Lines a page may have open at once on what its answers were given, beside the one on what was kept. */
const MOST_LOOKED = 8;

/** The page keeps an empty place under its latest answer, and one behind each open line on what an answer was given. The memories, their words and their buttons never cross this channel: only how high they are. */
export function childMemory(port: MessagePort, scope: FrameScope): UiPageMemory<HTMLElement> {
  let sequence = 0;
  const slots = new Map<number, HTMLElement>(), latest = new Set<number>();
  const send = (message: MemoryKeptUp) => port.postMessage(message);
  const close = (id: number) => {
    const element = slots.get(id);
    if (!element) return;
    slots.delete(id); latest.delete(id); places.untrack(id);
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
      // One answer is the latest: the line on what was kept goes from the one before.
      if (kept(about)) for (const other of [...latest]) close(other);
      // More lines are open than the shell shows at once: the one opened first gives its place up.
      else { const open = [...slots.keys()].filter(one => !latest.has(one)); if (open.length >= MOST_LOOKED) close(open[0]!); }
      id = ++sequence; if (kept(about)) latest.add(id); slots.set(id, element); element.style.height = "0px"; places.track(id, element);
    }
    send({ type: "memory-kept-show", id, about });
    places.resend(id);
  } };
}

const validAbout = (value: unknown): value is About => {
  if (typeof value !== "object" || value === null) return false;
  if ("name" in value) { const { kind, id, name, ...rest } = value as Record<string, unknown>; return !Object.keys(rest).length && [kind, id].every(one => typeof one === "string" && one.length > 0 && one.length <= 256) && typeof name === "string" && name.length <= 4_000; }
  const { session_id, scene, since, memory_ids } = (value ?? {}) as Record<string, unknown>;
  if (![session_id, scene].every(one => typeof one === "string" && one.length > 0 && one.length <= 256)) return false;
  if (memory_ids !== undefined) return since === undefined && Array.isArray(memory_ids) && memory_ids.length > 0 && memory_ids.length <= 500 && memory_ids.every(one => typeof one === "string" && /^[^\s]{1,200}$/u.test(one));
  return typeof since === "string" && since.length <= 40 && !Number.isNaN(Date.parse(since));
};

/** The line stands over the page's place, in the shell's own page. The conversation is one of this page's plugin in this page's project, whatever the page says. */
export function pageMemory(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, pageId: string, pluginId: string, route: (path: string) => string, host: FrameHost, visible: () => boolean) {
  type Slot = { readonly holder: HTMLDivElement; readonly content: HTMLDivElement; readonly lifetime: FrameScope; readonly show: (about: About) => Promise<void> };
  type Box = Extract<MemoryKeptUp, { type: "memory-kept-layout" }>["box"];
  /** `asked`: the places the page has open, also while one is still being looked into. */
  const slots = new Map<number, Slot>(), boxes = new Map<number, Box>(), asked = new Map<number, About>();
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
    const rows = () => {
      const seen = rect(holder.getBoundingClientRect()), whole = (part: Element) => { const box = rect(part.getBoundingClientRect()); return crosses(box, seen) && box.top >= seen.top - 1 && box.bottom <= seen.bottom + 1; };
      // What is pressed says nothing of which memory it is for: two lines of it, or of what the person said, have to be there above to be read too, or all of it. A long one fills the view.
      const named = (row: Element) => { const words = row.closest("[data-memory-looked-row]")?.querySelector("summary")?.getBoundingClientRect();
        const until = row.getBoundingClientRect().top;
        return !words || Math.min(until, seen.bottom) - Math.max(words.top, seen.top) >= Math.min(until - words.top, 40) - 1; };
      return [...content.querySelectorAll<HTMLElement>("details[open] .memory-noted")].filter(row => whole(row) && named(row));
    };
    let watching: AbortController | undefined, refused: ReturnType<typeof watchCover> | undefined;
    const watch = () => {
      if (!content.querySelector("details[open]")) { watching?.abort(); watching = undefined; return; }
      if (watching) return;
      watching = new AbortController(); refused = watchCover(document, rows, { signal: watching.signal, still: true });
    };
    content.addEventListener("toggle", watch, { capture: true, signal: lifetime.signal }); lifetime.own(() => watching?.abort());
    content.addEventListener("click", event => {
      const row = (event.target as Element).closest("button")?.closest<HTMLElement>(".memory-noted");
      if (!row) return;
      const reason = event.isTrusted && watching && rows().includes(row) ? refused!() : "covered";
      if (!reason) return;
      event.stopImmediatePropagation(); event.preventDefault();
      window.molisToast?.(uiText.text(COVER_WORDS[reason]));
    }, { capture: true, signal: lifetime.signal });
    const tell = (opened?: true) => { if (scope.alive) port.postMessage({ type: "memory-kept-size", id, height: Math.ceil(content.getBoundingClientRect().height), ...(opened ? { opened } : {}) } satisfies MemoryKeptDown); };
    const observer = new ResizeObserver(() => tell());
    observer.observe(content); lifetime.own(() => observer.disconnect());
    let line: ReturnType<typeof mountNoted> | undefined, mounted: { readonly of: string; readonly life: AbortController } | undefined;
    return { holder, content, lifetime, async show(about) {
      if (named(about)) {
        const { kind, id, name } = about;
        // Another thing in the same place: what is still being asked of the one before is not said of this one.
        mounted?.life.abort(); const life = new AbortController(); mounted = { of: `${kind} ${id} ${name}`, life };
        await mountNamed(content, { project_id: host.projectId?.() || null, by: pluginId, kind, id, name }, AbortSignal.any([lifetime.signal, life.signal]));
        return;
      }
      const session = { kind: about.scene, id: about.session_id, project_id: host.projectId?.() || null, plugin_id: pluginId };
      if (kept(about)) { await (line ??= mountNoted(content, lifetime.signal, () => tell(true)))({ session, since: about.since }); return; }
      const of = `${about.scene} ${about.session_id}`;
      content.classList.add("memory-looked"); content.dataset.memoryLooked = about.memory_ids.join(" ");
      if (mounted?.of === of) return;
      // The page shows another conversation in the same place: what is pressed from now on is for that one.
      mounted?.life.abort(); content.replaceChildren(); mounted = { of, life: new AbortController() };
      globalThis.molisLookedMemories?.(content, { session }, AbortSignal.any([lifetime.signal, mounted.life.signal]), () => tell(true));
    } };
  };
  const receive = async (message: MemoryKeptUp) => {
    if (!isSafePositiveId(message.id)) return;
    const { id } = message;
    if (message.type === "memory-kept-close") { close(id); return; }
    if (message.type === "memory-kept-layout") { boxes.set(id, message.box); layout(); return; }
    if (!validAbout(message.about)) return;
    // What a place is for stays as it was first asked: a page has one on what was kept, and a few on what its answers were given.
    const { about } = message, on = !kept(about), previous = asked.get(id);
    if (previous ? !kept(previous) !== on : [...asked.values()].filter(one => !kept(one) === on).length >= (on ? MOST_LOOKED : 1)) return;
    asked.set(id, about);
    try { await checkPageGrant(route, pageId, scope); scope.assertCurrent(); } catch { if (asked.get(id) === about && !slots.has(id)) asked.delete(id); return; }
    // A later update can already be showing more memories in the same place.
    if (asked.get(id) !== about) return;
    let slot = slots.get(id);
    if (!slot) { slot = mount(id); if (!slot) { asked.delete(id); return; } slots.set(id, slot); }
    void slot.show(about).then(layout, layout);
  };
  return Object.assign(receive, { sync: () => layout() });
}
