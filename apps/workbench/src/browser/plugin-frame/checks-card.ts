import type { AgentCheckRow, AgentChecksChange, AgentChecksView, AgentHeldCheck } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiChecksCardOutcome, UiChecksCardTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderCatchingUp, renderHeldStep, renderRepositoryAsk } from "../../checks-view.js";
import { childFramedAreaRequest, gateFramedAreaPress, type FramedArea, type PageFramedAreas } from "./framed-area.js";
import { isSafePositiveId } from "./port-rpc.js";
import type { ChecksCardDown, ChecksCardUp, FrameBox, FrameScope } from "./types.js";

const UNAVAILABLE = "Unavailable";
/** As tall as what it asks about, up to `most`; past it the commands scroll between the question and its buttons. */
const HEIGHTS = { least: 72, most: 480 } as const;

interface Entry {
  readonly id: number; readonly target: UiChecksCardTarget; readonly heights: { narrow: number; wide: number };
  area?: FramedArea; box: FrameBox | null; sizes?: ResizeObserver;
  rows: readonly AgentCheckRow[]; held?: AgentHeldCheck; sandboxed?: boolean; folder?: string; /** The plugin whose settings page has the whole list. */ page?: string; scripts?: string; busy: boolean; catching?: true; refused?: string; refusedError?: unknown;
  /** Its height is known and the page has not brought it into view yet. */
  arrives?: boolean;
}

function roundOf(value: unknown): UiChecksCardTarget | null {
  const { session_id, run_id, ...more } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return [session_id, run_id].every(id => typeof id === "string" && id && id.length <= 256) && !Object.keys(more).length ? { session_id: session_id as string, run_id: run_id as string } : null;
}

/**
 * The shell's half (115-3, S-42): what a round's folder waits to be told about its checks, over the place its page keeps. The page names the round
 * and nothing else; every command here is read from the Host, and only the person's press on this card turns one on or off.
 */
