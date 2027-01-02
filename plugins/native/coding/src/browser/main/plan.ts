import { isTerminalOrReconcilingAgentPhase, type AgentBoardChange } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { UiPageMessage, UiSideContext } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hasProposal, liveSteps, openQuestions, type CodingPlanChange } from "../../plan-content.js";
import type { CodingPlanCodeView, CodingPlanView } from "../../routes-plan.js";
import { el } from "../dom.js";
import { planPage, type PlanPicture, type PlanPorts } from "../plan-view.js";
import { changeStep, goOnBoard, loadRound, openTask } from "./board.js";
import { sendBeside, stopRound } from "./composer-mount.js";
import { chooseIntent, continueRound, currentSelection, followStarted, startRound } from "./configuration.js";
import { api, controls, roundActive, sessionPath, sessionSending, status } from "./helpers.js";
import type { Page } from "./page.js";
import { readCurrent } from "./read.js";
import { closeRecord } from "./records.js";
import type { RunView } from "./shapes.js";

/** The plan beside the conversation takes half the window; from this width of the conversation on there is room for both. */
const PLAN_BESIDE = 900;

/** The plan on show: the session's, or an earlier planning round's own. It is kept whole, since no later read brings it again. */
export interface PlanShown { readonly session: string; readonly run: string; readonly plan: CodingPlanView }

/** What the side view asks of the conversation. `watch` is answered once there is news; the others are what only the conversation can do. */
export type PlanAsk = { readonly request_id: string } & (
  | { readonly kind: "plan-watch"; readonly known: string }
  | { readonly kind: "plan-run" | "plan-revise"; readonly revision: number }
  | { readonly kind: "plan-say"; readonly step: string; readonly words: string }
  | { readonly kind: "plan-step"; readonly task: string }
  | { readonly kind: "plan-document"; readonly run: string; readonly of: string }
  | { readonly kind: "plan-go-on" | "plan-stop" | "plan-read" | "plan-away" }
);
export type PlanAskInput = PlanAsk extends infer Ask ? Ask extends { readonly request_id: string } ? Omit<Ask, "request_id"> : never : never;
/** What it is told: the plan as it is on show, or the failure of what it asked for, as the conversation would word it. */
export type PlanAnswer = { readonly picture: PlanPicture | null };

const planOfRun = (page: Page, run: string) => page.s.planEntries.find(entry => entry.run_id === run);

/** Rounds that went on with a plan each have its board; the last of them has it as it stands. */
const lastOf = (page: Page, plan: CodingPlanView) => plan.run_id ? [...page.s.planEntries].reverse().find(one => one.board && one.plan?.source.run_id === plan.source.run_id) : undefined;

const onShow = ({ s: { current, lastData, planShown } }: Page) => planShown?.session === current && planShown.run !== lastData?.plan?.source.run_id ? planShown.plan : lastData?.plan;
/** The round that carries the plan out may lie further back than what is loaded: until it is brought in, there is no telling how far it has got. */
function reached(page: Page, plan: CodingPlanView): boolean {
  const { s } = page, run = plan.local ? plan.run_id : undefined;
  if (!run || lastOf(page, plan) || s.planReach?.run === run && s.planReach.over) return true;
  if (s.planReach?.run !== run) {
    const mine: NonNullable<typeof s.planReach> = s.planReach = { run };
    void loadRound(page, run).catch(error => status(page, { error })).finally(() => { if (s.planReach === mine) { mine.over = true; drawPlan(page); } });
  }
  return false;
}

/** A planning round has handed in a plan that is not taken in yet: the one on the page is no longer the one to change or run. */
function justWritten({ s }: Page, plan: CodingPlanView): boolean {
  const last = s.allRuns.at(-1);
  return Boolean(last && last.ref.run_id !== plan.source.run_id && last.phase === "completed" && last.frozen.role_id === "planner" && (last.has_plan_proposal || hasProposal(last)) && !(s.planTaking?.run === last.ref.run_id && s.planTaking.over));
}

