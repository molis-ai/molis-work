import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  AssistantWork, AssistantSendInput, AssistantMaterial, AssistantCharacter, AssistantSendResult,
} from "@molis-ai/molis-work-contracts/services/assistant";
import type { createChoosers } from "./choosers.js";
import type { createConversation } from "./conversation.js";
import type { createDrafts, Draft } from "./drafts.js";
import type { createHead } from "./head.js";
import type { createMaterials } from "./materials.js";
import type { createReceipts } from "./receipts.js";
import type { createRender } from "./render.js";
import type {
  ReadText, Host, Session, Selection, Editor, Tray, Api, Store, WorkItem, SelectedText, Problem, Round, Question,
} from "./types.js";

type Body = AssistantSendInput & { materials: AssistantMaterial[] };
type Stored = { edit?: string; page: string; id: string; target: string; route: string; work: string | null };
export type ProjectOnce = WorkItem | false | null;
export interface Extra {
  edit?: string; named?: string; request_id?: string; written_by?: "page"; projectOnce?: ProjectOnce;
  before?: Promise<number>; materials?: AssistantMaterial[]; delivery?: AssistantSendInput["delivery"];
}
export interface Intent {
  body: Body; drafted?: boolean; owner?: Draft; unsentKey: string; current: string; projectOnce?: ProjectOnce; work: string | null;
  target: string; route: string; character?: AssistantCharacter | null; tray: AssistantMaterial[];
  files: AssistantMaterial[]; selection: SelectedText | null; removed: string[]; joined: string[];
}
export interface SendError extends Problem { checkSend(): Promise<"sent" | "not-sent" | "unknown"> }
type Receipt = { state: "unknown" | "not-sent" } | { state: "sent"; result: AssistantSendResult };
type Result = { consumed: false } | (AssistantSendResult & { consumed: boolean; elsewhere?: boolean });

interface Options {
  drafts: ReturnType<typeof createDrafts>;
  paintList: () => void;
  showError: (error: unknown) => void;
  readText: ReadText;
  getWork: () => AssistantWork | null;
  receipts: ReturnType<typeof createReceipts>;
  choices: ReturnType<typeof createChoosers>;
  materials: ReturnType<typeof createMaterials>;
  targeting: Selection;
  heading: ReturnType<typeof createHead>;
  scoped: (name: string) => string;
  tray: Tray;
  host: Host;
  editorState: Editor;
  remember: () => void;
  setPanel: (open: boolean) => void;
  conversation: ReturnType<typeof createConversation>;
  store: Store;
  api: Api;
  session: Session;
  reload: () => Promise<void>;
  renderer: ReturnType<typeof createRender>;
  poll: () => void;
}

