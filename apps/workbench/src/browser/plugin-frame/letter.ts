import type { UiLetterCard, UiLetterDraft, UiLetterOptions, UiLetterOutcome } from "@molis-ai/molis-work-contracts/platform/ui";
import { isLetterAddress, LETTER_CARD_HEIGHTS, letterCardFoot, letterCardHtml, letterRecipients, type LetterStage } from "../../letter-card.js";
import { childFramedAreaRequest, FRAMED_AREA_STEADY_MS, gateFramedAreaPress, type FramedArea, type PageFramedAreas } from "./framed-area.js";
import { isSafePositiveId } from "./port-rpc.js";
import type { FrameScope, LetterDown, LetterUp, Translate } from "./types.js";

const UNAVAILABLE = "Unavailable";
const FIELDS = ["to", "subject", "text"] as const;
interface Recent { readonly state: "sending" | "checking" | "sent"; readonly to: string; readonly subject: string; readonly pressed_at: string }
const ALREADY = { sent: "workbench.letter-card.already-sent", sending: "workbench.letter-card.already-leaving", checking: "workbench.letter-card.already-unconfirmed" } as const;
interface Mailbox { readonly capability_id: string; readonly provider_id: string; readonly service_id: string; readonly account: string; readonly label: string }

/** Exactly these words of a letter, as text; anything else in the message makes it no letter. */
function letterWords<Name extends (typeof FIELDS)[number]>(value: unknown, names: readonly Name[]): Pick<UiLetterDraft, Name> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const words = value as Record<string, unknown>;
  return Object.keys(words).length === names.length && names.every(name => typeof words[name] === "string") ? words as Pick<UiLetterDraft, Name> : null;
}

/** A send whose answer never came, or came unreadable, may have gone out. Only a refusal the Host itself worded says that it did not. */
function maybeSent(error: unknown): boolean {
  const { code, status, recovery } = error as { code?: string; status?: number; recovery?: string };
  return code === "actions.outcome_unknown" || recovery === "check_result" || !(typeof status === "number" && status >= 400);
}

interface Entry {
  readonly id: number; readonly area: FramedArea; readonly heights: { narrow: number; wide: number };
  draft: UiLetterDraft; stage: LetterStage; note: string; failure?: unknown; accounts: readonly Mailbox[]; recent: readonly Recent[]; chosen: number;
  services: readonly { service_id: string; title: string }[]; repair?: string; recipients: readonly string[]; written: boolean; undrawn: boolean; drawFrame?: number; changedAt: number; pressedAt: number;
}

/**
 * The shell's half: one letter at a time on a page. The page's words count only until the person writes; a change of them holds Send for the
 * steady time, so nobody presses it on words that were not there a moment ago.
 */