/** The plan on show and what is happening with it; `undefined` while it is not read yet. */
export function planPicture(page: Page): PlanPicture | null | undefined {
  const { host, s } = page, now = s.lastData?.plan, plan = onShow(page);
  if (!s.lastData) return undefined;
  if (!plan) return null;
  if (!reached(page, plan)) return undefined;
  const documents = Boolean(host.surfaceFor?.("pages_document")), busy = roundActive(page) || sessionSending(page) || s.recovery || Boolean(s.checkpointBusy);
  const entry = lastOf(page, plan), run = entry && s.allRuns.find(item => item.ref.run_id === entry.run_id);
  const round = s.lastRun && !isTerminalOrReconcilingAgentPhase(s.lastRun.phase) ? s.lastRun : undefined;
  const stand = plan !== now ? "past" as const : !plan.local ? "away" as const
    : plan.run_id ? entry?.board?.terminal ? "done" as const : run && run === round ? "running" as const : "stopped" as const
    : plan.queued ? "queued" as const : round?.frozen.role_id === "planner" || justWritten(page, plan) ? "revising" as const : "open" as const;
  return { plan, stand, busy, documents, ...(entry?.board ? { board: entry.board } : {}) };
}

/** Starts a round for the plan on the page: the one that carries it out, or the one that writes it again. */
async function startForPlan(page: Page, intent: "execute" | "plan", extra: Record<string, unknown>) {
  const { refs, s } = page, id = s.current, model = refs.composerModels.value();
  if (!id || sessionSending(page, id) || s.recovery || s.checkpointBusy) throw new Error(page.readText("coding.error.busy"));
  (s.sendingSessions ??= new Set()).add(id);
  controls(page);
  try {
    await refs.draft.flush();
    await startRound(page, id, undefined, intent, model, currentSelection(page, id), extra);
    if (s.current !== id || !page.lifetime.alive) return;
    // The plan is being carried out: what is said next goes on with that, not with planning.
    if (intent === "execute" && s.intent === "plan") chooseIntent(page, "execute");
    await followStarted(page);
  } catch (error) {
    // Refused, the plan may be another than the page shows.
    if (s.current === id && page.lifetime.alive) void readCurrent(page).catch(() => undefined);
    throw error;
  } finally {
    s.sendingSessions?.delete(id);
    controls(page);
  }
}

/** What the conversation does for the plan, wherever that is drawn. */
function planActs(page: Page) {
  const { s } = page;
  return {
    run: (revision: number) => startForPlan(page, "execute", { plan_revision: revision }),
    revise: (revision: number) => startForPlan(page, "plan", { revise_plan: revision }),
    goOn: async () => {
      await readCurrent(page);
      const plan = onShow(page), entry = plan && lastOf(page, plan);
      await (entry ? continueRound(page, entry.run_id) : goOnBoard(page));
    },
    stop: () => void stopRound(page).catch(error => status(page, { error })),
    say: (step: string, words: string) => sendBeside(page, s.current, uiText.text("coding.verdict.of-step", { step, words }), () => undefined, true),
    openStep: (task: string) => void openTask(page, task).catch(error => status(page, { error })),
    /** The document the platform makes next of this conversation is this plan's. */
    document: (run: string, of: string) => { s.planSaving = { session: s.current, run, of }; },
  };
}

/** One change to a plan, and the code it names: asked of the server by whichever page shows it. `read`: the conversation reads its plan again, where what it says of it has changed or the change was not taken. */
export const planRequests = (request: <Answer>(path: string, method?: "GET" | "POST", body?: unknown) => Promise<Answer>, read: () => void) => ({
  edit: async ({ source }: CodingPlanView, change: CodingPlanChange) => {
    try {
      const next = await request<Pick<CodingPlanView, "revision" | "content">>(`/sessions/${encodeURIComponent(source.session_id)}/plan`, "POST", { run_id: source.run_id, change });
      if (["answer", "skip", "add"].includes(change.kind)) read();
      return next;
    } catch (error) { read(); throw error; }
  },
  code: async ({ source }: CodingPlanView) => (await request<{ code: Record<string, readonly CodingPlanCodeView[]> }>(`/sessions/${encodeURIComponent(source.session_id)}/plan/code?run_id=${encodeURIComponent(source.run_id)}`)).code,
});
/** Hands the plan to the platform as a new document; the conversation hears what was made of it. */
export function handDocument(session: string, { title, body }: { readonly title: string; readonly body: string }) {
  window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail: { source: { kind: "coding_session", id: session }, station: "pages", payload: { title, body }, note: uiText.text("coding.plan.document.note") } }));
}

