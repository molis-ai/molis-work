import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { createFollower } from "./follow.js";
import { followPersonalWork, workRoute } from "./work-stream.js";
import type { Problem, View } from "./types.js";

interface WorkReader extends Omit<Parameters<typeof followPersonalWork>[1], "handedOver"> {
  get(): AssistantWork | null;
  live(state: string): boolean;
  failed(error: unknown): void;
}

/** A plugin executor owns its session. Only those works (or work with no session
 * yet) need the shell's change notification and a one-off read. */
export function followWork(reader: WorkReader) {
  const { session, route } = reader;
  let personal: ReturnType<typeof followPersonalWork> | undefined, read: AbortController | undefined, disposed = false;
  const ongoing = (view: View) => reader.live(view.work.state)
    || ["starting", "running", "compacting"].includes(view.rounds.at(-1)?.phase ?? "")
    || view.delegated?.some(child => !child.taken_back && reader.live(child.state))
    || view.sdk_subtasks?.children?.some(child => child.state === "running") || false;
  const address = (path: string) => {
    const work = reader.get();
    // Before the list resolves, Home can resolve a person's own work by id.
    return work ? workRoute(work.scope.project_id, session, route, path) : path;
  };
  const shell = createFollower({ route: address, current: () => session.curId, followed: ongoing, onMissing: id => reader.removed(id),
    show: view => { session.view = view; reader.snapshot(); sync(); } });
  const stop = () => {
    read?.abort(); read = undefined;
    personal?.stop(); personal = undefined;
    shell.stop();
  };
  const stream = (work: AssistantWork) => {
    if (personal?.id !== work.work_id) {
      stop();
      personal = followPersonalWork(work, { ...reader, handedOver: () => { void readOnce(work.work_id); } });
    }
    return personal.first;
  };
  function sync() {
    const work = reader.get();
    if (!work || disposed) { stop(); return; }
    if (work.executor.kind === "assistant" && work.session_id) { void stream(work); return; }
    if (personal) stop();
    if (session.view?.work.work_id === work.work_id && ongoing(session.view)) shell.follow(work.work_id);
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
      const next = await molisWorkRequest<View>(address("/api/assistant/works/" + encodeURIComponent(id)), { signal });
      if (signal.aborted || id !== session.curId) return;
      session.view = next;
      reader.snapshot();
      sync();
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