export function pageLetter(port: MessagePort, scope: FrameScope, areas: PageFramedAreas, pageId: string, route: (path: string) => string, t: Translate, owner: string,
  trip: (service_id: string, slot: null, back: () => void) => void) {
  let entry: Entry | null = null;
  const send = (kind: string, id: number, more: object = {}) => { if (scope.alive) port.postMessage({ type: "letter-" + kind, id, ...more } as LetterDown); };
  const ask = <T>(body: Record<string, unknown>) => molisWorkRequest<T>(route("/api/host/plugin-page-letter"), { body, headers: { "x-molis-context-page": pageId }, scope });
  const field = (own: Entry, name: string) => own.area.surface?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-letter="${name}"]`) ?? null;
  const fill = (own: Entry) => {
    for (const name of FIELDS) { const input = field(own, name); if (input && input.value !== own.draft[name]) input.value = own.draft[name]; }
    // Every address shows: the field grows with them, and past three lines it scrolls while Send still counts them.
    const to = field(own, "to");
    if (to) window.molisFit?.(to as HTMLTextAreaElement);
  };
  const foot = (own: Entry) => {
    const part = own.area.surface?.querySelector<HTMLElement>("[data-letter-foot]");
    if (!part) return;
    const held = part.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.framedControl : undefined;
    part.innerHTML = letterCardFoot(t, own);
    if (own.failure) { const note = part.querySelector("[data-letter-note]"); if (note) molisWorkRequest.show(note, own.failure, own.note); }
    if (held) part.querySelector<HTMLElement>(`[data-framed-control="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    for (const name of FIELDS) { const input = field(own, name); if (input) input.readOnly = own.stage === "sending"; }
  };
  const say = (own: Entry, stage: LetterStage, note = "", failure?: unknown) => { Object.assign(own, { stage, note, failure }); if (stage !== "failed") own.repair = undefined; if (entry === own) foot(own); };
  /** What the person last sent from this plugin to someone this letter goes to: said while it still does, so nobody is written to twice unawares. */
  const already = (own: Entry) => {
    const last = own.recent.find(({ to }) => letterRecipients(to).some(address => own.recipients.includes(address)));
    return last ? t(ALREADY[last.state], { to: last.to, subject: last.subject, at: format.date(last.pressed_at, "datetime") }) : "";
  };
  const close = (error?: string) => {
    if (!entry) return;
    const own = entry;
    entry = null;
    if (own.drawFrame !== undefined) { cancelAnimationFrame(own.drawFrame); own.drawFrame = undefined; }
    own.area.close();
    // A letter on its way cannot be called back: the page still hears what became of it (`deliver`).
    if (error && own.stage !== "sending") send("done", own.id, { error });
  };
  scope.own(() => close());

  const read = async (own: Entry) => {
    say(own, "asking");
    try {
      const { accounts, recent, services } = await ask<{ accounts: Mailbox[]; recent: Recent[]; services: Entry["services"] }>({ operation: "read" });
      if (entry !== own) return;
      Object.assign(own, { accounts, recent, services, chosen: Math.min(own.chosen, Math.max(0, accounts.length - 1)) });
      say(own, accounts.length ? "ready" : "none", accounts.length ? already(own) : "");
      own.area.unread();
    } catch (error) { if (entry === own && (error as { name?: string }).name !== "AbortError") say(own, "failed", t("workbench.letter-card.mailboxes-unread"), error); }
  };
  const deliver = async (own: Entry) => {
    const mailbox = own.accounts[own.chosen];
    if (!mailbox) { await read(own); return; }
    if (!own.recipients.length || !own.recipients.every(isLetterAddress)) { say(own, own.stage, t("workbench.letter-card.check-address")); field(own, "to")?.focus(); return; }
    if (!own.draft.text.trim()) { say(own, own.stage, t("workbench.letter-card.nothing-written")); field(own, "text")?.focus(); return; }
    const letter = { ...own.draft, to: own.recipients.join(", ") };
    say(own, "sending");
    send("sending", own.id, { on: true });
    try {
      await ask({ operation: "send", capability_id: mailbox.capability_id, provider_id: mailbox.provider_id, account: mailbox.account, ...letter });
      send("done", own.id, { outcome: { status: "sent", letter } satisfies UiLetterOutcome });
      if (entry !== own) return;
      own.heights.narrow = own.heights.wide = LETTER_CARD_HEIGHTS.line;
      Object.assign(own, { stage: "sent", note: t("workbench.letter-card.sent", { to: letter.to }) });
      own.area.redraw(letterCardHtml(t, own));
    } catch (error) {
      if (entry !== own) { send("done", own.id, { error: UNAVAILABLE }); return; }
      // No answer after the letter left is not a failure: sending again could send it twice, so the person looks first.
      const { code } = error as { code?: string }, unsure = maybeSent(error);
      send("sending", own.id, { on: false });
      own.repair = code === "service.scope_required" || code === "service.reauth_required" ? mailbox.service_id : undefined;
      say(own, unsure ? "unsure" : "failed", t(unsure ? "workbench.letter-card.outcome-unknown" : "workbench.letter-card.not-sent"), unsure ? undefined : error);
    }
  };
  const press = (own: Entry, event: MouseEvent) => {
    const control = (event.target as Element).closest("[data-framed-control]");
    const name = gateFramedAreaPress(event, own.area, () => entry === own && own.stage !== "sending" && !control?.hasAttribute("disabled"), () => send("reveal", own.id), reason => {
      say(own, own.stage, t(reason === "moved" ? "common.connection-need.just-moved-press-again" : "common.connection-need.show-whole-area-first"));
    });
    if (!name) return;
    if (name === "copy") void navigator.clipboard.writeText(own.draft.text).then(() => say(own, own.stage, t("workbench.letter-card.copied")), () => say(own, own.stage, t("workbench.letter-card.not-copied")));
    else if (name.startsWith("connect:")) trip(name.slice("connect:".length), null, () => { if (entry === own) void read(own); });
    else if (name === "send") {
      // By when the press was made: a busy shell can get to it long after, or the button is held down while the page changes the words, and the person had not read them.
      if (own.undrawn || (event.detail === 0 ? event.timeStamp : own.pressedAt) - own.changedAt < FRAMED_AREA_STEADY_MS) { say(own, own.stage, t("workbench.letter-card.just-changed")); return; }
      void deliver(own);
    }
  };

  const open = (message: Extract<LetterUp, { type: "letter-open" }>) => {
    const draft = letterWords(message.draft, FIELDS);
    if (!draft || !scope.visible) { send("done", message.id, { error: UNAVAILABLE }); return; }
    close("AbortError");
    const heights = { narrow: LETTER_CARD_HEIGHTS.narrow, wide: LETTER_CARD_HEIGHTS.wide } as { narrow: number; wide: number };
    const area = areas.open({ heights, onHeight: height => send("size", message.id, { height }), mount(surface) {
      surface.className = "mw-platform-area letter-area";
      surface.dataset.letterArea = "";
      surface.setAttribute("aria-label", t("workbench.letter-card.label", { owner }));
      surface.addEventListener("pointerdown", event => { if (event.isTrusted) own.pressedAt = event.timeStamp; });
      surface.addEventListener("click", event => press(own, event));
      surface.addEventListener("change", event => { const picked = (event.target as Element).closest<HTMLSelectElement>("[data-letter-account]"); if (picked) own.chosen = Number(picked.value); });
      surface.addEventListener("input", event => {
        const name = (event.target as HTMLElement).dataset.letter as (typeof FIELDS)[number] | undefined;
        if (!name) return;
        own.draft = { ...own.draft, [name]: (event.target as HTMLInputElement).value };
        const before = own.recipients.join();
        // An address the person corrects is not yet a letter of theirs: the draft may still come.
        if (name !== "to") own.written = Boolean(own.draft.subject || own.draft.text);
        else own.recipients = letterRecipients(own.draft.to);
        if (own.stage !== "failed" && own.stage !== "unsure" && (own.note || before !== own.recipients.join())) say(own, own.stage, own.stage === "ready" ? already(own) : "");
        send("edit", own.id, { draft: own.draft, written: own.written });
      });
      surface.innerHTML = letterCardHtml(t, own);
      fill(own);
      foot(own);
    } });
    const own: Entry = entry = { id: message.id, area, heights, draft, stage: "asking", note: "", accounts: [], recent: [], chosen: 0, services: [], recipients: letterRecipients(draft.to), written: false, undrawn: false, changedAt: performance.now(), pressedAt: -Infinity };
    send("shown", own.id);
    void read(own);
  };
  return (message: LetterUp) => {
    if (!message || !isSafePositiveId(message.id)) return;
    if (message.type === "letter-open") { open(message); return; }
    if (!entry || entry.id !== message.id) return;
    if (message.type === "letter-close") close();
    else if (message.type === "letter-layout") entry.area.layout(message.box);
    else if (message.type === "letter-update") {
      const words = letterWords(message.draft, ["subject", "text"]);
      if (!words || entry.written || entry.stage === "sending" || entry.stage === "sent") return;
      const own = entry;
      own.draft = { ...own.draft, ...words };
      own.changedAt = performance.now();
      own.undrawn = true;
      fill(own);
      if (own.drawFrame !== undefined) cancelAnimationFrame(own.drawFrame);
      own.drawFrame = requestAnimationFrame(() => {
        own.drawFrame = undefined;
        if (entry !== own) return;
        own.undrawn = false;
        if (!own.written) own.changedAt = performance.now();
      });
    }
  };
}