/** Tells the side view what it waits for once that is news. */
export function tellPlan(page: Page) {
  const { host, s } = page, asked = s.planAsk, picture = asked && planPicture(page);
  if (!asked || picture === undefined) return;
  const answer: PlanAnswer = { picture: picture ?? null };
  if (JSON.stringify(answer) === asked.known) return;
  s.planAsk = null;
  host.messages.send({ type: "molis:side-context-result", object_id: s.current, request_id: asked.request_id, answer });
}

/** The plan in the conversation's own tab, where there is no room beside it. */
export function drawPlanTab(page: Page) { page.refs.plan.show(planPicture(page)); }
/** Whatever shows the plan hears of what changed in the conversation. */
export function drawPlan(page: Page) {
  const { root, s } = page, tab = s.records.find(one => one.key === s.record);
  if (tab?.target.kind === "plan") {
    // The window has room for both again: the plan goes back beside the conversation.
    if (root.clientWidth >= PLAN_BESIDE) { closeRecord(page, tab.key); showPlan(page); } else drawPlanTab(page);
  }
  tellPlan(page);
}

function showPlan(page: Page) {
  const { host, root, s } = page;
  if (s.planBeside || root.clientWidth >= PLAN_BESIDE) host.messages.send({ type: "molis:side-open", tab: "plugin", view: host.pluginId + "/plan", focus: true });
  else { page.refs.plan.again(); void page.refs.hooks.openRecord(page, { kind: "plan" }, uiText.text("coding.board.plan")); }
  drawPlan(page);
}

/** Opens the plan a round wrote (`run`), or the one it carries out; the session's own where neither names another. */
export async function openPlan(page: Page, run?: string) {
  const { s } = page, id = s.current, entry = run ? planOfRun(page, run) : undefined, wrote = entry?.plan?.source.run_id ?? run;
  // Just written, it is still being taken in: until then it would read as one another plan took the place of.
  if (wrote !== undefined && s.planTaking?.run === wrote) await s.planTaking.done;
  if (s.current !== id) return;
  const now = s.lastData?.plan;
  if (wrote === undefined || wrote === now?.source.run_id) s.planShown = null;
  else {
    const { plan } = await api<{ plan: CodingPlanView }>(page, `${sessionPath(id)}/plan?run_id=${encodeURIComponent(wrote)}`);
    if (s.current !== id) return;
    s.planShown = { session: id, run: wrote, plan };
  }
  showPlan(page);
}

/**
 * Under a planning round: the way to its plan, and what is the person's in it. A plan nobody took in when the round ended is taken in now.
 * One that came back unusable says so, rather than leaving the answer to stand for a plan.
 */
export function planCard(page: Page, run: RunView, previous: HTMLElement | null): HTMLElement | null {
  const { s } = page, planner = run.frozen.role_id === "planner" && run.phase === "completed", wrote = run.has_plan_proposal || hasProposal(run), now = s.lastData?.plan;
  if (!planner) { previous?.remove(); return null; }
  const current = now?.source.run_id === run.ref.run_id ? now : undefined;
  if (wrote && !current && run === s.allRuns.at(-1) && s.planTaking?.run !== run.ref.run_id) {
    const mine: NonNullable<typeof s.planTaking> = { run: run.ref.run_id, done: api(page, sessionPath(s.current) + "/plan", "POST", { run_id: run.ref.run_id }).then(() => readCurrent(page)).catch(error => status(page, { error })).finally(() => { mine.over = true; drawPlan(page); }) };
    s.planTaking = mine;
  }
  const live = current && liveSteps(current.content).length, asks = current && !current.run_id ? liveSteps(current.content).flatMap(step => step.questions ?? []).filter(ask => !ask.answer).length : 0;
  const open = current && !current.run_id && current.local, waits = open && openQuestions(current.content).length;
  const html = wrote ? renderButton({ label: uiText.text("coding.plan.see"), variant: open && !s.planBeside ? "primary" : "secondary", size: "sm", attrs: { "data-coding-plan-open": run.ref.run_id } })
    + (live ? `<span>${escapeHtml(asks || waits ? uiText.text("coding.plan.size-asks", { count: live, asks }) : uiText.text("coding.plan.size", { count: live }))}</span>` : "") : `<p>${escapeHtml(uiText.text("coding.plan.not-written"))}</p>`;
  const card = previous ?? el("div", "", "coding-plan-way");
  if (card.dataset.drawn !== html) { card.dataset.drawn = html; card.innerHTML = html; }
  return card;
}

