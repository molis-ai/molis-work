import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantCharacter, AssistantMaterial, AssistantSendInput, AssistantSendResult, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { createChoosers } from "./choosers.js";
import type { createConversation } from "./conversation.js";
import { beforeSendFailure, type createDrafts, type Draft } from "./drafts.js";
import type { createHead } from "./head.js";
import type { createMaterials } from "./materials.js";
import { inputRound, needsReceiptCheck, requireSendReceipt } from "./receipts.js";
import { linkedRecovery, problemOf, type createRender } from "./render.js";
import type { Api, Editor, Host, Problem, Question, ReadText, Round, SelectedText, Selection, Session, Store, Tray, WorkItem } from "./types.js";

type Body = AssistantSendInput & { submission_id: string; materials: AssistantMaterial[] };
type Stored = { partition: string; edit?: string; page?: string; id: string; submission_id: string; target: string; route: string; work: string | null };
export type ProjectOnce = WorkItem | false | null;
export interface Extra {
  workspace_id?: string; edit?: string; named?: string; request_id?: string; written_by?: "page"; projectOnce?: ProjectOnce;
  before?: Promise<number>; materials?: AssistantMaterial[]; delivery?: AssistantSendInput["delivery"];
  context?: AssistantSendInput["context"]; executor?: string | null;
  /** The matter this new conversation belongs to, when it is not the one in hand. */
  work_item_id?: string;
}
export interface Intent {
  body: Body; fromMatter?: boolean; drafted?: boolean; owner?: Draft; unsentKey: string; current: string; projectOnce?: ProjectOnce; work: string | null;
  partition: string; target: string; route: string; character?: AssistantCharacter | null; tray: AssistantMaterial[];
  files: AssistantMaterial[]; selection: SelectedText | null; removed: string[]; joined: string[];
}
export interface SendError extends Problem { feedback?: "page"; checkSend?(cleared?: (revision: number) => void): Promise<"sent" | "not-sent" | "unknown"> }
type Receipt = { state: "unknown" | "not-sent" } | { state: "sent"; result: AssistantSendResult };
type Result = { consumed: false } | (AssistantSendResult & { consumed: boolean });

interface Options {
  /** The box is this conversation's from now on, before anything of it has been read: what is sent next must be what it shows. */
  entered: () => void;
  /** Saying something new leaves the card they were brought to: their words land at the newest. */
  leaveCard: () => void;
  /** The person's words were taken: what their terminal printed went along. */
  said: () => void;
  inPartition(id: string, path: string): string; drafts: ReturnType<typeof createDrafts>; paintList: () => void;
  showError: (error: unknown) => void; readText: ReadText; getWork: () => AssistantWork | null;
  choices: ReturnType<typeof createChoosers>; materials: ReturnType<typeof createMaterials>;
  targeting: Selection; heading: ReturnType<typeof createHead>; scoped: (name: string) => string;
  tray: Tray; host: Host; editorState: Editor; remember: () => void; setPanel: (open: boolean) => void;
  conversation: ReturnType<typeof createConversation>; store: Store; api: Api; session: Session;
  reload: () => Promise<void>; streaming: () => boolean; renderer: ReturnType<typeof createRender>; poll: () => void;
}

const contentOf = ({ request_id, submission_id, draft_revision, context, materials, origin_material_id, ...content }: Body) => JSON.stringify({
  ...content, context: context && { ...context, captured_at: undefined },
  materials: materials.map(({ material_id, ...material }) => material_id === origin_material_id ? { ...material, origin: true } : material),
});
const ownsReceipt = (res: AssistantSendResult, attempt: Pick<Body, "submission_id">) => res.submission_id === attempt.submission_id;

