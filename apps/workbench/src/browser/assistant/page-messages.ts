import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ASSISTANT_HAND_EVENT, type AssistantHandTo, type AssistantMaterial, type AssistantPluginMessage } from "@molis-ai/molis-work-contracts/services/assistant";
import { requestTransfer } from "../shell/spatial-transfer.js";
import type { createComposer } from "./composer.js";
import type { createDrafts } from "./drafts.js";
import type { createHead, createInfo } from "./head.js";
import type { createMaterials } from "./materials.js";
import { typeableOrCap, uuid, workApiPath } from "./stage.js";
import type { createThreadReply } from "./thread-reply.js";
import type { Api, Display, Editor, Host, PageMessage, ReadText, Round, Selection, Session, Subject, Tray, View } from "./types.js";
import type { createWorks } from "./works.js";

export type { PageMessage };

// Assistant requests accept 8–80 [A-Za-z0-9-] key characters. Hash any key outside that shape into a separate namespace.
export const pageRequestKey = async (id: string) => {
  const key = "msg-" + id;
  if (/^[A-Za-z0-9-]{8,80}$/.test(key)) return key;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(id)));
  return "msgv1-" + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

type Incoming = AssistantPluginMessage;
type OpenMaterial = PageMessage["materials"][number] & { ref?: MaterialRef; subject?: Subject };
type Open = Pick<Incoming, "source" | "object" | "work_id"> & {
  /** A workspace navigation still belongs to its focused pane after an asynchronous lookup. */
  atOrigin?: () => boolean;
  /** Of `work_id`: the round to show it from. */ run_id?: string; new?: boolean; open?: boolean; /** The box turns to the Assistant when a page has it. */ ask?: boolean; materials?: OpenMaterial[]; files?: File[]; /** Called with the way to take what came back out, while it is still unsent, and how much of it was new. */ placed?: (undo: () => void, added: number) => void };

interface Options {
  threadReply: ReturnType<typeof createThreadReply>; display: Display; editorState: Editor;
  readText: ReadText; host: Host; targeting: Selection; setWords: (text: string) => void;
  composer: ReturnType<typeof createComposer>; listing: ReturnType<typeof createWorks>;
  drafts?: Pick<ReturnType<typeof createDrafts>, "draftFor">;
  switchTo: (id: string | null) => Promise<void>; heading: ReturnType<typeof createHead>;
  setPanel: (open: boolean) => void; info: ReturnType<typeof createInfo>; input: HTMLTextAreaElement;
  tray: Tray; materials: ReturnType<typeof createMaterials>; reload: () => Promise<void>;
  refresh: () => Promise<void>; poll: () => void; api: Api; session: Session;
  showRound(run: string): void;
  /** The role of the space in front, which may be another one now. */
  readRole(): void;
  adoptView(workId: string, view: View): boolean; showWorkError(workId: string, error: unknown): void;
}

const webAddress = (value: unknown) => { try { return typeof value === "string" && ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; } };

function tidySource(raw: Incoming["source"] | undefined) {
  if (!raw || typeof raw.surface !== "string" || !raw.surface) return null;
  return { surface: raw.surface, title: typeof raw.title === "string" && raw.title ? raw.title : raw.surface, ...(typeof raw.plugin_id === "string" && raw.plugin_id ? { plugin_id: raw.plugin_id } : {}) };
}