/** The plan's tab in the conversation, what the side view asks for, and the documents made of it. */
export function mountPlan(page: Page) {
  const { host, lifetime, q, s } = page, acts = planActs(page), requests = planRequests((path, method, body) => api(page, path, method, body), () => void readCurrent(page).catch(error => status(page, { error })));
  const ports: PlanPorts = { scope: lifetime, ...acts, ...requests, change: (change: AgentBoardChange) => changeStep(page, change).then(async told => { await readCurrent(page); return told; }),
    saveDocument: (plan, document) => { acts.document(plan.source.run_id, document.of); handDocument(plan.source.session_id, document); },
    openDocument: ({ kind, id, title }) => { const surface = host.surfaceFor?.(kind); if (surface) host.openItem(surface, id, title); },
    failed: error => status(page, typeof error === "string" ? error : { error }) };
  page.refs.plan = planPage(q("[data-coding-record-plan]"), ports);
  // Hidden, the page cannot hear the column go; the column asks again when the two are side by side once more.
  lifetime.whenVisible(() => () => { s.planBeside = false; s.planAsk = null; });
  lifetime.observe(new ResizeObserver(() => { if (s.records.some(tab => tab.key === s.record && tab.target.kind === "plan")) drawPlan(page); }), page.root);
  lifetime.own(host.messages.listen((message: UiPageMessage) => {
    if (message.type !== "molis:side-context-command" || (message.context as UiSideContext).object_ref.id !== s.current) return;
    const command = message.command as PlanAsk;
    if (!command.kind.startsWith("plan-")) return;
    const beside = command.kind !== "plan-away", moved = s.planBeside !== beside;
    s.planBeside = beside;
    if (command.kind === "plan-watch") { s.planAsk = { request_id: command.request_id, known: command.known }; tellPlan(page); }
    else {
      const answer = (error?: unknown) => host.messages.send({ type: "molis:side-context-result", object_id: s.current, request_id: command.request_id, ...(error === undefined ? {} : { error: molisWorkRequest.text(error) }) });
      void (async () => {
        if (command.kind === "plan-run") await acts.run(command.revision);
        if (command.kind === "plan-revise") await acts.revise(command.revision);
        if (command.kind === "plan-say") await acts.say(command.step, command.words);
        if (command.kind === "plan-step") acts.openStep(command.task);
        if (command.kind === "plan-document") acts.document(command.run, command.of);
        if (command.kind === "plan-go-on") await acts.goOn();
        if (command.kind === "plan-stop") acts.stop();
        if (command.kind === "plan-read") await readCurrent(page);
      })().then(() => answer(), answer);
    }
    if (moved) page.refs.hooks.drawRounds(page, s.allRuns.filter(run => run.frozen.role_id === "planner"));
  }));
  lifetime.listen(window, "molis:placement-changed", event => {
    const { mode, from, to } = ((event as CustomEvent).detail ?? {}) as { mode?: string; from?: { kind?: string; id?: string }; to?: { kind?: string; id?: string } }, saving = s.planSaving;
    if (!saving || mode !== "convert" || from?.kind !== "coding_session" || from.id !== saving.session || !to?.kind || !to.id) return;
    s.planSaving = null;
    void api(page, sessionPath(saving.session) + "/plan/document", "POST", { run_id: saving.run, of: saving.of, kind: to.kind, id: to.id }).then(() => readCurrent(page)).catch(error => status(page, { error }));
  });
}