export function createSend({
  drafts, paintList, showError, readText, getWork, receipts, choices, materials, targeting, heading, scoped, tray,
  host, editorState, remember, setPanel, conversation, store, api, session, reload, renderer, poll,
}: Options) {

  // Only a read-only receipt proving non-delivery admits a retry. The durable
  // key arbitrates delayed requests. Equal words on another page never do.
  const page = crypto.randomUUID();
  const unsentSlot = () => scoped("unsent") + ":" + encodeURIComponent(session.curId || (session.curEvent ? "event:" + session.curEvent : "new"));
  const retryable = new Map<string, Intent>();
  // A work may have been removed, or access withdrawn and later restored.
  // Neither permits the old editor to republish its earlier response.
  const detached = (intent: Intent) => !!intent.work && !!intent.owner && drafts.draftAdapters.get(intent.work) !== intent.owner;
  const release = (id: string) => {
    for (const [key, intent] of retryable) if (intent.work === id) retryable.delete(key);
    if (landed?.work_id === id) landed = null;
    conversation.pending.clear(id);
  };
  const unsent = (key: string): Partial<Stored> => { try { return JSON.parse(store.get(key) || "null") || {}; } catch { return {}; } };
  const forgetIntent = (intent: { body: { request_id: string }; unsentKey: string }) => {
    retryable.delete(intent.body.request_id);
    if (unsent(intent.unsentKey).id === intent.body.request_id) store.set(intent.unsentKey, null);
  };
  const sendTarget = () => session.curId || JSON.stringify([session.project?.id, targeting.nextScope, targeting.nextExec, targeting.nextMode, targeting.nextChar, session.curEvent, session.currentWorkItem?.id || null]);
  const retainSent = (work: AssistantWork) => {
    const index = session.works.findIndex(row => row.work_id === work.work_id);
    const cached = session.works[index];
    if (cached && (cached.draft_revision > work.draft_revision || drafts.writing.has(work.work_id))) work = { ...work, draft: cached.draft, draft_revision: cached.draft_revision };
    if (index >= 0) session.works[index] = work; else session.works.unshift(work);
    paintList(); heading.drawHead();
  };
  // 「请 AI 重新问」 on a closed question: the page names only the question; the Host writes the round and reads the draft (D5).
  const reaskQuestion = (work: AssistantWork, round: Round, question: Question) => api("/send", "POST", { work_id: work.work_id, request_id: crypto.randomUUID(),
    written_by: "page", reask: { run_id: round.run_id, pending_id: question.pending_id } }).then(reload).then(poll, showError);
  // 「换一个重做」 and 「这次不用技能」 from a round's Skill line: the same words again as a new round, with exactly the Skills the
  // person chose and no automatic ones. The round they asked about stays as it is.
  // SKL-11: the same sentence again with the Skills picked in the panel. The person did not type it a second time, so it goes out as the page's.
  const redoWithSkills = (work: AssistantWork, round: Round, named: NonNullable<Round["skills"]>) => api("/send", "POST", { work_id: work.work_id, request_id: crypto.randomUUID(), text: round.text, written_by: "page", auto_skills: false,
    materials: named.map((skill, index) => ({ material_id: "redo-skill-" + index, kind: "method", title: readText("workbench.assistant-composer.method-title", { name: skill.name }), explicit: true, method: { kind: "skill", ref: skill.ref } })) }).then(reload).then(poll, showError);
  function enterWork(intent: Intent, work: AssistantWork) {
    if (!intent.work) {
      if (intent.drafted) drafts.promote(work.work_id, error => { if (session.curId === work.work_id) showError(error); });
      editorState.handedOver = true;
      session.askedIn = work.work_id;
    }
    session.curId = work.work_id;
    conversation.pending.draw();
    remember();
  }
  async function acceptSent(res: AssistantSendResult, intent: Intent) {
      conversation.pending.settle(intent.body.submission_id!, intent.projectOnce ? undefined : res);
      forgetIntent(intent);
      if (landed?.work_id === res.work.work_id) landed = null;
      const visible = sendTarget() === intent.target && host.route("/api/assistant/send") === intent.route;
      retainSent(res.work); materials.takeMaterials(intent, visible);
      if (visible && !intent.projectOnce) {
        session.justSent = { work: res.work.work_id, run: res.run_id, request: intent.body.request_id };
        enterWork(intent, res.work);
        if (targeting.pendingChar === intent.character) targeting.pendingChar = undefined;
        if (targeting.nextChar === intent.character) targeting.nextChar = undefined;
        await reload().catch(showError);
      }
      // A new conversation receipted after the person moved to another item is still that item's: it is what comes back there (MLN-16).
      if (!visible && !intent.work && !intent.projectOnce && intent.current) store.set(intent.current, res.work.work_id);
      const carrier = res.work.executor?.kind === "plugin" ? choices.executorOffer(res.work.executor.plugin_id) : null;
      if (carrier) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: res.work.work_id, capability_id: carrier.capability_ids["run.start"], session_id: res.work.executor.kind === "plugin" ? res.work.executor.session_id : undefined } }));
      // A supplement's fate is its receipt line in the thread, and words kept for the next turn the composer's status line.
      if (visible && res.outcome === "answered") host.showToast?.(readText("workbench.assistant-send.sent-answer"));
      // A lost Send that went again from another receiver went where it was first sent: the words in the box now are not its.
      return visible ? res : { ...res, elsewhere: true };
  }
  const recoveredWork = (work: AssistantWork) => { if (!session.works.some(one => one.work_id === work.work_id)) retainSent(work); };
  const ownsReceipt = (res: AssistantSendResult, intent: Intent) => res.submission_id === intent.body.submission_id;
  const contentOf = ({ request_id, submission_id, draft_revision, context, materials, origin_material_id, ...content }: Body) => JSON.stringify({ ...content,
    context: context && { ...context, captured_at: undefined }, materials: materials.map(({ material_id, ...material }) => material_id === origin_material_id ? { ...material, origin: true } : material) });
  async function checkSent(intent: Intent, consumed: boolean) {
    const route = intent.route.replace(/\/send$/, "/requests/" + encodeURIComponent(intent.body.request_id));
    const result = await api<Receipt>("", "GET", undefined, route);
    if (detached(intent)) {
      if (result.state === "sent") forgetIntent(intent);
      return result.state;
    }
    if (result.state === "sent") {
      if (!ownsReceipt(result.result, intent)) { conversation.pending.settle(intent.body.submission_id!); forgetIntent(intent); recoveredWork(result.result.work); return "not-sent"; }
      await acceptSent(result.result, intent);
    } else if (result.state === "not-sent") {
      conversation.pending.settle(intent.body.submission_id!);
      retryable.set(intent.body.request_id, intent);
    }
    return result.state === "sent" && !consumed ? "not-sent" : result.state;
  }
  // After refresh only the old key survived, not its attachment snapshot. Reading it never consumes the current draft.
  let landed: { place: string; work_id: string } | null = null;
  async function recoverSend(kept: Stored, unsentKey: string) {
    const check = async () => {
      const result = await api<Receipt>("", "GET", undefined, kept.route.replace(/\/send$/, "/requests/" + encodeURIComponent(kept.id)));
      if (result.state === "sent" && !kept.work) recoveredWork(result.result.work);
      // A lost Send that started a conversation did land there: what is sent next from the same place goes on in it (B10-R3). The
      // request key is the page's own; the Host's record of it names the conversation, so nothing is guessed from the words.
      if (result.state === "sent" && !kept.work) landed = { place: kept.target, work_id: result.result.work.work_id };
      if (result.state === "sent") forgetIntent({ body: { request_id: kept.id }, unsentKey });
      return result.state;
    };
    let state;
    try { state = await check(); } catch { state = "unknown"; }
    if (state === "unknown") throw Object.assign(new Error(readText("workbench.assistant-send.not-confirmed-connection-dropped-reply-couldn-t-be")), {
      code: UI_HOST_CLIENT_CODES.outcomeUnknown, checkSend: () => check().then(state => state === "unknown" ? "unknown" : "not-sent") });
    return state === "sent";
  }
  // A refresh can lose the in-memory Check button even for an empty box.
  // Read the original receipt in place, without submitting or clearing the new draft.
  function previousReceipt(repaint: () => void, received: (edit: string, work: string) => void) {
    const key = unsentSlot(), stored = unsent(key);
    if (!stored.id || stored.page === page) return;
    let checking = false;
    const current = () => key === unsentSlot() && stored.work === (session.curId || null) && stored.target === sendTarget()
      && stored.route === host.route("/api/assistant/send") && unsent(key).id === stored.id;
    const check = async () => {
      if (checking || !current()) return;
      checking = true; repaint();
      try {
        const sent = await recoverSend(stored as Stored, key);
        if (!sent && current()) store.set(key, JSON.stringify({ ...stored, page }));
        if (key === unsentSlot() && stored.target === sendTarget()) {
          host.showToast?.(sent ? readText("workbench.assistant-send.received") : readText("workbench.composer.checked-it-did-not-arrive-your-text-is"));
          if (sent && stored.work) await reload().catch(showError);
          if (sent && !stored.work && stored.edit && landed?.place === stored.target) received(stored.edit, landed.work_id);
        }
      } catch { if (current()) host.showToast?.(readText("workbench.assistant-send.check-first"), true); }
      finally { checking = false; repaint(); }
    };
    return () => current() && unsent(key).page !== page && !editorState.sending
      ? { text: checking ? readText("workbench.assistant-send.checking") : readText("workbench.assistant-send.previous"), tone: "info" as const,
        ...(!checking ? { action: { label: readText("workbench.composer.check"), run: check } } : {}) }
      : null;
  }
  async function post(text: string, extra: Extra = {}): Promise<Result> {
    const target = sendTarget(), route = host.route("/api/assistant/send"), unsentKey = unsentSlot(), kept = unsent(unsentKey);
    const submission = extra.named || extra.request_id || crypto.randomUUID();
    const recovering = !extra.named && kept.id && kept.work === (session.curId || null) && kept.target === target && kept.route === route;
    const body: Body = { text, request_id: recovering ? kept.id! : submission, submission_id: submission,
      context: materials.pageContext(), materials: [...materials.sendMaterials(), ...(extra.materials || [])], ...(extra.written_by ? { written_by: extra.written_by } : {}) };
    const character = session.curId ? targeting.pendingChar : targeting.nextChar;
    if (character !== undefined && choices.allowsCharacter()) body.character = character ? character.ref : null;
    if (extra.projectOnce && session.project) {
      body.scope = session.project.id;
    } else if (!session.curId && landed?.place === target && session.works.some(work => work.work_id === landed!.work_id)) {
      body.work_id = landed.work_id;
    } else if (session.curId) {
      body.work_id = session.curId;
      body.draft_revision = getWork()?.draft_revision;
      // Answering the round's question is its own target; the Host takes a way of delivering only with a supplement (K0b).
      const target = receipts.target();
      if (target) body.target = target;
      if (target === "answer") body.answer_to = receipts.answerTo();
      if (target !== "answer" && (target === "steer" || extra.delivery)) {
        const run = session.view?.work.work_id === body.work_id && session.view.rounds.at(-1)?.run_id;
        if (run) body.steer_run_id = run;
        if (extra.delivery && extra.delivery !== "next-boundary") body.delivery = extra.delivery;
      }
    } else {
      body.scope = choices.selectedPartition();
      if (body.scope === session.project?.id && session.currentWorkItem) body.work_item_id = session.currentWorkItem.id;
      if (targeting.nextExec !== "assistant") {
        body.executor = { kind: "plugin", plugin_id: targeting.nextExec };
        const sessionId = materials.executorSession(targeting.nextExec);
        if (sessionId) body.executor_session_id = sessionId; else if (targeting.nextMode) body.mode = targeting.nextMode;
      }
    }
    const delegated = !body.work_id && body.materials.find(material => tray.delegatedMaterials.has(material));
    if (delegated) body.origin_material_id = delegated.material_id;
    // Said in an event's tab with no conversation yet: a new work in this project, done for that event (WLN-12).
    if (!extra.projectOnce && !session.curId && session.curEvent && session.project) { body.scope = session.project.id; body.for_event = heading.eventOf()!.subject; }
    const rejected = recovering && kept.id ? retryable.get(kept.id) : undefined;
    const again = rejected && rejected.body.submission_id === submission && contentOf(rejected.body) === contentOf(body) ? rejected : undefined;
    const drafted = Boolean(extra.request_id && !extra.written_by && !extra.named);
    const intent: Intent = again ? again
      : { body, drafted, owner: drafted && session.curId ? drafts.draftAdapters.get(session.curId) : undefined, unsentKey, current: scoped("current"), projectOnce: extra.projectOnce, work: session.curId, target, route, character, tray: tray.files, files: tray.files.slice(), selection: tray.sel, removed: [...tray.removed], joined: [...tray.joined] };
    if (recovering && !again) {
      if (await recoverSend(kept as Stored, unsentKey)) return { consumed: false };
      // The person may have changed receivers during the lookup; this click must not send to that new receiver.
      if (sendTarget() !== target || host.route("/api/assistant/send") !== route) return { consumed: false };
    }
    const consumed = intent.target === target && intent.route === route;
    const here = () => sendTarget() === intent.target && host.route("/api/assistant/send") === intent.route;
    // A refused draft save has not submitted anything and must not discard an older uncertain request key.
    session.problem = null; setPanel(true);
    if (drafted) {
      conversation.pending.start(intent.body.submission_id!, intent.body.request_id, text, here);
      if (conversation.nearBottom()) conversation.scrollOwner()?.pin();
    }
    if (extra.before) {
      try {
        const revision = await extra.before;
        if (!again && !extra.projectOnce) intent.body.draft_revision = revision;
      } catch (error) {
        conversation.pending.settle(intent.body.submission_id!);
        // No Send was attempted. Only the draft write could be uncertain.
        throw new Error((error as Error).message);
      }
    }
    session.signal.throwIfAborted();
    if (detached(intent)) return { consumed: false };
    retryable.delete(intent.body.request_id);
    store.set(intent.unsentKey, JSON.stringify({ page, edit: extra.edit, work: intent.work || null, id: intent.body.request_id, target: intent.target, route: intent.route }));
    try {
      const res = await api<AssistantSendResult>("/send", "POST", intent.body, intent.route);
      session.signal.throwIfAborted();
      if (detached(intent)) { forgetIntent(intent); return { consumed: false }; }
      if (!ownsReceipt(res, intent)) { conversation.pending.settle(intent.body.submission_id!); forgetIntent(intent); recoveredWork(res.work); return { consumed: false }; }
      return { ...await acceptSent(res, intent), consumed };
     } catch (cause) {
      // An aborted transport cannot prove non-delivery. Leave its key for a read-only check.
      if (session.signal.aborted || detached(intent)) throw cause;
      const error = cause as SendError;
      error.checkSend = () => checkSent(intent, consumed);
      if ([UI_HOST_CLIENT_CODES.outcomeUnknown, "assistant.pending_request"].includes(error.code!)) conversation.pending.settle(intent.body.submission_id!, "unknown");
      else { conversation.pending.settle(intent.body.submission_id!); forgetIntent(intent); }
      const data = error.body?.details || {}, recovery = error.recovery ?? error.body?.recovery, visible = here();
      if (data.work) retainSent(data.work);
      if (visible) {
        if (data.work && !intent.projectOnce) enterWork(intent, data.work);
        if (data.action || recovery === "open_model_settings") session.problem = { ...error, name: error.name, message: error.message, action: data.action, recovery };
        if (session.curId) await reload(); else renderer.render();
      }
      throw error;
    } finally { poll(); }
  }

  return { reaskQuestion, redoWithSkills, post, previousReceipt, release };
}