/** The page's half: a place, words to begin with, and what became of the letter. */
export function childLetter(port: MessagePort, scope: FrameScope): (place: Element, draft: UiLetterDraft, options?: UiLetterOptions) => UiLetterCard {
  const editing = new Map<number, (draft: UiLetterDraft, written: boolean) => void>(), leaving = new Map<number, { resolve(outcome: UiLetterOutcome): void; reject(error: Error): void } | null>();
  const watching = new Map<number, (sending: boolean) => void>();
  let opened = 0;
  const plain = ({ letter }: UiLetterOutcome): UiLetterOutcome => ({ status: "sent", letter: { to: String(letter.to), subject: String(letter.subject), text: String(letter.text) } });
  port.addEventListener("message", ({ data }: MessageEvent<LetterDown>) => {
    if (data.type === "letter-edit") editing.get(data.id)?.(data.draft, data.written);
    else if (data.type === "letter-sending") { if (data.on) leaving.set(data.id, null); else leaving.delete(data.id); watching.get(data.id)?.(data.on); }
    else if (data.type === "letter-done") {
      const waiter = leaving.get(data.id);
      leaving.delete(data.id);
      if (data.outcome) waiter?.resolve(plain(data.outcome)); else waiter?.reject(new Error(UNAVAILABLE));
    }
  });
  const ask = childFramedAreaRequest<UiLetterDraft, UiLetterOutcome, LetterUp, LetterDown>(port, scope, {
    prefix: "letter-", unavailable: UNAVAILABLE, closedMessage: "Card closed", replaceAll: true, restoreLabel: true,
    makeOpen: (id, draft) => { opened = id; return { type: "letter-open", id, draft: { to: draft.to, subject: draft.subject, text: draft.text } }; },
    makeLayout: (id, box) => ({ type: "letter-layout", id, box }),
    makeClose: id => { editing.delete(id); watching.delete(id); return { type: "letter-close", id }; },
    onShown: element => { element.setAttribute("role", "note"); element.setAttribute("aria-label", globalThis.t.text("workbench.letter-card.place")); },
    normalizeOutcome: plain,
  });
  return (place, draft, options = {}) => {
    const asked = ask(place, draft, options.signal ? { signal: options.signal } : {}), id = opened;
    // Closed while the letter was on its way: the page waits for what became of it all the same.
    const sent = asked.catch((error: Error) => leaving.has(id) ? new Promise<UiLetterOutcome>((resolve, reject) => leaving.set(id, { resolve, reject })) : Promise.reject(error));
    if (options.onEdit) editing.set(id, options.onEdit);
    if (options.onSending) watching.set(id, options.onSending);
    return { sent, update: words => { if (scope.alive) port.postMessage({ type: "letter-update", id, draft: words } satisfies LetterUp); } };
  };
}
