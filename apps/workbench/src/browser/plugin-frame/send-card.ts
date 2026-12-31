import { withKeptEdits } from "@molis-ai/molis-work-contracts/services/project-approvals";
import type { UiGrantCardTarget, UiSendCardOutcome, UiSendCardTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { grantCardFoot, grantCardHtml, type GrantCardContent } from "../../grant-card.js";
import { SEND_CARD_HEIGHTS, sendCardFoot, sendCardHtml, sendIsBlank, sendValue, withSendValue, type SendCardContent, type SendCardStage } from "../../send-card.js";
import { childFramedAreaRequest, gateFramedAreaPress, maybeDone, type FramedArea, type PageFramedAreas } from "./framed-area.js";
import { isSafePositiveId } from "./port-rpc.js";
import type { FrameBox, FrameScope, SendCardDown, SendCardUp, Translate } from "./types.js";

const UNAVAILABLE = "Unavailable";
type Read = SendCardContent & { readonly sends: unknown };
interface Entry {
  /** What it would send as the page asked, before the person changed anything. */
  from?: SendCardContent["input"];
  /** Set for the card that lets work run with nobody there; it is only read and answered, never written in. */
  readonly grants?: true; grant?: GrantCardContent & { readonly shown: unknown };
  /** Leaving it is for good, and its button says so. */
  readonly drops?: true;
  readonly id: number; readonly target: Pick<UiSendCardTarget, "action" | "request_id">; readonly area: FramedArea; readonly heights: { narrow: number; wide: number };
  sizes?: ResizeObserver;
  box: FrameBox | null; stage: SendCardStage; note: string; failure?: unknown; content?: Read; key?: string; arrives?: boolean;
}

function sendTarget(value: unknown): Required<Pick<UiSendCardTarget, "action" | "request_id">> | null {
  const { action, request_id, ...more } = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return typeof action === "string" && action && action.length <= 200 && typeof request_id === "string" && request_id && request_id.length <= 256 && !Object.keys(more).length ? { action, request_id } : null;
}
const written = (value: unknown): string => typeof value === "string" ? value : Array.isArray(value) && value.every(item => typeof item === "string" || typeof item === "number") ? value.join("\n") : JSON.stringify(value, null, 1);

/**
 * What the person wrote on a card they put off, by the send it was for: opened again, the card goes on from it, field by field where what the page
 * asks for is still the same. Only this document keeps it, and the page is told nothing of it.
 */
const putOff = new Map<string, { readonly from: SendCardContent["input"]; readonly input: SendCardContent["input"] }>();
const MOST_PUT_OFF = 50;

/** The shell's half: one send at a time on a page. The page names what waits; everything the card says is the Host's, read from the command itself. */
export function pageSendCard(port: MessagePort, scope: FrameScope, areas: PageFramedAreas, pageId: string, route: (path: string) => string, t: Translate, owner: string) {
  let entry: Entry | null = null;
  const send = (kind: string, id: number, more: object = {}) => { if (scope.alive) port.postMessage({ type: "send-card-" + kind, id, ...more } as SendCardDown); };
  const ask = <T>(own: Entry, body: Record<string, unknown>) => molisWorkRequest<T>(route(own.grants ? "/api/host/plugin-page-grant" : "/api/host/plugin-page-send"), { body, headers: { "x-molis-context-page": pageId }, scope });
  const htmlOf = (own: Entry) => own.grants ? grantCardHtml(t, { stage: own.stage, note: own.note, content: own.grant }) : sendCardHtml(t, own);
  const footOf = (own: Entry) => own.grants ? grantCardFoot(t, { stage: own.stage, note: own.note, content: own.grant }) : sendCardFoot(t, own);
  const fill = (own: Entry) => {
    const { surface } = own.area;
    if (!surface || !own.content) return;
    for (const field of surface.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-send-field]")) {
      field.value = String(sendValue(own.content.input, own.content.rows[Number(field.dataset.sendField)]!.at));
      field.readOnly = own.stage === "sending";
      if (field instanceof HTMLTextAreaElement) window.molisFit?.(field);
    }
    for (const output of surface.querySelectorAll<HTMLElement>("[data-send-value]")) { const { at, words } = own.content.rows[Number(output.dataset.sendValue)]!; output.textContent = words ?? written(sendValue(own.content.input, at)); }
  };
  /** As tall as what is sent, up to a point; past it the words scroll between the head and the foot. */
  const fit = (own: Entry) => {
    const { surface } = own.area, body = surface?.querySelector<HTMLElement>("[data-framed-scroll]");
    if (!surface || !body) return;
    const bounds = body.getBoundingClientRect(), rest = surface.getBoundingClientRect().height - bounds.height;
    const last = body.lastElementChild, words = last ? last.getBoundingClientRect().bottom - bounds.top + body.scrollTop + 2 : 0;
    const height = Math.min(SEND_CARD_HEIGHTS.most, Math.max(SEND_CARD_HEIGHTS.least, Math.ceil(rest + words)));
    if (height === own.heights.wide) return;
    own.heights.narrow = own.heights.wide = height;
    own.area.layout(own.box);
  };
  // A change of pane width or a late font can wrap the words after the first fit. Watch the
  // parts that set the height, not the scrolling viewport whose height we set ourselves.
  const watchParts = (own: Entry) => {
    const { surface } = own.area;
    if (!surface) return;
    const sizes = own.sizes ??= new ResizeObserver(() => fit(own));
    sizes.disconnect();
    for (const part of surface.querySelectorAll("[data-framed-area-head], [data-framed-scroll] > *, [data-send-foot]")) sizes.observe(part);
  };
  const foot = (own: Entry) => {
    const part = own.area.surface?.querySelector<HTMLElement>("[data-send-foot]");
    if (!part) return;
    const held = part.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.framedControl : undefined;
    part.innerHTML = footOf(own);
    if (own.failure) { const note = part.querySelector("[data-send-note]"); if (note) molisWorkRequest.show(note, own.failure, own.note); }
    if (held) part.querySelector<HTMLElement>(`[data-framed-control="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    for (const field of own.area.surface!.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-send-field]")) field.readOnly = own.stage === "sending";
  };
  const say = (own: Entry, stage: SendCardStage, note = "", failure?: unknown) => { Object.assign(own, { stage, note, failure }); if (entry === own) { foot(own); fit(own); } };
  const draw = (own: Entry) => {
    own.area.redraw(htmlOf(own)); fill(own); foot(own); watchParts(own); fit(own);
    // The fields take the height of their words once they are laid out; then the page brings the whole card into view, buttons included.
    requestAnimationFrame(() => {
      if (entry !== own) return;
      fill(own); fit(own);
      if (own.area.height === own.heights.wide) send("reveal", own.id); else own.arrives = true;
    });
  };
  const close = (error?: string) => {
    if (!entry) return;
    const own = entry;
    entry = null;
    if (own.stage !== "sending") keep(own);
    own.area.close();
    if (error) send("done", own.id, { error });
  };
  scope.own(() => close());
  const keyOf = ({ target }: Entry) => JSON.stringify([route("/"), target.action, target.request_id]);
  const keep = (own: Entry) => {
    const { content, from } = own;
    // Closing before a successful read says nothing about the edits left on this card.
    if (!content || from === undefined) return;
    const key = keyOf(own);
    putOff.delete(key);
    if (JSON.stringify(content.input) === JSON.stringify(from)) return;
    putOff.set(key, { from, input: content.input });
    if (putOff.size > MOST_PUT_OFF) putOff.delete(putOff.keys().next().value!);
  };
  const settle = (own: Entry, status: UiSendCardOutcome["status"]) => { if (status === "decided") putOff.delete(keyOf(own)); send("done", own.id, { outcome: { status } }); if (entry === own) close(); };

  const read = async (own: Entry) => {
    say(own, "asking");
    try {
      if (own.grants) {
        const grant = await ask<GrantCardContent & { shown: unknown }>(own, { operation: "read", ...own.target });
        if (entry !== own) return;
        Object.assign(own, { grant, stage: "ready", note: "", failure: undefined, key: undefined });
        draw(own);
        own.area.unread();
        return;
      }
      const content = await ask<Read>(own, { operation: "read", ...own.target });
      if (entry !== own) return;
      // The account it leaves from is named in what is approved: the one the step says, else the first the person has.
      const { accounts } = content, account = accounts?.some(row => row.account === content.input.account) ? content.input.account : accounts?.[0]?.account;
      const given = account === undefined ? content.input : { ...content.input, account }, kept = putOff.get(keyOf(own));
      Object.assign(own, { from: given, content: { ...content, rows: content.rows.filter(row => !(accounts && row.at[0] === "account")), input: kept ? withKeptEdits(kept, given) : given }, stage: "ready", note: "", failure: undefined, key: undefined });
      draw(own);
      own.area.unread();
    } catch (error) { if (entry === own && !isAbortError(error)) say(own, "gone", t(own.grants ? "workbench.grant-card.unread" : "workbench.send-card.unread"), error); }
  };
  const deliver = async (own: Entry) => {
    // The same press sent again after a lost answer is the same decision.
    own.key ??= crypto.randomUUID();
    say(own, "sending");
    const what = own.grants ? { operation: "allow", shown: own.grant!.shown } : { operation: "send", sends: own.content!.sends, input: own.content!.input };
    try { await ask(own, { ...what, ...own.target, request_key: own.key }); settle(own, "decided"); }
    catch (error) {
      // Only a refusal the Host itself worded says that nothing was decided. Anything else is the plugin's record to tell.
      if (maybeDone(error)) { settle(own, "decided"); return; }
      own.key = undefined;
      if (entry === own) say(own, "failed", t(own.grants ? "workbench.grant-card.not-on" : "workbench.send-card.not-sent"), error);
    }
  };
  const press = (own: Entry, event: MouseEvent) => {
    const control = (event.target as Element).closest("[data-framed-control]");
    const name = gateFramedAreaPress(event, own.area, () => entry === own && own.stage !== "sending" && !control?.hasAttribute("disabled"), () => send("reveal", own.id), reason => {
      say(own, own.stage, t(reason === "moved" ? "common.connection-need.just-moved-press-again" : "common.connection-need.show-whole-area-first"));
    });
    if (name === "send" && (own.content || own.grant)) void deliver(own);
    else if (name === "again") void read(own);
    else if (name === "later") settle(own, "declined");
  };
  const open = (id: number, value: unknown, { grants = false, drops = false }) => {
    const target = sendTarget(value);
    if (!target || !scope.visible) { send("done", id, { error: UNAVAILABLE }); return; }
    close("AbortError");
    const heights = { narrow: SEND_CARD_HEIGHTS.least as number, wide: SEND_CARD_HEIGHTS.least as number };
    const area = areas.open({ heights, onHeight(height) {
      send("size", id, { height });
      if (own.arrives) { own.arrives = false; send("reveal", id); }
    }, mount(surface) {
      surface.className = "mw-platform-area send-area";
      surface.dataset.sendArea = "";
      surface.setAttribute("aria-label", t(grants ? "workbench.grant-card.label" : "workbench.send-card.label", { owner }));
      surface.addEventListener("click", event => press(own, event));
      surface.addEventListener("change", event => { const picked = (event.target as Element).closest<HTMLSelectElement>("[data-send-account]"); if (picked && own.content) change(own, ["account"], picked.value); });
      surface.addEventListener("input", event => {
        const field = event.target as HTMLInputElement, row = own.content?.rows[Number(field.dataset.sendField ?? NaN)];
        if (!row) return;
        change(own, row.at, field.value);
        fit(own);
      });
      surface.innerHTML = htmlOf(own);
      fill(own); foot(own); watchParts(own);
      return () => own.sizes?.disconnect();
    } });
    const change = (own: Entry, at: readonly (string | number)[], value: string) => {
      const blank = sendIsBlank(own.content!);
      own.content = { ...own.content!, input: withSendValue(own.content!.input, at, value) }; own.key = undefined;
      if (own.stage === "failed" || own.note || blank !== sendIsBlank(own.content)) say(own, "ready");
    };
    const own: Entry = entry = { ...(grants ? { grants: true as const } : {}), ...(drops ? { drops: true as const } : {}), id, target, area, heights, box: null, stage: "asking", note: "" };
    // The place's name for a screen reader: the page has none of the workbench's words.
    send("shown", id, { label: t(grants ? "workbench.grant-card.place" : "workbench.send-card.place") });
    void read(own);
  };
  return (message: SendCardUp) => {
    if (!message || !isSafePositiveId(message.id)) return;
    if (message.type === "send-card-open") { open(message.id, message.target, { grants: message.grants === true, drops: message.drops === true }); return; }
    if (!entry || entry.id !== message.id) return;
    // A send on its way is not taken back by the page going on: the plugin's own record says what became of it.
    if (message.type === "send-card-close") close();
    else { entry.box = message.box; entry.area.layout(message.box); }
  };
}

/** The page's half: a place, what waits, and whether the person decided. */
export function childSendCard(port: MessagePort, scope: FrameScope) {
  type Asked = UiSendCardTarget & { readonly grants?: true };
  const ask = childFramedAreaRequest<Asked, UiSendCardOutcome, SendCardUp, SendCardDown>(port, scope, {
    prefix: "send-card-", unavailable: UNAVAILABLE, closedMessage: "Card closed", replaceAll: true, restoreLabel: true,
    makeOpen: (id, { action, request_id, grants, drops }) => ({ type: "send-card-open", id, target: { action, request_id }, ...(grants ? { grants } : {}), ...(drops ? { drops } : {}) }),
    makeLayout: (id, box) => ({ type: "send-card-layout", id, box }),
    makeClose: id => ({ type: "send-card-close", id }),
    onShown: (element, { label }) => { element.setAttribute("role", "note"); element.setAttribute("aria-label", String(label)); },
    normalizeOutcome: outcome => ({ status: outcome.status === "decided" ? "decided" : "declined" }),
  });
  const grantCard: typeof ask = (place, target: UiGrantCardTarget, options) => ask(place, { ...target, grants: true }, options);
  return { sendCard: ask, grantCard };
}
