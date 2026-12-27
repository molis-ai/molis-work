import type { UiPageNetwork } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { mountAgentNetwork, type AgentNetworkMenu } from "../agent-network.js";
import { childPlaces, frameLayout, overFrame } from "./over-frame.js";
import { checkPageGrant, isSafePositiveId, validBox } from "./port-rpc.js";
import type { AgentNetworkDown, AgentNetworkUp, FrameBox, FrameHost, FrameScope } from "./types.js";

/** The page keeps an empty place in its header; the switches, the rules and what they answer never cross this channel. */
export function childNetwork(port: MessagePort, scope: FrameScope): UiPageNetwork<HTMLElement> {
  let sequence = 0;
  const slots = new Map<number, HTMLElement>();
  const send = (message: AgentNetworkUp) => port.postMessage(message);
  const close = (id: number) => {
    const element = slots.get(id);
    if (!element) return;
    slots.delete(id); places.untrack(id);
    element.style.removeProperty("width"); element.style.removeProperty("height");
    send({ type: "agent-network-close", id });
  };
  const places = childPlaces(scope, (id, box) => send({ type: "agent-network-layout", id, box }), close);
  scope.own(() => { for (const id of [...slots.keys()]) close(id); });
  port.addEventListener("message", (event: MessageEvent<AgentNetworkDown>) => {
    if (event.data.type !== "agent-network-size") return;
    const element = slots.get(event.data.id);
    if (element) Object.assign(element.style, { width: Math.max(0, event.data.width) + "px", height: Math.max(0, event.data.height) + "px" });
  });
  return { show(element, session) {
    if (!scope.alive) return;
    let id = [...slots].find(([, place]) => place === element)?.[0];
    if (id === undefined) { id = ++sequence; slots.set(id, element); element.style.width = element.style.height = "1px"; places.track(id, element); }
    send({ type: "agent-network-show", id, session });
    places.resend(id);
  } };
}

const validSession = (value: unknown): value is AgentSessionRef | null => value === null || typeof value === "object" && value !== null
  && ["runtime_id", "session_id"].every(name => { const id = (value as Record<string, unknown>)[name]; return typeof id === "string" && id.length > 0 && id.length <= 256; });

/** One place a page: the conversation it shows. */
export function pageNetwork(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, pageId: string, route: (path: string) => string, host: FrameHost, visible: () => boolean) {
  type Slot = { readonly session: AgentSessionRef | null; readonly holder: HTMLDivElement; readonly content: HTMLDivElement; readonly lifetime: FrameScope; readonly menu: AgentNetworkMenu };
  const slots = new Map<number, Slot>(), boxes = new Map<number, FrameBox | null>();
  let pending: Extract<AgentNetworkUp, { type: "agent-network-show" }> | undefined;
  const layout = frameLayout(scope, slots, { anchors: () => [frame], measure() {
    const owner = frame.getBoundingClientRect();
    for (const [id, slot] of slots) {
      const box = boxes.get(id), shown = visible() && validBox(box) && overFrame(root, owner, slot.holder, slot.content, box, false);
      slot.holder.style.visibility = shown ? "" : "hidden";
      // The page may give it less room than it needs (a narrow header clips the button, never the menu, which is in the top layer).
      if (shown) slot.content.style.width = "max-content";
    }
  } });
  const close = (id: number) => { const slot = slots.get(id); slots.delete(id); boxes.delete(id); slot?.lifetime.dispose(); slot?.holder.remove(); layout(); };
  scope.own(() => { for (const id of [...slots.keys()]) close(id); });
  const receive = async (message: AgentNetworkUp) => {
    if (!isSafePositiveId(message.id)) return;
    const { id } = message;
    if (message.type === "agent-network-close") {
      if (pending?.id === id) pending = undefined;
      close(id); return;
    }
    if (message.type === "agent-network-layout") { boxes.set(id, message.box); layout(); return; }
    if (!validSession(message.session) || !slots.has(id) && slots.size >= 1) return;
    const prior = slots.get(id);
    if (prior && (prior.session?.session_id !== message.session?.session_id || prior.session?.runtime_id !== message.session?.runtime_id)) {
      // Hide the previous conversation's controls before waiting for permission on the new one.
      const box = boxes.get(id);
      close(id);
      if (box) boxes.set(id, box);
    }
    // A later conversation or a closed place wins even if its grant check finishes first.
    pending = message;
    try { await checkPageGrant(route, pageId, scope); scope.assertCurrent(); }
    catch { if (pending === message) { pending = undefined; close(id); } return; }
    if (pending !== message) return;
    pending = undefined;
    let slot = slots.get(id);
    if (!slot) {
      const holder = document.createElement("div"), content = document.createElement("div");
      holder.dataset.hostNetworkSlot = String(id);
      holder.style.cssText = "position:absolute;overflow:hidden;visibility:hidden;z-index:1;width:0;height:0";
      content.style.cssText = "position:absolute;width:max-content";
      holder.append(content); root.append(holder);
      const lifetime = host.mountPluginClient(holder);
      if (!lifetime) { holder.remove(); return; }
      const menu = mountAgentNetwork(content, lifetime, { route, headers: () => ({ "x-molis-context-page": pageId }) });
      const button = content.querySelector<HTMLElement>("[data-agent-network-button]")!, observer = new ResizeObserver(() => {
        const { width, height } = button.getBoundingClientRect();
        if (scope.alive && width) port.postMessage({ type: "agent-network-size", id, width: Math.ceil(width), height: Math.ceil(height) } satisfies AgentNetworkDown);
      });
      observer.observe(button); lifetime.own(() => observer.disconnect());
      slot = { session: message.session, holder, content, lifetime, menu }; slots.set(id, slot);
      layout();
    }
    slot.menu.show(message.session);
  };
  return Object.assign(receive, { sync: () => layout() });
}
