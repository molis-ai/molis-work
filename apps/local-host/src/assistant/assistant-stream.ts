import { once } from "node:events";
import type { ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_PERSON_ACTOR_ID, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isTerminalAgentPhase, type AgentConversationBoardFrame, type AgentConversationBoardView, type AgentRunView, type AgentRuntimeAdapter, agentRunPatch, isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantStreamFrame, AssistantWorkView, AssistantRoundChange } from "@molis-ai/molis-work-contracts/services/assistant";
import { webSurfaceSession, hostLog, readText } from "@molis-ai/molis-work-host-base";
import { responseAbortSignal } from "../web-entry-actions.js";
import { assistantErrors, originalDecisionRequired, assistantFailure } from "./assistant-errors.js";
import { sessionRef, RUNTIME, workReference } from "./assistant-service-shared.js";
import { checkAssistantOwner } from "./assistant-work-subtasks.js";
import { readChildList, type AssistantRunSource } from "./assistant-work-reads.js";
import type { AssistantHttpPorts } from "./assistant-http.js";
import type { AssistantService } from "./assistant-service.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { isDeepStrictEqual } from "node:util";
import { assistantTextStream } from "@molis-ai/molis-work-app-workbench";
import { stateOf } from "./assistant-present.js";
import { drawAssistantTurn } from "./assistant-view-html.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { onHomePermissionRevoked } from "../permission-host.js";
import { pluginPagesFor } from "../plugin-page-authority.js";
import { localPersonCaller } from "../local-web-actions.js";
import { ASSISTANT_LINE_ACTIONS } from "./assistant-line-actions.js";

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
    }), pluginPagesFor(ports.homeDirectory).events.raised(({ owner }) => { if (owner.partition_id === projectId) state.jobsChanged(owner.provider_id); }), () => state.stop());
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
  /** The board as the runtime last gave it, and which reading of its jobs is the latest: an older one that answers late is dropped. */
  private seen?: AgentConversationBoardView;
  private reading = 0;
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
        this.seen = view;
        this.showBoard();
      }, unreadable);
    } catch { unreadable(); }
  }
  /** A plugin whose background work this board shows said that something of its own changed. */
  jobsChanged(provider: string) { if (this.seen?.tasks.some(task => task.job?.action.provider_id === provider)) this.showBoard(); }
  private showBoard() {
    const view = this.seen!, reading = ++this.reading;
    void this.service.jobs.board(this.work, view).then(shown => {
      if (reading !== this.reading || this.signal.aborted) return;
      this.board = { type: "view", view: shown };
      this.wake?.();
    }, () => undefined);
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

function changedTail<T>(before: readonly T[], after: readonly T[]) {
  let from = 0;
  while (from < before.length && from < after.length && isDeepStrictEqual(before[from], after[from])) from++;
  if (from !== before.length || from !== after.length) return { from, entries: after.slice(from) };
}

type Changes = { changes: AssistantRoundChange[] } | { snapshot: true; refreshObjects: boolean };

/** Diff runtime-owned immutable events, but publish only Assistant fields. The first
 * observation may be a different instance of the snapshot or already ahead of it. */
export function streamChanges(source: AssistantRunSource, objects: AssistantWorkView["objects"], materials?: AssistantWorkView["rounds"][number]["materials"]) {
  let previous = source.run;
  let drawing: { id: string; append: ReturnType<typeof assistantTextStream> } | undefined;
  return (current: AgentRunView): Changes => {
    const before = previous;
    previous = current;
    const changes: AssistantRoundChange[] = [];
    const patch = agentRunPatch(before, current);
    if (!patch || patch.type !== "patch") return { changes };
    const changed = (key: keyof AgentRunView) => before[key] !== current[key] && !isDeepStrictEqual(before[key], current[key]);
    const phase = changed("phase");
    const ended = phase && isTerminalOrReconcilingAgentPhase(current.phase);
    const detail = phase && stateOf(before.phase, false) !== stateOf(current.phase, false)
      || changed("awaiting_input") || changed("skill_reads") || changed("todo") || changed("model_switch") || changed("stop_reason");
    if (ended) return { snapshot: true, refreshObjects: true };
    if (patch.activity) {
      const old = source.project(before).activity, next = source.project(current).activity;
      const tail = changedTail(old, next);
      if (tail) {
        const wrote = tail.entries.some((item, index) => {
          const previous = old[tail.from + index];
          return item.verb === "change" && item.state === "completed" &&
            (previous?.state !== "completed" || previous.verb !== "change" || previous.call_id !== item.call_id || previous.sequence !== item.sequence);
        });
        if (wrote) {
          return { snapshot: true, refreshObjects: true };
        }
        // Rebuild the verified Skill links when a method first returns. No
        // related object changed and no plugin surface needs to be read.
        if (tail.entries.some((item, i) => item.skill?.status === "succeeded" && !old[tail.from + i]?.skill)) {
          return { snapshot: true, refreshObjects: false };
        }
        // While multiple approvals wait in the same phase, settling or adding one
        // changes tool activity without leaving `awaiting-review`; refresh the reviews list.
        if (current.phase === "awaiting-review") {
          return { snapshot: true, refreshObjects: false };
        }
        changes.push({ type: "activity-upsert", tail });
      }
    }
    if (detail) return { snapshot: true, refreshObjects: false };
    if (patch.turns) {
      const a = before.turns.at(-1), b = current.turns.at(-1);
      if (a?.kind === "assistant" && b?.kind === "assistant" && a.turn_id === b.turn_id && patch.turns.from === before.turns.length - 1
        && patch.turns.entries.length === 1 && b.text.startsWith(a.text) && b.text.length > a.text.length) {
        if (drawing?.id !== a.turn_id) {
          drawing = { id: a.turn_id, append: assistantTextStream(objects, readText, materials) };
          drawing.append(a.text);
        }
        const text = b.text.slice(a.text.length);
        changes.push({ type: "turn-delta", turn_id: b.turn_id, from: a.text.length, text, html: drawing.append(text) });
      } else {
        // A new turn, correction or an input receipt. Tail indexes are those of
        // the public list, never the runtime's unfiltered indexes.
        const tail = changedTail(source.project(before).turns, source.project(current).turns);
        if (tail) {
          drawing = undefined;
          changes.push({ type: "turns", tail: { from: tail.from, entries: tail.entries.map(turn => drawAssistantTurn(turn, objects, readText, undefined, materials)) } });
        }
      }
    }
    if (phase || changed("retry_wait")) changes.push({ type: "phase", phase: current.phase, retry_wait: current.retry_wait });
    if (changed("usage")) changes.push({ type: "usage", usage: current.usage });
    return { changes };
  };
}

type WorkAccess = "read" | "write" | "decision";

const unavailable = () => assistantFailure(assistantErrors.scope(
  "The original conversation is no longer accessible.", { key: "workbench.assistant-stream.closed" },
));

/** Transport authority comes from the page; the actor and the partition come from
 * the stored work. No session, run or task id supplied by the browser is trusted. */
function partitionReader(ports: AssistantHttpPorts, reference: LocalHostProjectReference, actorId: string) {
  const projectId = reference.project_id;
  const caller = localPersonCaller(reference, []);
  const permissions = ports.localHost.permissions?.service;
  const scope = { kind: "partition", partitionId: projectId } as const;
  if (!permissions) throw unavailable();
  const readable = () => {
    if (ports.localHost.permissions?.service !== permissions
      || caller.actor_id !== actorId || !ports.localHost.overviewReadable(caller, [projectId]).includes(projectId)) return false;
    const access = permissions.check({ scope, caller, subject: { kind: "human" }, effect: "read",
      capability: capability.action(ASSISTANT_LINE_ACTIONS.events.capability_id) });
    return access.verdict === "allow";
  };
  return { readable, subscribe(revoke: () => void) {
    // The Home channel excludes executor lifetime transitions. The delegation
    // owner handles those without revoking the person's view of the work.
    return onHomePermissionRevoked(ports.homeDirectory, event => {
      // clientUse gates an outside caller entering the space (C-09). This
      // human reader and its material providers never use that caller's grant.
      if (event.capability === capability.clientUse) return;
      // A revoked provider may have supplied an excerpt or a label on the page.
      // Drop the projection rather than continuing from its old object page.
      if (event.scopeKey === "home" || event.scopeKey === permissionScopeKey(scope)) revoke();
    });
  } };
}

export function assistantReadAccess(ports: AssistantHttpPorts, work: StoredWork, projectId: string, assertPage: () => void, mode: WorkAccess = "read") {
  const reference = workReference(work);
  // A decision from a different project is refused before opening the card.
  // Neither the existence of a particular suggestion nor its contents are needed.
  if (reference.project_id !== projectId) throw mode === "decision" ? assistantFailure(originalDecisionRequired()) : unavailable();
  return checkedAccess(partitionReader(ports, reference, work.actor_id), assertPage);
}

function checkedAccess(access: ReturnType<typeof partitionReader>, assertPage: () => void) {
  const check = () => {
    assertPage();
    if (!access.readable()) throw unavailable();
  };
  check();
  return { check, subscribe: access.subscribe };
}

/** Work listing is Home-wide. Only ask for the person's own partitions, once per
 * partition for each pass, before preparing rows and before returning them. */
export function readableWorkPartitions(ports: AssistantHttpPorts, rows: readonly StoredWork[]) {
  const checked = new Set<string>(), visible = new Set<string>();
  for (const work of rows) {
    const project = work.scope.project_id;
    if (checked.has(project)) continue;
    checked.add(project);
    if (partitionReader(ports, workReference(work), work.actor_id).readable()) visible.add(project);
  }
  return visible;
}

/** The same page and permission lifetime covers a read in flight and any command it enabled.
 * A later grant never revives a request that already lost its authority. The action gateway
 * still owns the effect and the Run owner still verifies the attempt. */
export async function withAssistantWork<T>(
  response: ServerResponse, ports: AssistantHttpPorts, store: AssistantStore, workId: string,
  projectId: string | undefined, assertPage: () => void, lifetime: AbortSignal,
  mode: WorkAccess, use: (control: { signal: AbortSignal; assertCurrent(): void }) => Promise<T>,
) {
  assertPage();
  const work = store.get(LOCAL_PERSON_ACTOR_ID, workId);
  // A person can open a work from the Home-wide list before its project is known.
  // The unbound snapshot and receipt use the stored work to choose the partition.
  const access = assistantReadAccess(ports, work, projectId ?? work.scope.project_id, assertPage, mode);
  // A write can create a session, change executor or archive the work itself.
  // Its owner checks those transitions. A read cannot change them.
  return withinAccess(response, access, lifetime, use, revoke => store.onChange((id, reason) => {
    if (id !== workId) return;
    if (reason === "removed") return revoke();
    if (mode === "read" && reason !== "draft") {
      const current = store.get(work.actor_id, id);
      if (current.session_id !== work.session_id || current.archived !== work.archived || current.executor.kind !== work.executor.kind) revoke();
    }
  }));
}

/** The page can request material suggestions before a Work exists. */
export function withAssistantPageRead<T>(
  response: ServerResponse, ports: AssistantHttpPorts, project: LocalHostProjectReference,
  assertPage: () => void, lifetime: AbortSignal, use: (control: { signal: AbortSignal; assertCurrent(): void }) => Promise<T>,
) {
  const access = checkedAccess(partitionReader(ports, project, LOCAL_PERSON_ACTOR_ID), assertPage);
  return withinAccess(response, access, lifetime, use);
}

async function withinAccess<T>(
  response: ServerResponse, access: ReturnType<typeof checkedAccess>, lifetime: AbortSignal,
  use: (control: { signal: AbortSignal; assertCurrent(): void }) => Promise<T>, watch?: (revoke: () => void) => () => void,
) {
  const revoked = new AbortController(), session = webSurfaceSession();
  const signal = AbortSignal.any([responseAbortSignal(response), revoked.signal, lifetime, ...(session ? [session] : [])]);
  const revoke = () => revoked.abort();
  const off = access.subscribe(revoke);
  const stop = watch?.(revoke);
  // Keep the first cause for this call only. A compensating write must
  // still recheck access for itself after a transient failure.
  let interrupted: unknown;
  const assertCurrent = () => {
    if (signal.aborted) throw unavailable();
    try { access.check(); }
    catch (error) { interrupted ??= error; throw error; }
  };
  let result: T;
  try { result = await use({ signal, assertCurrent }); }
  catch (error) {
    // A refusal can carry a work or draft too. Keep only a static recovery
    // instruction wrapping this very check when it interrupted a partial write.
    if (!signal.aborted && interrupted instanceof ActionError && error instanceof ActionError
      && error.cause === interrupted && error.code === interrupted.code && error.recovery === "check_result"
      && error.text_key && !error.text_args && !error.details) {
      throw new ActionError(interrupted.code, interrupted.message, { text_key: error.text_key, recovery: error.recovery });
    }
    assertCurrent();
    throw error;
  } finally { stop?.(); off(); }
  assertCurrent();
  return result;
}
