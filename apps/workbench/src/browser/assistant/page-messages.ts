import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type {
  AssistantWork, AssistantPluginMessage, AssistantObjectRef, AssistantMaterial,
} from "@molis-ai/molis-work-contracts/services/assistant";
import type { createChoosers } from "./choosers.js";
import type { createComposer } from "./composer.js";
import type { createHead } from "./head.js";
import type { createInfo } from "./info.js";
import type { createMaterials } from "./materials.js";
import type { createThreadReply } from "./thread-reply.js";
import type { ReadText, Host, View, Session, Selection, Display, Editor, Tray, Api, Subject, Round } from "./types.js";
import { typeableOrCap } from "./stage.js";
import type { createWorks } from "./works.js";
import { requestTransfer } from "../shell/spatial-transfer.js";

// Assistant requests accept 8–80 [A-Za-z0-9-] key characters. Hash any key outside that shape into a separate namespace.
export const pageRequestKey = async (id: string) => {
  const key = "msg-" + id;
  if (/^[A-Za-z0-9-]{8,80}$/.test(key)) return key;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(id)));
  return "msgv1-" + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

type Incoming = Omit<AssistantPluginMessage, "executor"> & { executor?: string };
type Material = { kind?: "object"; title: string; text?: string; url?: string };
export interface PageMessage {
  message_id: string; purpose: Incoming["purpose"]; source: Incoming["source"] & { title: string };
  object: AssistantObjectRef | null; thread: NonNullable<Incoming["thread"]> | null;
  materials: Material[]; text: string; work_id: string | null; executor: string | null;
}
type Open = Pick<Incoming, "source" | "object" | "work_id"> & {
  new?: boolean; open?: boolean; materials?: (Material & { ref?: MaterialRef; subject?: Subject })[];
};
interface Options {
  threadReply: ReturnType<typeof createThreadReply>;
  display: Display;
  editorState: Editor;
  getWork: () => AssistantWork | null;
  choices: ReturnType<typeof createChoosers>;
  readText: ReadText;
  host: Host;
  targeting: Selection;
  paintAim: (sync?: boolean) => void;
  composer: ReturnType<typeof createComposer>;
  listing: ReturnType<typeof createWorks>;
  switchTo: (id: string | null) => Promise<void>;
  heading: ReturnType<typeof createHead>;
  setPanel: (open: boolean) => void;
  info: ReturnType<typeof createInfo>;
  input: HTMLTextAreaElement;
  tray: Tray;
  materials: ReturnType<typeof createMaterials>;
  reload: () => Promise<void>;
  refresh: () => Promise<void>;
  poll: () => void;
  api: Api;
  session: Session;
  adoptView(workId: string, view: View): boolean;
  showWorkError(workId: string, error: unknown): void;
}