function buildSendBody(
  opts: Pick<Options, "session" | "targeting" | "choices" | "materials" | "getWork" | "tray" | "heading" | "readText">,
  text: string, extra: Extra, submission: string, requestId: string, landedWork: string | undefined,
) {
  const { session, targeting, choices, materials, getWork, tray, heading, readText } = opts;
  // The inline handoff is written separately, for this project. Neither the destination nor the materials
  // of a different draft in the ordinary composer belong to it.
  if (extra.work_item_id) {
    if (!session.project || session.curId) throw new Error(readText("workbench.assistant-stream.closed"));
    const partition = session.project.id;
    const body: Body = { text, scope: partition, work_item_id: extra.work_item_id, materials: [], submission_id: submission, request_id: requestId };
    return { body, character: undefined, partition };
  }
  const pageSend = extra.written_by === "page";
  const body: Body = { text, ...(extra.workspace_id ? { workspace_id: extra.workspace_id } : {}), request_id: requestId, submission_id: submission,
    ...(pageSend ? { written_by: extra.written_by, context: extra.context, materials: extra.materials ?? [] }
      : { context: materials.pageContext(), materials: [...materials.sendMaterials(), ...(extra.materials ?? [])] }) };
  const character = pageSend ? undefined : session.curId ? targeting.pendingChar : targeting.nextChar;
  if (character !== undefined && choices.allowsCharacter()) body.character = character ? character.ref : null;
  if (extra.projectOnce && session.project) body.scope = session.project.id;
  else if (!pageSend && !session.curId && landedWork) body.work_id = landedWork;
  else if (session.curId) {
    body.work_id = session.curId;
    if (!pageSend) body.draft_revision = getWork()?.draft_revision;
    if (extra.delivery) {
      const run = session.view?.work.work_id === body.work_id && inputRound(session.view)?.run_id;
      if (run) body.steer_run_id = run;
      if (extra.delivery !== "next-boundary") body.delivery = extra.delivery;
    }
  } else {
    body.scope = choices.selectedPartition();
    if (!pageSend && targeting.nextRemembering) body.remembering = targeting.nextRemembering;
    const matter = session.currentWorkItem?.id;
    if (body.scope === session.project?.id && matter) body.work_item_id = matter;
    const executor = pageSend ? extra.executor : targeting.nextExec;
    if (executor && executor !== "assistant") {
      body.executor = { kind: "plugin", plugin_id: executor };
      const sessionId = materials.executorSession(executor);
      if (sessionId) body.executor_session_id = sessionId;
      else if (!pageSend && targeting.nextMode) body.mode = targeting.nextMode;
    }
  }
  const delegated = !body.work_id && body.materials.find(material => tray.delegatedMaterials.has(material));
  if (delegated) body.origin_material_id = delegated.material_id;
  if (!extra.projectOnce && !session.curId && session.curEvent && session.project) { body.scope = session.project.id; body.for_event = heading.eventOf()!.subject; }
  const partition = body.scope ?? (session.curId ? getWork() : session.works.find(row => row.work_id === body.work_id))?.scope.project_id;
  if (!partition) throw new Error(readText("workbench.assistant-stream.closed"));
  return { body, character, partition };
}

