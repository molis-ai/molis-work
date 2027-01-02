import { AGENT_SIDE_PANEL_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiSurfaceCardOutcome, UiSurfaceCardTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentSurfaceBlock, AgentSurfaceNeed } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderSurfaceCard, surfaceCardSays } from "../../surface-card-view.js";
import { closedPermissionHere, type ClosedPermissionHere } from "../closed-permissions.js";
import { childFramedAreaRequest, gateFramedAreaPress, type FramedArea, type PageFramedAreas } from "./framed-area.js";
import { isSafePositiveId } from "./port-rpc.js";
import type { FrameBox, FrameScope, SurfaceCardDown, SurfaceCardUp } from "./types.js";

const UNAVAILABLE = "Unavailable";
/** One line and its button; two or three where it is narrow. */
const LEAST = 48;

interface Entry {
  readonly id: number; readonly target: UiSurfaceCardTarget; readonly heights: { narrow: number; wide: number };
  area?: FramedArea; box: FrameBox | null; sizes?: ResizeObserver; need: AgentSurfaceNeed; closed?: ClosedPermissionHere; busy: boolean; refused?: string; refusedError?: unknown;
  /** It has just come and is brought into view once it has its height; false: it has been. */
  arrives?: boolean;
}

function roundOf(value: unknown): UiSurfaceCardTarget | null {
  const { session_id, run_id, ...more } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return [session_id, run_id].every(id => typeof id === "string" && id && id.length <= 256) && !Object.keys(more).length ? { session_id: session_id as string, run_id: run_id as string } : null;
}

/**
 * The shell's half (115-4): the person's one press about the page or the computer of a round, over the place its page keeps. The page names the round and
 * nothing else. What the round waits for, or did without, is read from the Host; the press gives back what they took, or turns on the switch the card
 * names, each through that switch's own entry. What it says has to have stood there for the steady time before a press counts, each time it says something else.
 */
