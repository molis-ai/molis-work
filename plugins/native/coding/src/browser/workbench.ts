import type { UiPageMemory, UiPageNetwork, UiPageWorkspaces, UiPageReviews, UiPluginClientHost, UiPageMessage, UiSideContext } from "@molis-ai/molis-work-contracts/platform/ui";
import type { CodingHost } from "./main/helpers.js";
import { mountCoding } from "./main/mount.js";
import { renderCodingSettings } from "./settings/document.js";
import { mountLookSetting } from "./settings/look.js";
import { mountCodingSettings } from "./settings/mcp.js";
import type { AgentBoardChangeResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { followConversationBoard, t, type BoardHand, type BoardNow } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginRequest } from "@molis-ai/molis-work-plugin-sdk/browser";
import { boardActions, drawTasks, paintBoard, type OpenedStages } from "./task-lines.js";
import { handDocument, planRequests, type PlanAnswer, type PlanAskInput } from "./main/plan.js";
import { planPage } from "./plan-view.js";

/**
 * What the workbench hands Coding's bundle when it mounts a root: the shell's ports and the Host's review actions (`reviews`).
 */
export interface CodingWorkbenchHost extends Pick<UiPluginClientHost, "download" | "closeItem" | "checksCard" | "surfaceCard" | "onRefresh" | "invalidate" | "showToast" | "scope" | "route" | "projectId" | "mount" | "runs" | "boards" | "messages" | "side" | "recordSelected"> {
  readonly root: HTMLElement;
  readonly mountPluginClient: CodingHost["mountPluginClient"];
  /** What a page says when the router refused a read for who-may-read reasons; empty for any other failure. */
  readonly readRefusal?: CodingHost["readRefusal"];
  /** The Manifest identity this page runs under, and a path under it in the current project. */
  readonly pluginId: string;
  readonly pluginRoute: CodingHost["pluginRoute"];
  readonly confirm: UiPluginClientHost["confirm"];
  readonly interaction: CodingHost["interaction"];
  readonly receipts: CodingHost["receipts"];
  readonly openItem?: (plugin: string, id: string, title?: string) => void;
  readonly openBeside?: (plugin: string, id: string, title?: string) => void;
  readonly openPlugin?: (plugin: string) => void;
  readonly surfaceFor?: CodingHost["surfaceFor"];
  readonly hideDirectory?: () => void;
  readonly workspaces: UiPageWorkspaces;
  readonly invokeAction: CodingHost["invokeAction"];
  readonly reviews: UiPageReviews<Element>;
  readonly network: UiPageNetwork<Element>;
  readonly memory: UiPageMemory<Element>;
  readonly view: CodingHost["view"];
  readonly drafts: CodingHost["drafts"];
  readonly returns: CodingHost["returns"];
}

/**
 * Mounts Coding's isolated `srcdoc` page (`src/browser/main`); partner
 * plugins such as Git render strictly in their own isolated frames (`C-10`). Built with esbuild into `dist/client.mjs`.
 */
export function codingWorkbench(host: CodingWorkbenchHost): void {
  const { root } = host;
  if (!(root instanceof HTMLElement)) return;
  if (host.mount?.target_slot_id === "workbench.settings") {
    root.innerHTML = renderCodingSettings(host.view.initial);
    mountLookSetting(host, root);
    mountCodingSettings(host, root.querySelector<HTMLElement>("[data-coding-settings]")!);
    return;
  }
  if (host.side) { if (host.mount?.surface === "plan") mountSidePlan(host); else mountSideBoard(host); return; }
  const { mountPluginClient, readRefusal, pluginId, pluginRoute, confirm } = host;
  // What every client mounted here gets besides its own ports.
  const lent = { root, projectId: host.projectId, route: host.route, mountPluginClient, readRefusal, pluginId, pluginRoute, confirm, showToast: host.showToast };
  const showReviews = (element: Element, refs: readonly { readonly run_id: string }[], sessionId?: string | null, workspaceId?: string | null,
    query?: { runSession?: string; limit?: number }, control?: { signal?: AbortSignal; onDecision?: (outcome: string) => void }) => host.reviews.show(element,
    { runIds: refs.map(ref => ref.run_id), sessionId, workspaceId, ...query }, { signal: control?.signal, ...(control?.onDecision ? { onDecision: control.onDecision } : {}) });
  mountCoding({ ...lent, onRefresh: host.onRefresh, runs: host.runs, boards: host.boards, messages: host.messages, view: host.view, interaction: host.interaction, receipts: host.receipts, drafts: host.drafts, returns: host.returns,
    revealTask: () => { if (matchMedia("(max-width: 600px)").matches) host.hideDirectory?.(); },
    showReviews, showNetwork: (element, session) => host.network.show(element, session), checksCard: host.checksCard, surfaceCard: host.surfaceCard, showKept: (element, about) => host.memory.show(element, about),
    addWorkspace: () => host.workspaces.add(),
    readInstructions: () => host.workspaces.readInstructions(),
    invokeAction: host.invokeAction,
    openItem: (plugin: string, id: string, title?: string) => host.openItem?.(plugin, id, title),
    recordSelected: (id: string, title: string) => host.recordSelected?.(id, title),
    openBeside: (plugin: string, id: string, title?: string) => host.openBeside?.(plugin, id, title),
    openPlugin: (plugin: string) => host.openPlugin?.(plugin),
    closeItem: (...args: Parameters<NonNullable<CodingHost["closeItem"]>>) => host.closeItem?.(...args),
    download: host.download,
    surfaceFor: host.surfaceFor,
  });
}