function createReceiptStore(
  opts: Pick<Options, "inPartition" | "api" | "readText" | "store" | "scoped" | "session" | "targeting" | "materials" | "editorState" | "host" | "reload" | "showError">,
  page: string,
) {
  const { inPartition, api, readText, store, scoped, session, targeting, materials, editorState, host, reload, showError } = opts;
  const retryable = new Map<string, { work: string | null; intent?: Intent }>();
  let landed: { place: string; work_id: string } | null = null;
  const unsentSlot = () => scoped("unsent") + ":" + encodeURIComponent(session.curId || (session.curEvent ? "event:" + session.curEvent : "new"));
  const unsent = (key: string): Partial<Stored> => { try { return JSON.parse(store.get(key) || "null") || {}; } catch { return {}; } };
  const sendTarget = () => session.curId || JSON.stringify([session.project?.id, targeting.nextScope, targeting.nextExec, targeting.nextMode, targeting.nextChar, session.curEvent, session.currentWorkItem?.id || null]);
  const forgetIntent = ({ body, unsentKey }: { body: Pick<Body, "request_id" | "submission_id">; unsentKey: string }) => {
    retryable.delete(body.request_id);
    const current = unsent(unsentKey);
    if (current.id === body.request_id && current.submission_id === body.submission_id) store.set(unsentKey, null);
  };
  const readReceipt = async (partition: string, id: string, submission?: string): Promise<Receipt> => {
    const receipt = await api<Receipt>("", "GET", undefined, inPartition(partition, "/api/assistant/requests/" + encodeURIComponent(id)));
    if (receipt?.state === "sent") requireSendReceipt(receipt.result, readText, submission);
    return receipt?.state === "sent" || receipt?.state === "not-sent" ? receipt : { state: "unknown" };
  };
  const recoverSend = async (kept: Stored, unsentKey: string, recoveredWork: (work: AssistantWork) => void) => {
    const check = async () => {
      const result = await readReceipt(kept.partition, kept.id, kept.submission_id);
      if (result.state !== "sent") return result.state;
      forgetIntent({ body: { request_id: kept.id, submission_id: kept.submission_id }, unsentKey });
      if (!kept.work) recoveredWork(result.result.work);
      if (!ownsReceipt(result.result, kept)) return "other";
      if (!kept.work) landed = { place: kept.target, work_id: result.result.work.work_id };
      return "sent";
    };
    let state; try { state = await check(); } catch { state = "unknown"; }
    if (state === "unknown") throw Object.assign(new Error(readText("workbench.assistant-send.pending-request")), {
      code: UI_HOST_CLIENT_CODES.outcomeUnknown, recovery: "check_result", checkSend: () => check().then(next => next === "unknown" ? "unknown" : "not-sent"),
    });
    return state;
  };
  const previousReceipt = (recoveredWork: (work: AssistantWork) => void) => (repaint: () => void, received: (edit: string, work: string) => void, delivered: (submission: string) => void) => {
    let checking = false;
    return () => {
      const key = unsentSlot(), stored = unsent(key);
      if (!stored.id || stored.page === page || editorState.sending) return null;
      const here = () => !session.signal.aborted && key === unsentSlot() && stored.work === (session.curId || null) && stored.target === sendTarget() && stored.route === host.route("/api/assistant/send");
      const current = () => { const active = unsent(key); return here() && active.id === stored.id && active.submission_id === stored.submission_id && active.page === stored.page; };
      if (!current()) return null;
      const check = async () => {
        if (checking || !current()) return; checking = true; repaint();
        try {
          let state = await recoverSend(stored as Stored, key, recoveredWork);
          if (state === "not-sent" && !current()) { if (!here() || unsent(key).id) return; state = await recoverSend(stored as Stored, key, recoveredWork); if (state !== "sent" || unsent(key).id) return; }
          if (state === "not-sent") { if (stored.page) retryable.set(stored.id!, { work: stored.work ?? null }); store.set(key, stored.page ? JSON.stringify({ ...stored, page }) : null); }
          if (here()) {
            const sent = state === "sent";
            if (sent) delivered(stored.submission_id!);
            host.showToast?.(sent ? readText("workbench.assistant-send.received") : readText("common.conversation.input.not-sent"));
            if (sent && stored.work) await reload().catch(showError);
            if (sent && !stored.work && stored.edit && landed && landed.place === stored.target) received(stored.edit, landed.work_id);
          }
        } catch { if (current()) host.showToast?.(readText("workbench.assistant-send.check-first"), true); }
        finally { checking = false; repaint(); }
      };
      return { text: checking ? readText("workbench.assistant-send.checking") : readText("workbench.assistant-send.previous"), tone: "info" as const, ...(!checking ? { action: { label: readText("common.conversation.input.check"), run: check } } : {}) };
    };
  };
  return {
    retryable, unsentSlot, unsent, sendTarget, forgetIntent, readReceipt, recoverSend, previousReceipt,
    get landed() { return landed; },
    clearLanded(id?: string) { if (!id || landed?.work_id === id) landed = null; },
    sendContext: () => {
      const { captured_at, ...context } = materials.pageContext();
      return JSON.stringify([sendTarget(), targeting.pendingChar, editorState.itemScopeDismissed, session.view && inputRound(session.view)?.run_id, context, materials.sendMaterials().map(item => item.draft ? item : [item.material_id, item.object])]);
    },
    checkingReceipt: () => { const kept = unsent(unsentSlot()); return Boolean(kept.id && (kept.page !== page || !retryable.has(kept.id))); },
  };
}

