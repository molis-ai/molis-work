import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isTerminalAgentPhase, type AgentConversationBoardFrame, type AgentRunView, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantStreamFrame, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { webSurfaceSession } from "../web-sessions.js";
import { responseAbortSignal } from "../web-entry-actions.js";
import { hostLog } from "../host-log.js";
import { assistantErrors } from "./assistant-errors.js";
import { assistantReadAccess } from "./assistant-work-access.js";
import { sessionRef, RUNTIME } from "./assistant-service-shared.js";
import { checkAssistantOwner } from "./assistant-sdk-subtasks.js";
import { readChildList } from "./assistant-work-view.js";
import { streamChanges } from "./assistant-stream-changes.js";
import type { AssistantHttpPorts } from "./assistant-http.js";
import type { AssistantService } from "./assistant-service.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import type { AssistantRunSource } from "./assistant-work-reads.js";

// One repaint at 60 Hz (CUI-01). This bounds the frequency of publishing, never the text.
const FRAME_MS = 16;

type Payload<T> = T extends unknown ? Omit<T, "sequence"> : never;
type Message = Payload<AssistantStreamFrame>;

export async function followAssistantWork(response: ServerResponse, ports: AssistantHttpPorts, workId: string, projectId: string,
  { store, service }: { store: AssistantStore; service: AssistantService }, assertPage: () => void, draw: (view: AssistantWorkView) => void) {
  const work = store.get(LOCAL_PERSON_ACTOR_ID, workId);
  const access = assistantReadAccess(ports, work, projectId, assertPage);
  const session = webSurfaceSession(), close = new AbortController();
  const signal = AbortSignal.any([responseAbortSignal(response), service.continuations.signal, close.signal, ...(session ? [session] : [])]);
  let sequence = 0;
  const encode = (data: Message) => `data: ${JSON.stringify({ ...data, sequence: ++sequence })}\n\n`;
  const finish = (type: "clear" | "end") => {
    if (!signal.aborted && response.headersSent && !response.writableEnded) response.end(encode({ type }));
    close.abort();
  };
  const revoke = () => finish("clear");
  const stops: Array<() => void> = [access.subscribe(revoke)];
  try {
    await ports.agentReady();
    signal.throwIfAborted();
    const adapter = ports.agentHost.adapter(RUNTIME);
    if (work.session_id) await checkAssistantOwner(adapter, work);
    access.check();
    signal.throwIfAborted();
    const state = new WorkStream(work, service, adapter, signal, draw);
    const check = () => {
      signal.throwIfAborted();
      access.check();
      const live = store.get(work.actor_id, workId);
      if (live.archived !== work.archived || live.scope.project_id !== projectId) throw assistantErrors.scope("The original work is no longer available.", { key: "workbench.assistant-stream.closed" });
      // Handing this same work to another executor changes the stream owner.
      // Close the old stream; the authorised work itself remains open.
      if (live.session_id !== work.session_id || live.executor.kind !== work.executor.kind) {
        finish("end");
        signal.throwIfAborted();
      }
    };
    stops.push(store.onChange((id, reason) => {
      if (id !== workId && !state.related(id)) return;
      if (reason === "removed" && id === workId) { revoke(); return; }
      try { check(); } catch { revoke(); return; }
      if (reason === "subtasks" && id === workId) state.childrenChanged();
      else if (reason !== "draft") state.invalidate(reason === "round" || reason === "objects");
    }), () => state.stop());
    check();
    state.start();
    response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.flushHeaders();
    for (;;) {
      await state.ready();
      signal.throwIfAborted();
      if (response.writableNeedDrain) await once(response, "drain", { signal });
      // Do not even assemble a new projection after the originating page left.
      try { check(); } catch { revoke(); return; }
      for (const message of await state.take()) {
        try { check(); } catch { revoke(); return; }
        if (!response.write(encode(message))) await once(response, "drain", { signal });
        if (message.type === "end") return;
      }
    }
  } catch (error) {
    if (!response.headersSent && !response.destroyed) {
      if (signal.aborted) throw assistantErrors.scope("The conversation was closed before the stream opened.", { key: "workbench.assistant-stream.closed" });
      throw error;
    }
    if (!signal.aborted) hostLog.warn("assistant", "stream_interrupted", error);
  } finally {
    close.abort();
    for (const stop of stops) stop();
    if (response.headersSent && !response.destroyed && !response.writableEnded) response.end();
  }
}

/** Latest-value slots, not an event queue. There is only one waiter even when
 * the network is blocked; a full read and an event can never publish out of order. */