// Merged from browser/side-board.ts
/** What the conversation answers the column (main/board.ts): which runtime session its board belongs to, the task whose record is open, how the conversation stands, and by step the words of the person it was added on. */
export interface BoardAnswer { readonly session: { readonly runtime_id: string; readonly session_id: string } | null; readonly current: string | null; readonly now: BoardNow; readonly sources: Readonly<Record<string, string>> }
/** What the column asks of the conversation: `watch` is answered once the answer differs from `known`; `open` names the round of this conversation the pressed line showed waiting for the person (`asks`); `go-on` lets a stopped conversation go on with the board; `away` says the column was put away. */
export type BoardAsk = { readonly request_id: string } & ({ readonly kind: "watch"; readonly known: BoardAnswer | null } | { readonly kind: "open"; readonly task: string; readonly asks?: string } | { readonly kind: "source"; readonly task: string } | { readonly kind: "go-on" } | { readonly kind: "away" });

/**
 * The task board of the Coding conversation in front, in the workbench's right column. It follows the board itself, on its own page grant;
 * the conversation tells it only whose board, and opens a task's record in its own tabs. The person's changes of a step go from here.
 */
export function mountSideBoard(host: CodingWorkbenchHost): void {
  const { root, scope, messages } = host;
  root.innerHTML = `<div class="coding-tasks" data-coding-tasks></div>`;
  const place = root.querySelector<HTMLElement>("[data-coding-tasks]")!, opened: OpenedStages = {};
  const request = pluginRequest({ pluginRoute: path => host.pluginRoute(path) }, { scope });
  let hand: BoardHand = {};
  let context: UiSideContext | null = null, epoch = -1, answer: BoardAnswer | null = null, asked = "", shown = false, opening: { readonly request: string; readonly kind: "open" | "source"; readonly task: string; readonly asks?: string } | undefined;
  let board: ReturnType<typeof followConversationBoard> | undefined, state: Parameters<typeof drawTasks>[1] = { kind: "loading" };

  const ask = (command: Omit<BoardAsk, "request_id"> & Record<string, unknown>, focus = false) => {
    if (!context) return "";
    const request_id = crypto.randomUUID();
    messages.send({ type: "molis:side-context-command", context_epoch: epoch, ...(focus ? { focus } : {}), command: { request_id, ...command } });
    return request_id;
  };
  const asking = (id: string) => {
    const task = state.kind === "loading" ? undefined : state.view?.tasks.find(one => one.id === id);
    return task?.state === "waiting" && task.attempt?.session_id === answer?.session?.session_id ? task.attempt?.run_id : undefined;
  };
  const go = (kind: "open" | "source", task: string, asks?: string) => { opening = { request: ask({ kind, task, ...(kind === "open" ? { asks } : {}) }, true), kind, task, asks }; };
  const open = (task: string) => go("open", task, asking(task));
  const watch = () => { asked = ask({ kind: "watch", known: answer }); };
  const draw = () => {
    // Not answered yet is not "no tasks": nothing is said until the conversation says whose board it is.
    if (context && !answer) { paintBoard(place, ""); return; }
    if (answer?.session) { const { sources } = answer; drawTasks(place, state, opened, hand, answer.now, answer.current ?? undefined, task => sources[task.id]); }
    else paintBoard(place, `<p class="mw-tasks__notice">${t(context ? "coding.tasks.none" : "coding.tasks.no-conversation")}</p>`);
  };
  const follow = () => {
    board?.stop();
    board = undefined;
    state = { kind: "loading" };
    if (shown && answer?.session) board = followConversationBoard(host.boards, answer.session, next => { state = next; draw(); });
    draw();
  };
  const receive = (message: UiPageMessage) => {
    if (message.type === "molis:side-context") {
      const next = message.context as UiSideContext | null, at = Number(message.context_epoch);
      if (at < epoch) return;
      const same = Boolean(context && next?.object_ref.id === context.object_ref.id);
      context = next; epoch = at;
      if (!same) { answer = null; opening = undefined; hand = {}; for (const stage of Object.keys(opened)) delete opened[stage]; follow(); }
      // The shell forgets an ask when the conversation moves (another object, tab or pane), without a word: asked again under each context.
      if (shown) watch();
    } else if (message.type === "molis:side-context-result" && message.request_id === asked) {
      asked = "";
      if (!message.stale && message.object_id === context?.object_ref.id) {
        const next = message.answer as BoardAnswer, moved = JSON.stringify(next.session) !== JSON.stringify(answer?.session);
        answer = next;
        if (moved) follow(); else draw();
      }
      if (shown) watch();
    } else if (message.type === "molis:side-context-result" && message.request_id === opening?.request) {
      const { kind, task, asks } = opening!;
      opening = undefined;
      if (message.stale) go(kind, task, asks);
    }
  };
  boardActions(place, scope, () => opened, () => hand, { redraw: draw, open, openSource: task => go("source", task), readAgain: () => board?.readAgain(), goOn: () => ask({ kind: "go-on" }, true),
    change: change => request<AgentBoardChangeResult>("POST", "/sessions/" + encodeURIComponent(context!.object_ref.id) + "/steps", { change }) });
  scope.own(messages.listen(receive));
  scope.whenVisible(signal => {
    shown = true;
    messages.send({ type: "molis:side-ready" });
    follow();
    if (context) watch();
    // How long a task has run is said in minutes.
    const clock = setInterval(draw, 30_000);
    signal.addEventListener("abort", () => clearInterval(clock), { once: true });
    return () => { shown = false; asked = ""; ask({ kind: "away" }); follow(); };
  });
}