export function pageSurfaceCard(port: MessagePort, scope: FrameScope, areas: PageFramedAreas, pageId: string, pluginId: string, route: (path: string) => string) {
  let entry: Entry | null = null;
  const send = (kind: string, id: number, more: object = {}) => { if (scope.alive) port.postMessage({ type: "surface-card-" + kind, id, ...more } as SurfaceCardDown); };
  const headers = { "x-molis-context-page": pageId };
  const ask = ({ target }: Entry, body?: { readonly hand_back: NonNullable<AgentSurfaceNeed["hand_back"]> }) =>
    molisWorkRequest<AgentSurfaceNeed>(route(`/api/agent/surface?${new URLSearchParams({ session: target.session_id, run: target.run_id })}`), { ...(body ? { body } : {}), headers, scope });
  const network = ({ target }: Entry, body: { readonly project_open: true } | { readonly conversation_open: true }) =>
    molisWorkRequest(route(`/api/agent/network?${new URLSearchParams({ session: target.session_id })}`), { body, headers, scope });
  const turnOn: Record<AgentSurfaceBlock, (own: Entry) => Promise<unknown>> = {
    "project-network": own => network(own, { project_open: true }),
    "conversation-network": own => network(own, { conversation_open: true }),
    plugin: own => own.closed!.open(),
    ai: () => molisWorkRequest("/api/browser/ai", { body: { enabled: true }, scope }),
  };
  /** How it stands now. The refusal a press would lift is the one the person is shown with it. */
  const read = async (own: Entry) => {
    const need = await ask(own), closed = need.blocked?.[0] === "plugin" ? await closedPermissionHere(route, pluginId, AGENT_SIDE_PANEL_PERMISSION) : undefined;
    Object.assign(own, { need, closed });
  };
  const reveal = (own: Entry) => { if (own.arrives) { own.arrives = false; send("reveal", own.id); } };
  const fit = (own: Entry) => {
    const card = own.area?.surface?.firstElementChild;
    if (!card) return;
    const height = Math.max(LEAST, Math.ceil(card.getBoundingClientRect().height));
    own.arrives ??= true;
    if (height === own.heights.wide) { reveal(own); return; }
    own.heights.narrow = own.heights.wide = height;
    own.area!.layout(own.box);
  };
  const watch = (own: Entry) => {
    const card = own.area?.surface?.firstElementChild;
    if (!card) return;
    const sizes = own.sizes ??= new ResizeObserver(() => fit(own));
    sizes.disconnect(); sizes.observe(card);
    fit(own);
  };
  const draw = (own: Entry) => {
    if (entry !== own) return;
    own.area?.redraw(renderSurfaceCard(own.need, own));
    if (own.refusedError) {
      const alert = own.area?.surface?.querySelector<HTMLElement>('[role="alert"]');
      if (alert) molisWorkRequest.show(alert, own.refusedError);
    }
    watch(own);
  };
  const close = (error?: string) => {
    if (!entry) return;
    const own = entry;
    entry = null;
    own.area?.close();
    if (error) send("done", own.id, { error });
  };
  scope.own(() => close());
  const settle = (own: Entry, status: UiSurfaceCardOutcome["status"]) => { if (entry !== own) return; send("done", own.id, { outcome: { status } }); close(); };

  const press = async (own: Entry, event: MouseEvent) => {
    const name = gateFramedAreaPress(event, own.area!, () => entry === own && !own.busy, () => send("reveal", own.id), reason => {
      own.refused = uiText.text(reason === "moved" ? "common.connection-need.just-moved-press-again" : "common.connection-need.show-whole-area-first");
      own.refusedError = undefined;
      draw(own);
    });
    if (!name) return;
    const { hand_back, blocked } = own.need;
    own.busy = true; own.refused = undefined; own.refusedError = undefined; draw(own);
    try {
      if (hand_back) { await ask(own, { hand_back }); settle(own, "back"); return; }
      if (blocked?.length) {
        await turnOn[blocked[0]!](own);
        window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
        await read(own);
        if (entry !== own) return;
        // Something else of theirs keeps it out as well: that is said next, and is another press.
        if (own.need.blocked?.length) { own.busy = false; draw(own); own.area!.unread(); return; }
      }
      settle(own, "on");
    } catch (error) {
      if (entry !== own || isAbortError(error)) return;
      // It may stand otherwise by now; when that cannot be read either, it says what it said.
      await read(own).catch(() => undefined);
      if (entry !== own) return;
      if (!surfaceCardSays(own.need)) { settle(own, "none"); return; }
      Object.assign(own, { busy: false, refused: " ", refusedError: error });
      draw(own); own.area!.unread();
    }
  };

  const open = async (id: number, value: unknown) => {
    const target = roundOf(value);
    if (!target || !scope.visible) { send("done", id, { error: UNAVAILABLE }); return; }
    close("AbortError");
    const own: Entry = entry = { id, target, heights: { narrow: LEAST, wide: LEAST }, box: null, need: {}, busy: false };
    try {
      await read(own);
      if (entry !== own) return;
      if (!surfaceCardSays(own.need)) { settle(own, "none"); return; }
    } catch (error) { if (entry === own) close(isAbortError(error) ? "AbortError" : UNAVAILABLE); return; }
    own.area = areas.open({ heights: own.heights, onHeight(height) { send("size", id, { height }); if (height === own.heights.wide) reveal(own); }, mount(surface) {
      surface.className = "mw-platform-area surface-card-area";
      surface.setAttribute("aria-label", uiText.text("workbench.surface-card.title"));
      surface.addEventListener("click", event => void press(own, event));
      surface.innerHTML = renderSurfaceCard(own.need, own);
      queueMicrotask(() => watch(own));
      return () => own.sizes?.disconnect();
    } });
    if (own.box) own.area.layout(own.box);
    // The place's name for a screen reader: the page has none of the workbench's words.
    send("shown", id, { label: uiText.text("workbench.surface-card.place") });
  };
  return (message: SurfaceCardUp) => {
    if (!message || !isSafePositiveId(message.id)) return;
    if (message.type === "surface-card-open") { void open(message.id, message.target); return; }
    if (!entry || entry.id !== message.id) return;
    if (message.type === "surface-card-close") close();
    else { entry.box = message.box; entry.area?.layout(message.box); }
  };
}

/** The page's half: a place, the round, and what came of it. */
export function childSurfaceCard(port: MessagePort, scope: FrameScope) {
  return childFramedAreaRequest<UiSurfaceCardTarget, UiSurfaceCardOutcome, SurfaceCardUp, SurfaceCardDown>(port, scope, {
    prefix: "surface-card-", unavailable: UNAVAILABLE, closedMessage: "Card closed", replaceAll: true, restoreLabel: true,
    makeOpen: (id, { session_id, run_id }) => ({ type: "surface-card-open", id, target: { session_id, run_id } }),
    makeLayout: (id, box) => ({ type: "surface-card-layout", id, box }),
    makeClose: id => ({ type: "surface-card-close", id }),
    onShown: (element, { label }) => { element.setAttribute("role", "note"); element.setAttribute("aria-label", String(label)); },
    normalizeOutcome: ({ status }) => ({ status }),
  });
}