function appendOpenMaterials(tray: Tray, detail: Partial<Open>, source: ReturnType<typeof tidySource>, tidyMessage: (raw: Incoming) => PageMessage | null) {
  const object = tidyMessage({ message_id: "open", purpose: "delegate", source: { surface: "page" }, object: detail.object })?.object;
  const sameRef = (a: unknown, b: unknown) => a && b && JSON.stringify(a) === JSON.stringify(b);
  const brought = Array.isArray(detail.materials) ? detail.materials.filter((item) => item && typeof item.title === "string" && (typeof item.text === "string" && item.text
    || item.ref && typeof item.ref === "object" && item.ref.subject && item.ref.pin && !tray.files.some((file) => sameRef(file.reference && "material" in file.reference && file.reference.material, item.ref))
    || item.subject && !tray.files.some((file) => file.reference && "subject" in file.reference && file.reference.subject.kind === item.subject!.kind && file.reference.subject.id === item.subject!.id))) : [];
  brought.forEach((item) => {
    if (item.ref) { const { kind, id } = item.ref.subject; tray.files.push({ material_id: "mat-" + uuid(), kind: "object", title: item.title, explicit: true, reference: { material: item.ref }, object: { kind, id, title: item.title }, ...(source ? { source } : {}) }); }
    else if (item.subject) { const { kind, id } = item.subject; tray.files.push({ material_id: "kn-" + uuid(), kind: "object", title: item.title, explicit: true, reference: { subject: { kind, id } }, object: { kind, id, title: item.title }, ...(source ? { source } : {}) }); }
    else tray.files.push({ material_id: "open-" + uuid(), kind: "text", title: item.title, text: item.text, explicit: true, ...(webAddress(item.url) ? { url: item.url } : {}), ...(source ? { source } : {}), ...(object ? { object } : {}) });
  });
  return brought.length;
}

