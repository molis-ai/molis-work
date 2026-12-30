import { createAssistant } from "../../browser/assistant/island.js";
import { mountAttention } from "../../browser/shell/attention.js";
import { subscribeShellEvents } from "../../browser/shell-event-stream.js";
import type { ShellUi } from "../../browser/shell/ports.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { accountTransition } from "../../browser/account-transition.js";
import { installTaskFloatShell } from "../../browser/work-line-layout.js";
import type { AssistantBoardSamples } from "../assistant-board-frame.js";
/**
 * The component board's Assistant frame (apps/workbench/src/assistant-board-frame.ts, specs/visual-ui-experience VUX-39): a
 * stand-in for the Host that answers the shipped island from fixed works, and the frame's two simulated actions.
 *
 * - Reads under `route()` are answered from the samples the Host drew. The same `/api/events` connection that announces
 *   the initial attention state also tells the live Assistant to read the work again when 「推进一步」 advances it.
 * - Writes are refused with one plain reason, so a confirmation, a Send or an image the Host would read all fail where the
 *   island shows a failure. In memory it keeps a work's unsent text, takes the answer to the sample question (the round goes
 *   on to its end), closes the interrupted round once it is checked, and keeps what is done to the notifications — so the success path
 *   is on the board beside the failure.
 * - The notifications come through the page's own attention reader, which the frame runs as the workbench does: the
 *   stand-in answers its `/api/attention` read with the samples' and no background tasks, and says once on its
 *   `/api/events` stream that there is something to read.
 * - Every other request to `/api/` is refused too: nothing in the frame reaches the real Host.
 * - The island's per-viewer memory (`molis.assistant.*`: the open work, its tabs, drafts) is kept in memory, so the frame never
 *   changes what the workbench on this computer remembers; theme and density stay the page's own.
 * - It takes focus only once the person is in it (a focus call before that does nothing), so it never scrolls the board.
 * - 「带上三个文件」 picks files through the island's own file input: a text file it reads, a kind it refuses before reading
 *   and a picture the stand-in Host refuses, so the strip shows the parts that failed beside the one that went in.
 */
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AssistantSubtaskView, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
type View = AssistantWorkView;
type Samples = AssistantBoardSamples & {
  /** The lines beside each field for a questionnaire answer the Runtime refuses, by question, as the Host drew them. */
  refused: Record<string, Record<string, string>> };
type Page = Window & { readText?: (text: string, values?: Record<string, string | number>) => string; molisWorkRequest?: Pick<UiRequest, "toast"> };

const page = window as Page;
const one = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const data = JSON.parse(one("#mw-asst-data").textContent ?? "{}") as { samples: Samples; current: string | null; answer: "ok" | "refused" };
const S = data.samples;
const epoch = crypto.randomUUID();
const PREFIX = "/projects/" + encodeURIComponent(S.project.id);
const simulated = () => uiText.text("workbench.assistant-frame.sample-does-not-carry-out-simulated");

// The island's own memory, in memory: the open work and the tabs of every sample work, so the list and the tabs start full.
// A sub-task opens from the work that handed it on, so only the works the person started have tabs.
const held = new Map<string, string>([[`molis.assistant.tabs:${S.project.id}`, JSON.stringify(S.works.filter((work) => !work.delegated_by).map((work) => work.work_id))]]);
if (data.current) held.set(`molis.assistant.current:${S.project.id}`, data.current);
const real = window.localStorage;
const mine = (key: string) => key.startsWith("molis.assistant.");
const storage = {
  getItem: (key: string) => mine(key) ? held.get(key) ?? null : real.getItem(key),
  setItem: (key: string, value: string) => { if (mine(key)) held.set(key, String(value)); else real.setItem(key, value); },
  removeItem: (key: string) => { if (mine(key)) held.delete(key); else real.removeItem(key); },
};
Object.defineProperty(window, "localStorage", { configurable: true, get: () => storage });

// The frame is one specimen on a long page: the island focuses its input when a work opens, and focus in a frame scrolls the
// board to it. Until the person is in the frame, its focus calls do nothing, so it never takes the board's focus or scroll.
const focus = HTMLElement.prototype.focus;
HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) { if (document.hasFocus()) focus.call(this, options); };

let sequence = 0;
const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
const encodeFrame = (frame: ShellEventFrame) =>
  new TextEncoder().encode(`id: ${epoch}:${frame.seq}\nevent: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`);
