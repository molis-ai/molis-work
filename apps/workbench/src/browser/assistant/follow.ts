import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { Api, Problem, View } from "./types.js";
import { workApiPath } from "./stage.js";
import { followPersonalWork } from "./work-stream.js";

interface FollowEntry {
  id: string; controller: AbortController; stream: { close(): void } | null;
  onVisibility: (() => void) | null; timer: number; inFlight: boolean; queued: boolean;
  dirty: boolean; lost: boolean; stopped: boolean;
}

/** Coalesce updates from the shell stream. A stopped entry can never publish to its successor. */
export const createFollower = (input: { read(id: string, signal: AbortSignal): Promise<View>; current(): string | null; show(view: View): boolean; followed(view: View): boolean; onMissing?(id: string, error: unknown): void }) => {
  let active: FollowEntry | null = null;
  const stop = () => {
    if (!active) return;
    const current = active;
    active = null;
    current.stopped = true;
    if (current.timer) { clearTimeout(current.timer); current.timer = 0; }
    if (current.onVisibility) { document.removeEventListener("visibilitychange", current.onVisibility); current.onVisibility = null; }
    current.controller.abort();
    try { current.stream?.close?.(); } catch { /* already closed */ }
  };
  const schedule = (entry: FollowEntry) => {
    if (entry.stopped || active !== entry || input.current() !== entry.id) return;
    if (document.hidden) { entry.dirty = true; return; }
    entry.dirty = false;
    if (entry.inFlight) { entry.queued = true; return; }
    if (entry.timer) return;
    entry.timer = window.setTimeout(() => {
      entry.timer = 0;
      void refresh(entry);
    }, 120);
  };
  const refresh = async (entry: FollowEntry) => {
    if (entry.stopped || active !== entry || input.current() !== entry.id) return;
    if (document.hidden) { entry.dirty = true; return; }
    entry.inFlight = true;
    try {
      const next = await input.read(entry.id, entry.controller.signal);
      if (entry.stopped || active !== entry || input.current() !== entry.id) return;
      // A newer view came in while this read was on its way (an action's answer, say): read once more, so what is in front is at least
      // as new as both, and decide whether to keep following from that read.
      if (!input.show(next)) { entry.queued = true; return; }
      if (!input.followed(next)) { stop(); return; }
    } catch (error) {
      if (entry.stopped || entry.controller.signal.aborted) return;
      const status = (error as { status?: number })?.status;
      if (status === 401 || status === 403 || status === 404) {
        input.onMissing?.(entry.id, error);
        stop();
        return;
      }
    } finally {
      entry.inFlight = false;
      if (entry.queued && !entry.stopped && active === entry && input.current() === entry.id) {
        entry.queued = false;
        if (document.hidden) entry.dirty = true;
        else schedule(entry);
      }
    }
  };
  return {
    stop,
    follow(id: string) {
      if (active && active.id === id) return;
      stop();
      const entry: FollowEntry = { id, controller: new AbortController(), stream: null, onVisibility: null, timer: 0, inFlight: false, queued: false, dirty: false, lost: false, stopped: false };
      active = entry;
      entry.onVisibility = () => {
        if (!document.hidden && entry.dirty) { entry.dirty = false; schedule(entry); }
      };
      document.addEventListener("visibilitychange", entry.onVisibility);
      entry.stream = globalThis.molisWorkSubscribeShellEvents?.({
        frame: (frame) => {
          if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "assistant") || (frame.kind === "attention" && frame.partition_id === null)) {
            schedule(entry);
          }
        },
        status: (state) => {
          if (state === "lost") entry.lost = true;
          else if (state === "open" && entry.lost) { entry.lost = false; schedule(entry); }
        },
      }) ?? null;
    },
  };
};

interface WorkReader extends Omit<Parameters<typeof followPersonalWork>[1], "ended"> {
  api: Api;
  adoptView(workId: string, view: View): boolean;
  get(): AssistantWork | null;
  live(state: string): boolean;
  failed(error: unknown): void;
}

/** A plugin executor owns its session. Only those works (or work with no session
 * yet) need the shell's change notification and a one-off read. */
export function followWork(reader: WorkReader) {
  const { session } = reader;
  let personal: ReturnType<typeof followPersonalWork> | undefined, read: AbortController | undefined, disposed = false;
  // A plugin's runtime can finish learning after its last answer. Reuse the page's event stream for that later change.
  const needsShell = (view: View) => (view.work.executor.kind === "plugin" && !!view.work.executor.runtime_session_id)
    || reader.live(view.work.state)
    || ["starting", "running", "compacting"].includes(view.rounds.at(-1)?.phase ?? "")
    || view.delegated?.some(child => !child.taken_back && reader.live(child.state))
    || view.sdk_subtasks?.children?.some(child => child.state === "running") || false;
  const readView = (id: string, signal: AbortSignal) => {
    const path = workApiPath(id);
    // Before the list resolves, Home can resolve a person's own work by id.
    return reader.api<View>(path, "GET", undefined, reader.get() ? undefined : "/api/assistant" + path, signal);
  };
  const shell = createFollower({ read: readView, current: () => session.curId, followed: needsShell, onMissing: id => reader.removed(id),
    show: view => reader.adoptView(view.work.work_id, view) });
  const stop = () => {
    read?.abort(); read = undefined;
    personal?.stop(); personal = undefined;
    shell.stop();
  };
  const stream = (work: AssistantWork) => {
    if (personal?.id !== work.work_id) {
      stop();
      personal = followPersonalWork(work, { ...reader, ended: () => { void readOnce(work.work_id); } });
    }
    return personal.first;
  };
  function sync() {
    const work = reader.get();
    if (!work || disposed) { stop(); return; }
    if (work.executor.kind === "assistant" && work.session_id) { void stream(work); return; }
    if (personal) stop();
    if (session.view?.work.work_id === work.work_id && needsShell(session.view)) shell.follow(work.work_id);
    else shell.stop();
  }
  const reload = async () => {
    if (disposed) return;
    const id = session.curId, work = reader.get();
    if (!id) { stop(); return; }
    if (work?.executor.kind === "assistant" && work.session_id) return stream(work);
    return readOnce(id);
  };
  const readOnce = async (id: string) => {
    if (disposed || session.curId !== id) return;
    stop();
    const { signal } = read = new AbortController();
    try {
      const next = await readView(id, signal);
      if (!signal.aborted && id === session.curId) reader.adoptView(id, next);
    } catch (error) {
      if (signal.aborted || id !== session.curId) return;
      if ((error as Problem).code === "assistant.not_found" || [401, 403, 404].includes((error as Problem).status ?? 0)) reader.removed(id);
      else reader.failed(error);
    }
  };
  // An external edit, a failed side read or a memory decision isn't a new
  // run event. Reopen the same managed subscription for its authorised snapshot.
  const refresh = () => personal && personal.id === session.curId ? personal.readAgain() : reload();
  return { sync, reload, stop, refresh, streaming: () => !!personal && personal.id === session.curId,
    dispose() { disposed = true; stop(); } };
}