export function pageChecksCard(port: MessagePort, scope: FrameScope, areas: PageFramedAreas, pageId: string, route: (path: string) => string) {
  let entry: Entry | null = null;
  const send = (kind: string, id: number, more: object = {}) => { if (scope.alive) port.postMessage({ type: "checks-card-" + kind, id, ...more } as ChecksCardDown); };
  const ask = <T>(own: Entry, body?: AgentChecksChange | { readonly catch_up: string; readonly checks: readonly string[] }) =>
    molisWorkRequest<T>(route(`/api/agent/checks?${new URLSearchParams({ session: own.target.session_id })}`), { ...(body ? { body } : {}), headers: { "x-molis-context-page": pageId }, scope });
  const htmlOf = (own: Entry) => own.catching ? renderCatchingUp() : own.rows.length ? renderRepositoryAsk({ ...own, look: own.page !== undefined }) : renderHeldStep(own.held!, own);
  const fit = (own: Entry) => {
    const card = own.area?.surface?.firstElementChild as HTMLElement | null | undefined;
    if (!card) return;
    // What it would take with nothing scrolled: read once, and put back before anything is drawn.
    card.style.height = "max-content";
    const height = Math.min(HEIGHTS.most, Math.max(HEIGHTS.least, Math.ceil(card.getBoundingClientRect().height)));
    card.style.height = "";
    own.arrives ??= true;
    if (height === own.heights.wide) return;
    own.heights.narrow = own.heights.wide = height;
    own.area!.layout(own.box);
  };
  const watch = (own: Entry) => {
    const surface = own.area?.surface;
    if (!surface) return;
    const sizes = own.sizes ??= new ResizeObserver(() => fit(own));
    sizes.disconnect();
    for (const part of surface.querySelectorAll("[data-framed-area-head],[data-framed-scroll]>*,[data-framed-area-foot]")) sizes.observe(part);
    fit(own);
  };
  const draw = (own: Entry, rearm = false) => {
    if (entry !== own) return;
    own.area?.redraw(htmlOf(own), rearm);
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
  const settle = (own: Entry, status: UiChecksCardOutcome["status"]) => { if (entry !== own) return; send("done", own.id, { outcome: { status } }); close(); };

  const sync = (own: Entry, view: AgentChecksView) => {
    own.rows = view.checks.filter(row => row.unseen);
    own.held = view.round?.held;
    own.sandboxed = view.sandboxed;
    own.folder = view.folder.workspace_id;
    own.page = view.settings_page;
  };
  const showRemaining = (own: Entry): boolean => {
    if (!own.rows.length && !own.held) return false;
    own.busy = false; own.catching = undefined; own.scripts = undefined; draw(own, true);
    return true;
  };

  /** Until what the round had changed is checked. With none named it waits for a run another page, or this one before it was drawn again, had begun. */
  const catchUp = async (own: Entry, checks: readonly string[]) => {
    own.catching = true; draw(own);
    const view = await ask<AgentChecksView>(own, { catch_up: own.target.run_id, checks });
    if (entry !== own) return;
    own.catching = undefined;
    sync(own, view);
    if (showRemaining(own)) return;
    settle(own, "on");
  };

  const press = async (own: Entry, event: MouseEvent) => {
    const name = gateFramedAreaPress(event, own.area!, () => entry === own && !own.busy, () => send("reveal", own.id), reason => {
      own.refused = uiText.text(reason === "moved" ? "common.connection-need.just-moved-press-again" : "common.connection-need.show-whole-area-first");
      own.refusedError = undefined;
      draw(own);
    });
    if (!name) return;
    if (name.startsWith("scripts:")) { const id = name.slice("scripts:".length); own.scripts = own.scripts === id ? undefined : id; draw(own); return; }
    // Its next step runs it again; there is nothing to change first.
    if (name === "again") { settle(own, "go-on"); return; }
    own.busy = true; own.refused = undefined; own.refusedError = undefined; draw(own);
    try {
      if (name === "skip") { await ask(own, { turn: own.held!.check_id, on: false }); settle(own, "go-on"); return; }
      const on = name === "decide:all", shown = own.rows.map(row => row.check_id);
      const view = await ask<AgentChecksView>(own, { decide: on ? shown : [], shown });
      if (entry !== own) return;
      sync(own, view);
      if (name === "decide:some") {
        const href = new URL(`/settings/${own.page}?project=${route("").split("/").at(-1) ?? ""}${own.folder ? `&checks_folder=${encodeURIComponent(own.folder)}` : ""}`, location.origin).href;
        if (!showRemaining(own)) settle(own, "off");
        document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { cancelable: true, detail: { href } }));
        return;
      }
      if (!on) { if (!showRemaining(own)) settle(own, "off"); return; }
      await catchUp(own, shown);
    } catch (error) {
      if (entry !== own || isAbortError(error)) return;
      // Turned on, and the run of this once did not come back: the round's own record says what became of each check.
      if (own.catching) { own.catching = undefined; if (!showRemaining(own)) settle(own, "on"); return; }
      own.busy = false; own.refused = " "; own.refusedError = error; draw(own, true);
    }
  };

  const open = async (id: number, value: unknown) => {
    const target = roundOf(value);
    if (!target || !scope.visible) { send("done", id, { error: UNAVAILABLE }); return; }
    close("AbortError");
    const own: Entry = entry = { id, target, heights: { narrow: HEIGHTS.least, wide: HEIGHTS.least }, box: null, rows: [], busy: false };
    try {
      const view = await ask<AgentChecksView>(own);
      if (entry !== own) return;
      sync(own, view);
      if (view.round?.catching_up) own.catching = true;
      else if (!own.rows.length && !own.held) { settle(own, "none"); return; }
    } catch (error) { if (entry === own) close(isAbortError(error) ? "AbortError" : UNAVAILABLE); return; }
    own.area = areas.open({ heights: own.heights, onHeight(height) {
      send("size", id, { height });
      if (own.arrives && height === own.heights.wide) { own.arrives = false; send("reveal", id); }
    }, mount(surface) {
      surface.className = "mw-platform-area checks-area";
      surface.setAttribute("aria-label", uiText.text("workbench.checks.title"));
      surface.addEventListener("click", event => void press(own, event));
      surface.innerHTML = htmlOf(own);
      queueMicrotask(() => watch(own));
      return () => own.sizes?.disconnect();
    } });
    if (own.box) own.area.layout(own.box);
    // The place's name for a screen reader: the page has none of the workbench's words.
    send("shown", id, { label: uiText.text("workbench.checks.place") });
    // What came of it stands in the round's own record, whether or not this wait came back.
    if (own.catching) await catchUp(own, []).catch(error => { if (entry === own && !isAbortError(error)) { own.catching = undefined; if (!showRemaining(own)) settle(own, "on"); } });
  };
  return (message: ChecksCardUp) => {
    if (!message || !isSafePositiveId(message.id)) return;
    if (message.type === "checks-card-open") { void open(message.id, message.target); return; }
    if (!entry || entry.id !== message.id) return;
    if (message.type === "checks-card-close") close();
    else { entry.box = message.box; entry.area?.layout(message.box); }
  };
}

/** The page's half: a place, the round, and what the person decided. */
export function childChecksCard(port: MessagePort, scope: FrameScope) {
  return childFramedAreaRequest<UiChecksCardTarget, UiChecksCardOutcome, ChecksCardUp, ChecksCardDown>(port, scope, {
    prefix: "checks-card-", unavailable: UNAVAILABLE, closedMessage: "Card closed", replaceAll: true, restoreLabel: true,
    makeOpen: (id, { session_id, run_id }) => ({ type: "checks-card-open", id, target: { session_id, run_id } }),
    makeLayout: (id, box) => ({ type: "checks-card-layout", id, box }),
    makeClose: id => ({ type: "checks-card-close", id }),
    onShown: (element, { label }) => { element.setAttribute("role", "note"); element.setAttribute("aria-label", String(label)); },
    normalizeOutcome: ({ status }) => ({ status }),
  });
}