function openStream(signal?: AbortSignal | null) {
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const close = () => { if (streams.delete(controller)) controller.close(); };
  return new ReadableStream<Uint8Array>({
    start(target) {
      controller = target;
      if (signal?.aborted) { controller.close(); return; }
      streams.add(controller);
      signal?.addEventListener("abort", close, { once: true });
      controller.enqueue(encodeFrame({ seq: ++sequence, kind: "attention", partition_id: S.project.id }));
    },
    cancel() {
      streams.delete(controller);
      signal?.removeEventListener("abort", close);
    },
  });
}
const readers = new Set<(id: string, next: View) => void>();
function openWork(id: string, initial: View, signal?: AbortSignal | null) {
  let sequence = 0;
  let reader: (id: string, next: View) => void;
  const channel = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (event: object) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ ...event, sequence: ++sequence })}\n\n`));
      if (signal?.aborted) return controller.close();
      reader = (key, view) => { if (key === id) write({ type: "snapshot", view }); };
      readers.add(reader);
      signal?.addEventListener("abort", () => { if (readers.delete(reader)) controller.close(); }, { once: true });
      reader(id, initial);
      write({ type: "board", board: { type: "view", view: { version: 0, session_id: initial.work.session_id, tasks: [] } } });
    },
    cancel() { readers.delete(reader); },
  });
  return new Response(channel, { headers: { "content-type": "text/event-stream" } });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refuse = () => json({ error: simulated(), code: "workbench.board_sample" }, 409);
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Publish once, after both reads expose the new state. */
const moveOn = (id: string, next: View) => {
  S.views[id] = next;
  S.works = S.works.map((work) => work.work_id === id ? next.work : work);
  const frame = encodeFrame({ seq: ++sequence, kind: "platform", partition_id: null, topic: "assistant" });
  for (const stream of streams) stream.enqueue(frame);
  for (const reader of readers) reader(id, next);
  return json(copy(next));
};

/**
 * An answer takes a moment to reach the Host (simulated, so the card's busy state is seen), then the Host takes it and the round
 * goes on, or — with 回答问卷 · 被拒 — refuses it the way the Runtime refuses a questionnaire, with a line beside the field.
 */
const ANSWER_MS = 900;
const answerQuestion = (id: string, body: string | null) => new Promise<Response>((resolve) => setTimeout(() => {
  const pending = String((JSON.parse(body ?? "{}") as { pending_id?: unknown }).pending_id ?? ""), errors = S.refused[pending];
  if (data.answer === "refused" && errors) resolve(json({ error: uiText.text("workbench.assistant-frame.answer-was-not-taken-simulated"), code: "assistant.invalid", details: { errors } }, 400));
  else resolve(S.answered[id] ? moveOn(id, S.answered[id]!) : refuse());
}, ANSWER_MS));

/** A part as the Host hands it to the page: what was said in it, and that nothing is sent from here. */
const subtaskOf = ({ work, rounds, reviews }: AssistantWorkView): AssistantSubtaskView => ({ work_id: work.work_id, project_id: work.scope.project_id, parent: { title: work.delegated_by!.title }, reviews: copy(reviews), process: rounds.flatMap(round => copy(round.activity)),
  conversation: { phase: rounds.at(-1)?.phase === "completed" ? "completed" : "running", questions: [], input_unavailable: simulated(), child: { role_id: work.work_id, role_name: work.title },
    messages: rounds.flatMap(round => copy([{ turn_id: "input", kind: "notice" as const, text: round.text, at: round.started_at }, ...round.turns]).map(turn => ({ ...turn, run: { session_id: "", run_id: round.run_id } }))) },
  part: { work: copy(work), unconfirmed: true } });

const READS: Record<string, () => unknown> = {
  works: () => ({ items: copy(S.works), next_cursor: null }), characters: () => ({ catalog: null, role_tools: [] }), names: () => [],
  capabilities: () => ({ capabilities: [] }), methods: () => ({ methods: [] }), "surface-kinds": () => ({ kinds: [] }),
};
function answer(url: URL, method: string, body: string | null, signal?: AbortSignal | null): Response | Promise<Response> {
  const parts = url.pathname.slice((PREFIX + "/api/assistant/").length).split("/").map(decodeURIComponent);
  const id = parts[0] === "works" ? parts[1] ?? "" : "", view = S.views[id];
  if (method === "GET" && parts.length === 1 && READS[parts[0]!]) return json(READS[parts[0]!]!());
  if (method === "GET" && view && parts[2] === "stream") return openWork(id, view, signal);
  if (method === "GET" && view && parts.length === 2) return json(copy(view));
  if (method === "GET" && parts.length === 4 && parts[2] === "subtasks" && view?.work.delegated_by) return json(subtaskOf(view));
  if (method === "GET" && view && parts[2] === "surroundings" && S.surroundings[id]) return json(copy(S.surroundings[id]));
  if (method === "GET" && view && parts[2] === "recovery") return json(copy(S.recovery[id] ?? { blockers: [], rounds: [], steps: [] }));
  if (method === "POST" && view && parts[2] === "recovery" && S.closed[id]) return moveOn(id, S.closed[id]!);
  if (method === "POST" && view && parts[2] === "answer") return answerQuestion(id, body);
  if (method === "POST" && view && parts[2] === "question-draft") return json({});
  if (method === "POST" && view && parts[2] === "draft") {
    const draft = String((JSON.parse(body ?? "{}") as { draft?: unknown }).draft ?? "");
    for (const work of [view.work, ...S.works.filter((row) => row.work_id === id)]) work.draft = draft;
    return json({ work: copy(view.work) });
  }
  return refuse();
}
/** One change of the person's to the sample notifications: seen, taken away, or put off. */
function changeNotifications(body: string | null): Response {
  const { state, notification_id, work_id, until, banners } = JSON.parse(body ?? "{}") as { state?: string; notification_id?: string; work_id?: string; until?: string | null; banners?: string[] }, N = S.notifications;
  if (banners) return json({ banners });
  const meant = (one: { notification_id: string; work_id?: string }) => one.notification_id === notification_id || work_id !== undefined && one.work_id === work_id;
  const seen = N.items.filter(meant).map(one => ({ ...one, unseen: false }));
  if (state !== "seen" && !until) return refuse();
  N.items = N.items.flatMap(one => !meant(one) ? [one] : state === "seen" && one.waits ? [{ ...one, unseen: false }] : []);
  if (state === "seen") N.earlier = [...seen.filter(one => !one.waits), ...N.earlier];
  return json({});
}
// All requests made by the island use this stand-in. The public specimen document uses the board's own language loader.
window.molisWorkUiTransport = (input, init) => {
  const url = new URL(input, location.href), method = (init.method ?? "GET").toUpperCase();
  if (url.origin === location.origin && url.pathname === PREFIX + "/api/attention" && method === "GET") {
    return Promise.resolve(json({ background_tasks: { tasks: [], issues: [] }, notifications: { items: copy(S.notifications.items), put_off: [] }, board_cursor: null }));
  }
  if (url.origin === location.origin && url.pathname === "/api/notifications") return Promise.resolve(method === "GET" ? json({ items: copy(S.notifications.earlier), next_cursor: null }) : changeNotifications(typeof init.body === "string" ? init.body : null));
  if (url.origin === location.origin && url.pathname === "/api/events" && method === "GET") {
    return Promise.resolve(new Response(openStream(init.signal), { status: 200, headers: { "content-type": "text/event-stream" } }));
  }
  if (url.origin === location.origin && url.pathname.startsWith(PREFIX + "/api/assistant/")) return Promise.resolve(answer(url, method, typeof init?.body === "string" ? init.body : null, init.signal));
  return Promise.resolve(refuse());
};

// The same float and lazy conversation used in the project, with the sample transport already installed.
accountTransition({ scope: null });
const taskFloat = installTaskFloatShell({ dialog: "assistant-panel", back: () => taskFloat.hide() });

const toastNode = one("[data-toast]"), status = one("[data-asst-state]");
const toast = (message: unknown) => page.molisWorkRequest?.toast(toastNode, typeof message === "string" ? undefined : message, typeof message === "string" ? message : undefined, { ms: 2200 });

// 推进一步: the running work's next view, announced through the shared event stream.
one("[data-asst-advance]").addEventListener("click", () => {
  const id = Object.keys(S.next).find((key) => S.next[key]!.length);
  if (!id) { status.textContent = uiText.text("workbench.assistant-frame.sample-has-no-more-steps"); return; }
  moveOn(id, S.next[id]!.shift()!);
  status.textContent = uiText.text("workbench.assistant-frame.moved-one-step");
});

// 带上三个文件: one the island reads, one it will not take, one the stand-in Host refuses to read.
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
// They go where a person's dropped files go: onto the Assistant's composer (unified-input K3), whose strip says how each went.
one("[data-asst-attach]").addEventListener("click", () => {
  const box = document.querySelector<HTMLElement>("[data-assistant-composer] .mw-composer__box");
  if (!box) return;
  const picked = new DataTransfer();
  picked.items.add(new File(["# 会议记录\n\n- 周五 10:00 复盘\n- 只看首次使用\n"], "会议记录.md", { type: "text/markdown" }));
  picked.items.add(new File([new Uint8Array([80, 75, 3, 4])], "设计稿.zip", { type: "application/zip" }));
  picked.items.add(new File([PNG], "白板照片.png", { type: "image/png" }));
  box.dispatchEvent(new DragEvent("drop", { dataTransfer: picked, bubbles: true, cancelable: true }));
});

const board = {
  project: S.project,
  route: (path: string) => PREFIX + path,
  toast,
  openItem: (_surface: string, _id: string, title = "") => toast(uiText.text("workbench.assistant-frame.sample-does-not-open-title-simulated", { title })),
  /** Opens the panel on the starting work (or a new one) the way a page asks the Assistant to open. */
  start(island: unknown) {
    document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: data.current ? { work_id: data.current } : { new: true } }));
    return island;
  },
};

export function startBoard(ui: Pick<ShellUi, "interaction" | "receipts">) {
  // This standalone frame only loads the request client. Give the island the same stream as its attention reader.
  globalThis.molisWorkSubscribeShellEvents = subscribeShellEvents;
  board.start(createAssistant({
    translate: globalThis.t.text, route: board.route, headers: () => ({}), project: board.project,
    showToast: board.toast, openItem: board.openItem, pluginTitle: plugin => plugin,
    receipts: ui.receipts(globalThis.t.text),
    interaction: (root, host) => ui.interaction(root, { references: () => Promise.resolve({ items: [] }), ...host }),
  }));
  mountAttention({ translate: globalThis.t.text, projectId: board.project.id, openItem: board.openItem, route: board.route });
}