export function createPageMessages({
  threadReply, display, editorState, getWork, choices, readText, host, targeting, paintAim, composer, listing,
  switchTo, heading, setPanel, info, input, tray, materials, reload, refresh, poll, api, session, adoptView, showWorkError,
}: Options) {
  /* ─── What plugin pages tell the Assistant (spec 8.3): by purpose, never by wording ───────────────────────── */
  const heard = new Set();
  const webAddress = (value: unknown) => { try { return typeof value === "string" && ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; } };
  const tidyMessage = (raw: Incoming): PageMessage | null => {
    if (!raw || typeof raw !== "object" || typeof raw.message_id !== "string" || !raw.message_id) return null;
    if (!["background", "change", "suggest", "delegate", "reply"].includes(raw.purpose)) return null;
    if (!raw.source || typeof raw.source.surface !== "string" || !raw.source.surface) return null;
    const source = { surface: raw.source.surface, title: typeof raw.source.title === "string" && raw.source.title ? raw.source.title : raw.source.surface, ...(typeof raw.source.plugin_id === "string" && raw.source.plugin_id ? { plugin_id: raw.source.plugin_id } : {}) };
    const object = raw.object && typeof raw.object.kind === "string" && typeof raw.object.id === "string" && raw.object.kind && raw.object.id
      ? Object.assign({ kind: raw.object.kind, id: raw.object.id }, typeof raw.object.title === "string" ? { title: raw.object.title } : {},
        typeof raw.object.version === "number" || typeof raw.object.version === "string" ? { version: raw.object.version } : {}) : null;
    const mats = Array.isArray(raw.materials) ? raw.materials.filter((item) => item && typeof item.title === "string" && typeof item.text === "string" && item.text)
      .map((item) => ({ title: item.title, text: item.text, ...(webAddress(item.url) ? { url: item.url } : {}) })) : [];
    return { message_id: raw.message_id, purpose: raw.purpose, source, object, text: typeof raw.text === "string" ? raw.text.trim() : "", materials:mats,
      work_id: typeof raw.work_id === "string" && raw.work_id ? raw.work_id : null, executor: typeof raw.executor === "string" && raw.executor ? raw.executor : null, thread: threadReply.tidyThread(raw.thread) };
  };

  const carried = (message: PageMessage) => {
    const items: Material[] = message.materials.length || !message.object ? message.materials : [{ kind: "object", title: message.object.title || message.object.id }];
    return items.map((item, index): AssistantMaterial => {
      const material: AssistantMaterial = {
        material_id: "msg-" + message.message_id + "-" + index, kind: item.kind || "text", title: item.title, text: item.text,
        explicit: true, source: message.source, ...(message.object ? { object: message.object } : {}), ...(item.url ? { url: item.url } : {}),
      };
      if (message.purpose === "delegate" && message.object) tray.delegatedMaterials.add(material);
      return material;
    });
  };
  const bring = (message: PageMessage) => {
    for (const material of carried(message)) {
      if (!tray.files.some(file => file.material_id === material.material_id)) tray.files.push(material);
    }
    materials.paintMats();
  };
  /**
   * A round taken up again: the materials it named by an object go back on the tray. A pasted one is not kept by the round, and a
   * draft the round read is the draft as it was then: neither comes back.
   */
  const bringRound = (round: Round) => {
    for (const item of round.materials) {
      const object = item.object;
      if (!object || item.draft || tray.files.some(file => file.object?.kind === object.kind && file.object?.id === object.id && file.object?.version === object.version)) continue;
      tray.files.push({ ...item, explicit: true });
    }
    materials.paintMats();
  };
  const showOffer = (message: PageMessage, unconfirmed: boolean) => display.stepRow?.offer(message, unconfirmed);
  const samePlace = () => {
    const revision = tray.materialRevision, project = session.project?.id, page = editorState.boundPage;
    return () => !session.signal.aborted && project === session.project?.id && page === editorState.boundPage && tray.materialRevision === revision;
  };
  const listed = (id: string) => session.works.some(work => work.work_id === id);
  const findWork = async (id: string) => {
    const current = samePlace();
    await listing.loadWorks(true);
    if (!current()) return false;
    if (listed(id)) return true;
    host.showToast?.(readText(listing.problem() ? "workbench.assistant-list.failed" : "workbench.assistant-stream.closed"), true);
    return false;
  };
  const take = async (message: PageMessage, fill: (text: string) => void) => {
    if (message.work_id) {
      if (!listed(message.work_id) && !await findWork(message.work_id)) return;
      composer.askAssistant();
      const opened = switchTo(message.work_id), current = samePlace();
      await opened;
      if (!current()) return;
    }
    bring(message);
    if (message.text) fill(input.value ? input.value + "\n" + message.text : message.text);
    setPanel(true);
    typeableOrCap(input, session.signal);
  };
  const delegate = async (message: PageMessage) => {
    if (editorState.sending) { showOffer(message, false); return; }
    if (message.work_id && !listed(message.work_id) && !await findWork(message.work_id)) return;
    if (message.work_id) composer.askAssistant();
    const opened = message.work_id ? switchTo(message.work_id) : heading.aboutObject(message.object);
    let current = samePlace();
    await opened;
    if (!current()) return;
    const named = message.text ? await pageRequestKey(message.message_id) : undefined;
    if (!current()) return;
    const wantExecutor = Boolean(!message.work_id && message.executor);
    if (wantExecutor) {
      const currentWork = getWork();
      const sameCarrier = currentWork?.executor?.kind === "plugin"
        && currentWork.executor.plugin_id === message.executor
        && (!session.project || currentWork.scope?.project_id === session.project.id);
      if (currentWork && !sameCarrier) {
        const started = heading.startNew();
        current = samePlace();
        await started;
        if (!current()) return;
      }
      if (session.project && targeting.nextScope !== "project") targeting.nextScope = "project";
    }
    await choices.ensureExecutors(wantExecutor);
    if (!current()) return;
    if (wantExecutor) {
      if (!choices.executorOffer(message.executor!)) {
        const rejected = choices.executors.find((one) => one.plugin_id === message.executor);
        const reason = rejected?.problem || readText("workbench.assistant-executor.executor-cannot-be-used-right-now");
        host.showToast?.(reason, true);
        return;
      }
    }
    if (!message.text) {
      if (!message.work_id && !getWork()) {
        targeting.nextExec = message.executor ?? "assistant"; targeting.nextMode = ""; paintAim(); info.paintSum();
      }
      bring(message); setPanel(true); input.focus(); return;
    }
    // The page handed over these materials and this object. The person's
    // unsent selection, attachments, answer and choice of role stay in the editor.
    if (editorState.sending || composer.checkingReceipt()) { showOffer(message, false); return; }
    void composer.say(message.text, { named, written_by: "page", executor: message.executor,
      context: { source: message.source, captured_at: new Date().toISOString() },
      materials: carried(message) });
  };
  document.addEventListener("molis:assistant-open", async (event) => {
    const raw = (event as CustomEvent<Open>).detail;
    const detail: Partial<Open> = raw && typeof raw === "object" ? raw : {};
    const before = document.activeElement;
    const named = typeof detail.work_id === "string" && detail.work_id ? detail.work_id : "";
    if (named) {
      if (!listed(named) && !await findWork(named)) return;
      // Switching mounts the destination editor synchronously. Attach the
      // person's selection to that draft now, independent of stream latency.
      composer.askAssistant();
      if (named === session.curId) void reload().then(poll);
      else void switchTo(named);
    } else if (detail.new === true) void heading.startNew();
    const source = detail.source && typeof detail.source.surface === "string" && detail.source.surface
      ? { surface: detail.source.surface, title: typeof detail.source.title === "string" && detail.source.title ? detail.source.title : detail.source.surface, ...(typeof detail.source.plugin_id === "string" && detail.source.plugin_id ? { plugin_id: detail.source.plugin_id } : {}) } : null;
    // What was in hand goes in the strip with the object it came from, so the work is linked under it; no words are
    // written for the person (spec §21.2 point 4). It stands for the page's selection, which is not carried twice.
    const object = tidyMessage({ message_id: "open", purpose: "delegate", source: { surface: "page" }, object: detail.object })?.object;
    // A reference the platform's materials service gave (the side panel's quote, snapshot or file as it is) goes in as it is; the Host reads it when the message is sent.
    const sameRef = (a: unknown, b: unknown) => a && b && JSON.stringify(a) === JSON.stringify(b);
    const brought = Array.isArray(detail.materials) ? detail.materials.filter((item) => item && typeof item.title === "string" && (typeof item.text === "string" && item.text
      || item.ref && typeof item.ref === "object" && item.ref.subject && item.ref.pin && !tray.files.some((file) => sameRef(file.reference && "material" in file.reference && file.reference.material, item.ref))
      || item.subject && !tray.files.some((file) => file.reference && "subject" in file.reference && file.reference.subject.kind === item.subject!.kind && file.reference.subject.id === item.subject!.id))) : [];
    brought.forEach((item) => {
      if (item.ref) {
        const { kind, id } = item.ref.subject;
        tray.files.push({
          material_id: "mat-" + crypto.randomUUID(), kind: "object", title: item.title, explicit: true,
          reference: { material: item.ref }, object: { kind, id, title: item.title }, ...(source ? { source } : {}),
        });
      } else if (item.subject) {
        const { kind, id } = item.subject;
        tray.files.push({
          material_id: "kn-" + crypto.randomUUID(), kind: "object", title: item.title, explicit: true,
          reference: { subject: { kind, id } }, object: { kind, id, title: item.title }, ...(source ? { source } : {}),
        });
      } else {
        tray.files.push({
          material_id: "open-" + crypto.randomUUID(), kind: "text", title: item.title, text: item.text,
          explicit: true, ...(source ? { source } : {}), ...(object ? { object } : {}),
        });
      }
    });
    if (brought.length) tray.sel = null;
    materials.paintMats();
    // What was brought flies into the strip from what the person pressed (spatial transfer, T-18). Pieces from the project materials
    // picker (its surface, `knowledge`) fly from the picker instead, sent where it hands them over (knowledge/entry.ts).
    if (brought.length && source?.surface !== "knowledge") requestTransfer({ to: { kind: "assistant-composer" }, count: brought.length });
    if (detail.open !== false) setPanel(true);
    if (detail.open !== false && (document.activeElement === before || document.activeElement === document.body)
      && (!info.detailsPane || info.detailsPane.hidden || !info.detailsPane.contains(document.activeElement))) typeableOrCap(input, session.signal);
  }, { signal: session.signal });
  window.addEventListener("molis:assistant-message", (event) => {
    const message = tidyMessage((event as CustomEvent<Incoming>).detail);
    if (!message || heard.has(message.message_id)) return;
    heard.add(message.message_id);
    if (message.purpose === "background") {
      tray.background = message; materials.paintMats(); return;
    }
    if (message.purpose === "change") {
      if (!message.object) return;
      materials.forgetRelated(message.object);
      materials.paintMats();
      if (session.view && materials.belongsToWork(message.object)) void refresh();
      return;
    }
    if (message.purpose === "suggest") { showOffer(message, false); return; }
    if (message.purpose === "delegate") {
      const asked = Boolean(navigator.userActivation && navigator.userActivation.isActive);
      if (asked) void delegate(message); else showOffer(message, true);
      return;
    }
    if (message.purpose === "reply") {
      const id = message.work_id;
      if (!id || !message.object) return;
      void api("/works/" + encodeURIComponent(id) + "/results", "POST", { object: message.object, source: message.source })
        .then(res => adoptView(id, res), error => showWorkError(id, error));
    }
  }, { signal: session.signal });

  return { tidyMessage, take, bringRound, delegate };
}