export function createPageMessages(options: Options) {
  const { threadReply, display, editorState, readText, host, targeting, setWords, composer, listing, switchTo, heading, setPanel, info, input, tray, materials, reload, refresh, poll, api, session, adoptView, showWorkError, showRound, readRole } = options;
  const heard = new Set();
  const tidyMessage = (raw: Incoming): PageMessage | null => {
    if (!raw || typeof raw !== "object" || typeof raw.message_id !== "string" || !raw.message_id) return null;
    if (!["background", "change", "suggest", "delegate", "reply"].includes(raw.purpose)) return null;
    const source = tidySource(raw.source); if (!source) return null;
    const object = raw.object && typeof raw.object.kind === "string" && typeof raw.object.id === "string" && raw.object.kind && raw.object.id
      ? Object.assign({ kind: raw.object.kind, id: raw.object.id }, typeof raw.object.title === "string" ? { title: raw.object.title } : {}, typeof raw.object.version === "number" || typeof raw.object.version === "string" ? { version: raw.object.version } : {}) : null;
    const mats = Array.isArray(raw.materials) ? raw.materials.filter((item) => item && typeof item.title === "string" && typeof item.text === "string" && item.text).map((item) => ({ title: item.title, text: item.text, ...(webAddress(item.url) ? { url: item.url } : {}) })) : [];
    return { message_id: raw.message_id, purpose: raw.purpose, source, object, text: typeof raw.text === "string" ? raw.text.trim() : "", materials: mats,
      work_id: typeof raw.work_id === "string" && raw.work_id ? raw.work_id : null, thread: threadReply.tidyThread(raw.thread) };
  };
  const carried = (message: PageMessage) => {
    const items: PageMessage["materials"] = message.materials.length || !message.object ? message.materials : [{ kind: "object", title: message.object.title || message.object.id }];
    return items.map((item, index): AssistantMaterial => {
      const material: AssistantMaterial = { material_id: "msg-" + message.message_id + "-" + index, kind: item.kind || "text", title: item.title, text: item.text, explicit: true, source: message.source, ...(message.object ? { object: message.object } : {}), ...(item.url ? { url: item.url } : {}) };
      if (message.purpose === "delegate" && message.object) tray.delegatedMaterials.add(material);
      return material;
    });
  };
  const bring = (message: PageMessage) => { for (const material of carried(message)) if (!tray.files.some(file => file.material_id === material.material_id)) tray.files.push(material); materials.paintMats(); };
  const bringRound = (round: Round) => {
    for (const item of round.materials) {
      const object = item.object;
      if (!object || item.draft || tray.files.some(file => file.object?.kind === object.kind && file.object?.id === object.id && file.object?.version === object.version)) continue;
      tray.files.push({ ...item, explicit: true });
    }
    materials.paintMats();
  };
  const showOffer = (message: PageMessage, unconfirmed: boolean) => display.stepRow?.offer(message, unconfirmed);
  const samePlace = () => { const revision = tray.materialRevision, project = session.project?.id, page = editorState.boundPage; return () => !session.signal.aborted && project === session.project?.id && page === editorState.boundPage && tray.materialRevision === revision; };
  const listed = (id: string) => session.works.some(work => work.work_id === id);
  const findWork = async (id: string, atOrigin?: () => boolean) => {
    const current = samePlace();
    await listing.loadWorks(true);
    if (!current() || (typeof atOrigin === "function" && !atOrigin())) return false;
    if (listed(id)) return true;
    const apart = listing.problem() ? undefined : await api(workApiPath(id)).then(({ work }) => work.unlisted && work, () => undefined);
    if (!current() || (typeof atOrigin === "function" && !atOrigin())) return false;
    if (apart) { if (!listed(id)) session.works.unshift(apart); return true; }
    host.showToast?.(readText(listing.problem() ? "workbench.assistant-list.failed" : "workbench.assistant-stream.closed"), true);
    return false;
  };
  /** Suggestions put back because the draft they would join could not be read: it is read again when one is taken again. */
  const unread = new WeakSet<PageMessage>();
  const take = async (message: PageMessage, fill: (text: string) => void, unconfirmed = false) => {
    if (message.work_id && !listed(message.work_id) && !await findWork(message.work_id)) return;
    if (message.work_id) { composer.askAssistant(); const opened = switchTo(message.work_id), current = samePlace(); await opened; if (!current()) return; }
    const current = samePlace(), written = message.work_id || unread.has(message) ? await composer.unsent() : input.value; if (!current()) return;
    if (written === null) { unread.add(message); host.showToast?.(readText("workbench.assistant-send.draft-unread"), true); showOffer(message, unconfirmed); return; }
    bring(message); if (message.text) fill(written ? written + "\n" + message.text : message.text); setPanel(true); typeableOrCap(input, session.signal);
  };
  const delegate = async (message: PageMessage) => {
    if (editorState.sending) { showOffer(message, false); return; }
    if (message.work_id && !listed(message.work_id) && !await findWork(message.work_id)) return;
    if (message.work_id) composer.askAssistant();
    // Opening binds the destination draft synchronously. Watch for later switches while it loads.
    const opened = message.work_id ? switchTo(message.work_id) : heading.aboutObject(message.object), current = samePlace();
    await opened; if (!current()) return;
    const named = message.text ? await pageRequestKey(message.message_id) : undefined; if (!current()) return;
    if (!message.text) { bring(message); setPanel(true); input.focus(); return; }
    if (editorState.sending || composer.checkingReceipt()) { showOffer(message, false); return; }
    void composer.say(message.text, { named, written_by: "page", context: { source: message.source, captured_at: new Date().toISOString() }, materials: carried(message) });
  };
  /**
   * A new conversation that names somebody to hand to, for the person to look over and send: naming them is no yes (decision 129 ③). What they had
   * written there and not sent stays, before it, and so does what they had set for the next conversation: 无痕, and a role turned off in that space.
   */
  const hand = async ({ name, text = "", personal, about }: AssistantHandTo) => {
    composer.askAssistant();
    const scope = personal || !session.project ? "personal" : "project", elsewhere = scope !== targeting.nextScope;
    if (elsewhere) { targeting.nextScope = scope; targeting.nextChar = undefined; }
    const started = heading.startNew(true), current = samePlace();
    if (elsewhere) readRole();
    await started; if (!current()) return;
    const written = await composer.unsent(); if (!current()) return;
    if (written === null) { host.showToast?.(readText("workbench.assistant-send.draft-unread"), true); return; }
    composer.name(name);
    const message = about && tidyMessage({ ...about, message_id: uuid(), purpose: "delegate" });
    if (message) bring(message);
    const shown = !text && written && composer.namedIn(written).some(one => one.id === name.id && one.title === name.title);
    setWords(shown ? written : (written.trim() ? written + "\n" : "") + "@" + name.title + " " + text);
    setPanel(true); typeableOrCap(input, session.signal);
  };
  // Until the first receipt arrives, the new draft still belongs to the message on its way.
  const canHand = (sending: boolean, unsure = composer.checkingReceipt()) => {
    if (!sending && !unsure) return true;
    host.showToast?.(readText(unsure ? "workbench.assistant-send.pending-request" : "workbench.assistant-send.one-at-a-time"));
    return false;
  };
  document.addEventListener(ASSISTANT_HAND_EVENT, (event) => {
    if (!canHand(!!editorState.sending)) return;
    event.preventDefault(); void hand((event as CustomEvent<AssistantHandTo>).detail);
  }, { signal: session.signal });
  document.addEventListener("molis:assistant-open", async (event) => {
    const raw = (event as CustomEvent<Open>).detail, detail: Partial<Open> = raw && typeof raw === "object" ? raw : {}, before = document.activeElement;
    const named = typeof detail.work_id === "string" && detail.work_id ? detail.work_id : "";
    const files = Array.isArray(detail.files) ? detail.files : [];
    const hasMaterials = Array.isArray(detail.materials) && detail.materials.length > 0;
    const hasBrought = hasMaterials || files.length > 0;
    if (named) { if (!listed(named) && !await findWork(named, detail.atOrigin)) return; composer.askAssistant(); const run = typeof detail.run_id === "string" && detail.run_id; void (named === session.curId ? reload().then(poll) : switchTo(named)).then(() => { if (run && session.curId === named) showRound(run); }); }
    else if (detail.new === true) {
      const newDraft = options.drafts
        ? { sending: Boolean(options.drafts.draftFor(null).sending), checkingReceipt: composer.checkingReceipt("new") }
        : session.newDraftStatus?.();
      if (hasBrought && newDraft) {
        // Check the new-conversation draft without switching views or clearing done-when when handoff must be refused.
        if (!canHand(newDraft.sending, newDraft.checkingReceipt)) return;
        void heading.startNew(true);
      } else {
        // startNew binds the destination draft synchronously, even when another conversation was in front.
        void heading.startNew(hasBrought);
        if (hasBrought && !canHand(!!composer.getDraft()?.sending)) return;
      }
    } else if (detail.ask || hasBrought) composer.askAssistant();
    const source = tidySource(detail.source);
    const held = tray.files.length, count = appendOpenMaterials(tray, detail, source, tidyMessage);
    const put = tray.files.slice(held);
    if (count) tray.sel = null; materials.paintMats();
    // The message box reads files like any given to it; only this window itself can hand one over. Cancelling says it has what came.
    const placed = typeof detail.placed === "function" ? detail.placed : null;
    const brought = placed && files.length ? composer.bringFiles(files) : null, attached = placed ? !!brought?.added : files.length > 0 && composer.addFiles(files);
    if (count || attached) event.preventDefault();
    // Said also when nothing of it was new: what was let go is in the message already.
    if (count || brought || detail.materials?.length) placed?.(() => {
      for (const one of put) { const at = tray.files.indexOf(one); if (at >= 0) tray.files.splice(at, 1); }
      brought?.undo();
      materials.paintMats();
    }, count + (brought?.added ?? 0));
    if (count && source?.surface !== "knowledge") requestTransfer({ to: { kind: "assistant-composer" }, count });
    if (detail.open !== false) setPanel(true);
    if (detail.open !== false && (document.activeElement === before || document.activeElement === document.body) && (!info.detailsPane || info.detailsPane.hidden || !info.detailsPane.contains(document.activeElement))) typeableOrCap(input, session.signal);
  }, { signal: session.signal });
  window.addEventListener("molis:assistant-message", (event) => {
    const message = tidyMessage((event as CustomEvent<Incoming>).detail); if (!message || heard.has(message.message_id)) return; heard.add(message.message_id);
    if (message.purpose === "background") { tray.background = message; materials.paintMats(); return; }
    if (message.purpose === "change") { if (!message.object) return; materials.forgetRelated(message.object); materials.paintMats(); if (session.view && materials.belongsToWork(message.object)) void refresh(); return; }
    if (message.purpose === "suggest") { showOffer(message, false); return; }
    if (message.purpose === "delegate") { if (navigator.userActivation?.isActive) void delegate(message); else showOffer(message, true); return; }
    if (message.purpose === "reply") { const id = message.work_id; if (!id || !message.object) return; void api(workApiPath(id, "/results"), "POST", { object: message.object, source: message.source }).then(res => adoptView(id, res), error => showWorkError(id, error)); }
  }, { signal: session.signal });
  return { tidyMessage, take, bringRound, delegate };
}