class WorkStream {
  private latest?: AgentRunView;
  private sent?: AgentRunView;
  private changes?: ReturnType<typeof streamChanges>;
  private board?: AgentConversationBoardFrame;
  private version = -1;
  private snapshot = true;
  private sdkChanged = false;
  private objects?: Pick<AssistantWorkView, "objects" | "objects_next_cursor">;
  private children = new Set<string>();
  private runId?: string;
  private offRun?: () => void;
  private offBoard?: () => void;
  private wake?: () => void;
  private last = 0;

  constructor(private readonly work: StoredWork, private readonly service: AssistantService, private readonly adapter: AgentRuntimeAdapter,
    private readonly signal: AbortSignal, private readonly draw: (view: AssistantWorkView) => void) {}

  start() {
    if (!this.work.session_id || this.work.executor.kind !== "assistant") return;
    const boards = this.adapter.conversationBoard;
    const unreadable = () => { this.board = { type: "unreadable" }; this.wake?.(); };
    if (!boards) return unreadable();
    try {
      this.offBoard = boards.observe(sessionRef(this.work), view => {
        if (view.session_id !== this.work.session_id || view.version < this.version) return;
        this.version = view.version;
        this.board = { type: "view", view };
        this.wake?.();
      }, unreadable);
    } catch { unreadable(); }
  }
  childrenChanged() { this.sdkChanged = true; this.wake?.(); }
  related(id: string) { return this.children.has(id); }
  invalidate(objects: boolean) { this.snapshot = true; if (objects) this.objects = undefined; this.wake?.(); }
  stop() { this.offRun?.(); this.offBoard?.(); }

  async ready() {
    this.signal.throwIfAborted();
    if (!this.snapshot && !this.sdkChanged && !this.board && this.sent === this.latest) await new Promise<void>((resolve, reject) => {
      const abort = () => { this.wake = undefined; reject(this.signal.reason); };
      this.wake = () => { this.signal.removeEventListener("abort", abort); this.wake = undefined; resolve(); };
      this.signal.addEventListener("abort", abort, { once: true });
    });
    const remaining = FRAME_MS - (performance.now() - this.last);
    if (remaining > 0) await delay(remaining, undefined, { signal: this.signal });
    this.last = performance.now();
  }

  private observe(source?: AssistantRunSource) {
    const run = source?.run;
    if (run && run.ref.session_id !== this.work.session_id) throw assistantErrors.scope("Run is outside this conversation.", { key: "workbench.assistant-stream.closed" });
    if (this.runId === run?.ref.run_id && (!run || this.offRun && !isTerminalAgentPhase(run.phase))) return;
    this.offRun?.();
    this.runId = run?.ref.run_id;
    this.latest = undefined;
    this.offRun = run && !isTerminalAgentPhase(run.phase) ? this.adapter.observe(run.ref, view => {
      if (view.ref.run_id !== this.runId || view.ref.session_id !== this.work.session_id) return;
      this.latest = view;
      this.wake?.();
    }) : undefined;
  }

  async take(): Promise<Message[]> {
    const result: Message[] = [];
    const current = this.latest;
    if (current && current !== this.sent && this.changes) {
      const update = this.changes(current);
      this.sent = current;
      if ("snapshot" in update) this.invalidate(update.refreshObjects);
      else if (update.changes.length && !this.snapshot) result.push({ type: "round", run_id: current.ref.run_id, changes: update.changes });
    }
    if (this.snapshot) {
      this.snapshot = this.sdkChanged = false;
      let source: AssistantRunSource | undefined;
      const view = await this.service.read(this.work.work_id, { capture: value => { source = value; }, objects: this.objects });
      this.signal.throwIfAborted();
      if (this.snapshot) return [];
      this.objects = { objects: view.objects, objects_next_cursor: view.objects_next_cursor };
      this.children = new Set(view.delegated?.map(child => child.work_id));
      const sameRun = this.runId === source?.run.ref.run_id;
      this.observe(source);
      this.changes = source && streamChanges(source, view.objects, view.rounds.at(-1)?.materials);
      // An unchanged observation sampled before the read cannot supersede that read.
      this.sent = sameRun && this.latest === current ? current : source?.run;
      // Terminal runs need no more text events. The board remains live after the parent.
      if (!this.offRun) this.latest = this.sent;
      this.draw(view);
      result.push({ type: "snapshot", view });
      if (!this.work.session_id || this.work.executor.kind !== "assistant") return [...result, { type: "end" }];
    }
    if (this.sdkChanged && !this.snapshot) {
      this.sdkChanged = false;
      result.push({ type: "subtasks", value: await readChildList(this.service.sdkSubtasks, this.work.work_id) });
    }
    if (this.snapshot) return []; // An awaited child read lost to a change of work.
    if (this.board) { result.push({ type: "board", board: this.board }); this.board = undefined; }
    return result;
  }
}