export function createSend(options: Options) {
  const { entered, leaveCard, said, inPartition, drafts, paintList, showError, readText, getWork, choices, materials, targeting, heading, scoped, tray, host, remember, setPanel, conversation, store, api, session, reload, streaming, renderer, poll } = options;
  const page = crypto.randomUUID();
  const receipts = createReceiptStore(options, page);
  const detached = (intent: Intent) => !!intent.work && !!intent.owner && drafts.draftAdapters.get(intent.work) !== intent.owner;
  const retainSent = (work: AssistantWork) => {
    const index = session.works.findIndex(row => row.work_id === work.work_id), cached = session.works[index];
    if (cached && (cached.draft_revision > work.draft_revision || drafts.writing.has(work.work_id))) work = { ...work, draft: cached.draft, draft_revision: cached.draft_revision };
    if (index >= 0) session.works[index] = work; else session.works.unshift(work);
    paintList(); heading.drawHead();
  };
  const recoveredWork = (work: AssistantWork) => { if (!session.works.some(one => one.work_id === work.work_id)) retainSent(work); };
  const enterWork = (intent: Intent, work: AssistantWork, delivered?: string) => {
    if (!intent.work) {
      if (intent.drafted) drafts.promote(work.work_id, delivered, error => { if (session.curId === work.work_id) showError(error); });
      session.askedIn = work.work_id;
      if (!intent.fromMatter) targeting.nextRemembering = undefined;
    }
    session.curId = work.work_id; conversation.pending.draw(); remember(); entered();
  };
  const acceptSent = async (res: AssistantSendResult, intent: Intent) => {
    conversation.pending.settle(intent.body.submission_id, intent.projectOnce ? undefined : res);
    receipts.forgetIntent(intent); receipts.clearLanded(res.work.work_id);
    const visible = receipts.sendTarget() === intent.target && receipts.unsentSlot() === intent.unsentKey && host.route("/api/assistant/send") === intent.route;
    retainSent(res.work);
    if (!intent.body.written_by && !intent.fromMatter) materials.takeMaterials(intent, visible);
    if (visible && !intent.projectOnce) {
      session.justSent = { work: res.work.work_id, run: res.run_id, request: intent.body.request_id };
      enterWork(intent, res.work, intent.body.submission_id); said();
      if (targeting.pendingChar === intent.character) targeting.pendingChar = undefined;
      if (targeting.nextChar === intent.character) targeting.nextChar = undefined;
      await reload().catch(showError);
    }
    if (!visible && !intent.work && !intent.projectOnce && intent.current) store.set(intent.current, res.work.work_id);
    const carrier = res.work.executor?.kind === "plugin" ? choices.executorOffer(res.work.executor.plugin_id) : null;
    if (carrier) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: res.work.work_id, capability_id: carrier.capability_ids["run.start"], session_id: res.work.executor.kind === "plugin" ? res.work.executor.session_id : undefined } }));
    return res;
  };
  const checkSent = async (intent: Intent, consumed: boolean, cleared?: (revision: number) => void) => {
    const result = await receipts.readReceipt(intent.partition, intent.body.request_id, intent.body.submission_id);
    if (detached(intent)) { if (result.state === "sent") receipts.forgetIntent(intent); return result.state; }
    if (result.state === "sent") {
      if (!ownsReceipt(result.result, intent.body)) { conversation.pending.settle(intent.body.submission_id); receipts.forgetIntent(intent); recoveredWork(result.result.work); return "not-sent"; }
      await acceptSent(result.result, intent);
      if (consumed && result.result.cleared_draft_revision !== undefined) cleared?.(result.result.cleared_draft_revision);
    } else if (result.state === "not-sent") { conversation.pending.settle(intent.body.submission_id); receipts.retryable.set(intent.body.request_id, { work: intent.work, intent }); }
    return result.state === "sent" && !consumed ? "not-sent" : result.state;
  };
  async function post(text: string, extra: Extra = {}): Promise<Result> {
    const target = receipts.sendTarget(), route = host.route("/api/assistant/send"), unsentKey = receipts.unsentSlot(), kept = receipts.unsent(unsentKey);
    const submission = extra.named || extra.request_id || crypto.randomUUID();
    const recovering = !extra.named && kept.id && kept.work === (session.curId || null) && kept.target === target && kept.route === route;
    const landedWork = receipts.landed?.place === target && session.works.some(work => work.work_id === receipts.landed!.work_id) ? receipts.landed.work_id : undefined;
    const { body, character, partition } = buildSendBody(options, text, extra, submission, recovering ? kept.id! : submission, landedWork);
    const rejected = recovering && kept.page === page && kept.id ? receipts.retryable.get(kept.id)?.intent : undefined;
    const again = rejected && rejected.body.submission_id === submission && contentOf(rejected.body) === contentOf(body) ? rejected : undefined;
    const drafted = Boolean(extra.request_id && !extra.written_by && !extra.named);
    const intent: Intent = again ?? { body, partition, fromMatter: !!extra.work_item_id, drafted, owner: drafted && session.curId ? drafts.draftAdapters.get(session.curId) : undefined, unsentKey, current: scoped("current"), projectOnce: extra.projectOnce, work: session.curId, target, route, character, tray: tray.files, files: tray.files.slice(), selection: tray.sel, removed: [...tray.removed], joined: [...tray.joined] };
    if (recovering && !again) {
      if (await receipts.recoverSend(kept as Stored, unsentKey, recoveredWork) !== "not-sent") return { consumed: false };
      if (receipts.sendTarget() !== target || receipts.unsentSlot() !== unsentKey || host.route("/api/assistant/send") !== route) return { consumed: false };
    }
    const consumed = intent.target === target && intent.route === route;
    const here = () => receipts.sendTarget() === intent.target && receipts.unsentSlot() === intent.unsentKey && host.route("/api/assistant/send") === intent.route;
    session.problem = null; setPanel(true);
    if (drafted) { leaveCard(); conversation.pending.start(intent.body.submission_id, intent.body.request_id, text, here); if (conversation.nearBottom()) conversation.scrollOwner()?.pin(); }
    if (extra.before) {
      try { const revision = await extra.before; if (!extra.projectOnce) intent.body.draft_revision = revision; }
      catch (error) { conversation.pending.settle(intent.body.submission_id); throw beforeSendFailure(error, readText); }
    }
    session.signal.throwIfAborted();
    if (detached(intent)) return { consumed: false };
    receipts.retryable.delete(intent.body.request_id);
    store.set(intent.unsentKey, JSON.stringify({ page: drafted ? page : undefined, edit: extra.edit, work: intent.work, id: intent.body.request_id, submission_id: intent.body.submission_id, target: intent.target, route: intent.route, partition: intent.partition } satisfies Stored));
    try {
      const res = await api<AssistantSendResult>("/send", "POST", intent.body, intent.body.work_id ? inPartition(intent.partition, "/api/assistant/send") : intent.route);
      session.signal.throwIfAborted();
      if (detached(intent)) { receipts.forgetIntent(intent); return { consumed: false }; }
      if (!ownsReceipt(res, intent.body)) { conversation.pending.settle(intent.body.submission_id); receipts.forgetIntent(intent); recoveredWork(res.work); return { consumed: false }; }
      return { ...await acceptSent(res, intent), consumed };
    } catch (cause) {
      if (session.signal.aborted || detached(intent)) throw cause;
      const error = cause as SendError, data = error.body?.details || {}, recovery = stepOf(error), visible = here();
      if (needsReceiptCheck(error)) { error.checkSend = cleared => checkSent(intent, consumed, cleared); conversation.pending.settle(intent.body.submission_id, "unknown"); }
      else { conversation.pending.settle(intent.body.submission_id); receipts.forgetIntent(intent); }
      if (data.work) retainSent(data.work);
      if (visible) {
        if (data.work && !intent.projectOnce) enterWork(intent, data.work);
        if (data.action || linkedRecovery(recovery)) { session.problem = problemOf(error); session.problem.unsent = !error.checkSend; error.feedback = "page"; }
        if (session.curId && !streaming()) await reload(); else renderer.render();
      }
      throw error;
    } finally { poll(); }
  }
  return {
    reaskQuestion: (work: AssistantWork, round: Round, question: Question) => api("/send", "POST", { work_id: work.work_id, request_id: crypto.randomUUID(), written_by: "page", reask: { run_id: round.run_id, pending_id: question.pending_id } }).then(reload).then(poll, showError),
    redoWithSkills: (work: AssistantWork, round: Round, named: NonNullable<Round["skills"]>) => api("/send", "POST", { work_id: work.work_id, request_id: crypto.randomUUID(), text: round.text, written_by: "page", goes_on_run: round.run_id, auto_skills: false,
      materials: named.map((skill, index) => ({ material_id: "redo-skill-" + index, kind: "method", title: readText("workbench.assistant-composer.method-title", { name: skill.name }), explicit: true, method: { kind: "skill", ref: skill.ref } })) }).then(reload).then(poll, showError),
    post, sendContext: receipts.sendContext, previousReceipt: receipts.previousReceipt(recoveredWork),
    release: (id: string) => { for (const [key, entry] of receipts.retryable) if (entry.work === id) receipts.retryable.delete(key); receipts.clearLanded(id); conversation.pending.clear(id); },
    checkCorrection: async (id: string, key: string) => { const work = getWork(); if (!work || work.work_id !== id) return "unknown" as const; const result = await receipts.readReceipt(work.scope.project_id, key); return result.state === "sent" && result.result.work.work_id !== id ? "unknown" as const : result.state; },
    checkingReceipt: receipts.checkingReceipt,
    hasPriorSend: () => Boolean(receipts.landed || receipts.unsent(receipts.unsentSlot()).id),
  };
}