/**
 * The plan of the Coding conversation in front, beside it. Changes of the plan go from here; what only the conversation can do (starting a
 * round, telling the AI something, opening a step's record) is asked of it, and it says what the plan is and how far it has got.
 */
export function mountSidePlan(host: CodingWorkbenchHost): void {
  const { root, scope, messages } = host;
  root.innerHTML = `<div class="coding-plan-side" data-coding-plan-page></div>`;
  const place = root.querySelector<HTMLElement>("[data-coding-plan-page]")!;
  const request = pluginRequest({ pluginRoute: path => host.pluginRoute(path) }, { scope });
  let context: UiSideContext | null = null, epoch = -1, known = "", asked = "", shown = false;
  /** What was asked of the conversation and is not answered yet. */
  const waiting = new Map<string, { readonly done: (known: boolean) => void; readonly failed: (error: unknown) => void }>();
  const session = () => context!.object_ref.id;
  const send = (command: PlanAskInput, focus = false) => {
    const request_id = crypto.randomUUID();
    messages.send({ type: "molis:side-context-command", context_epoch: epoch, ...(focus ? { focus } : {}), command: { request_id, ...command } });
    return request_id;
  };
  const ask = (command: PlanAskInput, focus = false) => new Promise<boolean>((done, failed) => { waiting.set(send(command, focus), { done, failed }); });
  const watch = () => { if (context) asked = send({ kind: "plan-watch", known }); };
  const fail = (error: unknown) => host.showToast(typeof error === "string" ? error : molisWorkRequest.text(error), { tone: "error" });
  const requests = planRequests((path, method, body) => request(method ?? "GET", path, body as Record<string, unknown> | undefined), () => { if (context) send({ kind: "plan-read" }); });
  const page = planPage(place, { scope, ...requests, failed: fail,
    change: async change => { await request("POST", "/sessions/" + encodeURIComponent(session()) + "/steps", { change }); await ask({ kind: "plan-read" }); },
    run: revision => ask({ kind: "plan-run", revision }), revise: revision => ask({ kind: "plan-revise", revision }), goOn: () => ask({ kind: "plan-go-on" }), stop: () => void ask({ kind: "plan-stop" }).catch(fail),
    say: (step, words) => ask({ kind: "plan-say", step, words }), openStep: task => void ask({ kind: "plan-step", task }, true).catch(fail),
    // The press is this view's own, so the document is asked for from here; the conversation hears what was made of it.
    saveDocument: (plan, made) => { send({ kind: "plan-document", run: plan.source.run_id, of: made.of }); handDocument(plan.source.session_id, made); },
    openDocument: ({ kind, id, title }) => { const surface = host.surfaceFor?.(kind); if (surface) host.openItem?.(surface, id, title); } });
  const receive = (message: UiPageMessage) => {
    if (message.type === "molis:side-context") {
      const next = message.context as UiSideContext | null, at = Number(message.context_epoch);
      if (at < epoch) return;
      const same = Boolean(context && next?.object_ref.id === context.object_ref.id);
      context = next; epoch = at;
      if (!same) { known = ""; page.show(next ? undefined : null); }
      // The shell forgets an ask when the conversation moves (another object, tab or pane), without a word: whether it got there is not known.
      for (const [id, { done }] of waiting) { waiting.delete(id); done(false); }
      if (shown) watch();
    } else if (message.type === "molis:side-context-result" && message.request_id === asked) {
      asked = "";
      if (!message.stale && message.object_id === context?.object_ref.id) { const answer = message.answer as PlanAnswer; known = JSON.stringify(answer); page.show(answer.picture); }
      if (shown) watch();
    } else if (message.type === "molis:side-context-result") {
      const { done, failed } = waiting.get(String(message.request_id)) ?? {};
      waiting.delete(String(message.request_id));
      if (typeof message.error === "string") failed?.(message.error); else done?.(true);
    }
  };
  scope.own(messages.listen(receive));
  scope.whenVisible(() => {
    shown = true;
    messages.send({ type: "molis:side-ready" });
    page.again();
    watch();
    return () => { shown = false; asked = ""; void page.flush(); if (context) send({ kind: "plan-away" }); };
  });
}
