import type { PlatformShellTopic, ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { readEventStream } from "./browser-utils.js";

type Status = "open" | "lost" | "gone";
type Reader = { frame(frame: ShellEventFrame): void; status?(status: Status): void };
interface Stream { catchUp(reader: Reader): void; readers: Set<Reader>; rendered: Set<Reader>; start(): void; stop(): void; reconnect(): void }
declare global { interface Window { molisShellStreams?: Map<string, Stream> } }

/** One reader per subscription. The first open has no missed events to read back. `project`: another project's change of the topic is left alone. */
export function platformChangeReader(topic: PlatformShellTopic, refresh: () => void, also?: (frame: ShellEventFrame) => boolean, project?: string): Reader {
  let lost = false;
  return {
    frame(frame) { if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === topic && (project === undefined || frame.partition_id === null || frame.partition_id === project)) || also?.(frame)) refresh(); },
    status(state) {
      if (state === "lost") lost = true;
      else if (state === "open" && lost) { lost = false; refresh(); }
    },
  };
}

/**
 * Which other project this word is a change of, for the page of `own` that shows theirs too: one by its id, `null` for any (the stream lost track, or
 * who says it names none: the Assistant's store holds the work of every project), nothing where it is no change of theirs.
 */
export function changedElsewhere(frame: ShellEventFrame, own: string): string | null | undefined {
  if (frame.kind === "reset") return null;
  if (frame.kind === "attention") return frame.partition_id === own ? undefined : frame.partition_id;
  // A late answer is for the project that asked, and no change of its own.
  const told = frame.kind === "directory" || frame.kind === "invalidate" && frame.topics.includes("mainline") && frame.reader_partition_id === undefined;
  return told && frame.partition_id !== null && frame.partition_id !== own ? frame.partition_id : undefined;
}

function parseShellCursor(value: string | null | undefined): [string, number] | null {
  if (typeof value !== "string") return null;
  const sep = value.indexOf(":");
  if (sep <= 0) return null;
  const seq = Number(value.slice(sep + 1));
  if (!Number.isSafeInteger(seq) || seq < 0 || value !== value.slice(0, sep) + ":" + seq) return null;
  return [value.slice(0, sep), seq];
}

function currentShellProject(): string | null {
  return document.querySelector<HTMLElement>(".chooser")?.dataset.selected || document.body.dataset.projectId || null;
}

function savedFollowerGap(channel: BroadcastChannel | undefined, key: string, current: string | undefined): string | undefined {
  const cursor = parseShellCursor(current);
  if (!channel || !cursor) return undefined;
  try {
    const saved = localStorage.getItem(key);
    const parsed = parseShellCursor(saved);
    if (parsed && (parsed[0] !== cursor[0] || parsed[1] > cursor[1])) return saved!;
  } catch { /* The stream can still resume from the document cursor. */ }
  return undefined;
}

async function openShellConnection(
  path: string, key: string, cursor: string | undefined, channel: BroadcastChannel | undefined,
  openingProject: string | null, signal: AbortSignal,
  onGone: (project: string | null) => void, onOpen: () => void, onFrame: (id: string, frame: ShellEventFrame) => void,
): Promise<boolean> {
  let heard = false, opened = false;
  try {
    // A new leader which joined after the last frame can recover its predecessor's cursor too.
    if (cursor === undefined && channel) try {
      const saved = localStorage.getItem(key);
      if (saved !== null) cursor = saved;
    } catch { /* in-memory cursor still works */ }
    const response = await molisWorkRequest<Response>(path, { as: "response", control: true, signal, headers: {
      accept: "text/event-stream", ...(cursor === undefined ? {} : { "last-event-id": String(cursor) }),
    } });
    if (signal.aborted) return false;
    if (response.status === 404 && (await response.json().catch(() => null))?.code === "catalog.project_not_found") {
      if (!signal.aborted) { channel?.postMessage({ status: "gone", project: openingProject }); onGone(openingProject); }
      return false;
    }
    if (!response.ok || !response.body) throw new Error("Stream unavailable");
    opened = true;
    onOpen();
    let id = "";
    await readEventStream(response.body, {
      id: value => { id = value; },
      message(data) {
        const at = id; id = "";
        if (signal.aborted || !at) return;
        const frame: ShellEventFrame = JSON.parse(data);
        if (Number.isSafeInteger(frame.seq)) { heard = true; onFrame(at, frame); }
      },
    });
  } catch { /* The next leader or connection resumes from the last complete frame. */ }
  return !heard && !(opened && cursor !== undefined);
}

function createShellEventBus(path: string, key: string, session: string | undefined, streams: Map<string, Stream>): Stream {
  const readers = new Set<Reader>(), rendered = new Set<Reader>();
  const cursorMeta = document.querySelector<HTMLMetaElement>('meta[name="molis-work-event-cursor"]')?.content;
  const atRender = cursorMeta && /^[a-f0-9-]{36}:\d+$/.test(cursorMeta) ? cursorMeta : undefined;
  // Keep only routing hints for owners which mount after the transport. Object IDs never enter this local replay.
  const history: ShellEventFrame[] = [];
  let last: string | undefined, gap = false, leading = false, followerGap = false, followerSaved: string | undefined, resumed = false;
  const channel = session && typeof BroadcastChannel === "function" && navigator.locks ? new BroadcastChannel("molis-work-events:" + session.slice(32)) : undefined;
  const checkFollowerGap = () => {
    const behind = savedFollowerGap(channel, key, last ?? atRender);
    if (behind) { followerGap = true; followerSaved = behind; }
  };
  checkFollowerGap();
  let lease: AbortController | undefined, connection: AbortController | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined, delay = 1000, lost = false;
  let goneProject: string | null | undefined, suspended = false;
  const status = (value: Status) => { for (const item of readers) item.status?.(value); };
  const release = () => { clearTimeout(retry); connection?.abort(); connection = undefined; lease?.abort(); lease = undefined; };
  const gone = (id: string | null) => {
    if (id !== currentShellProject()) return;
    goneProject = id; release(); status("gone");
  };
  const receive = (id: string, frame: ShellEventFrame, fromChannel = false, prev?: string) => {
    if (!frame || !Number.isSafeInteger(frame.seq) || typeof id !== "string") return;
    const epoch = id.split(":")[0];
    if (!epoch || id !== epoch + ":" + frame.seq) return;
    // A picture of something moving is no change to have missed: it moves no cursor, so nobody reads again for want of it.
    if (frame.kind === "transfer_hint") { for (const item of readers) item.frame(frame); return; }
    const previousCursor = last ?? atRender;
    let missed = false;
    if (previousCursor && frame.kind !== "reset") {
      const [previous, seq] = previousCursor.split(":");
      if (previous === epoch && frame.seq <= Number(seq)) return;
      if (previous !== epoch) missed = true;
      else if (fromChannel) missed = typeof prev === "string" ? prev !== previousCursor : frame.seq > Number(seq) + 1;
    }
    if (fromChannel && !leading && followerGap) { missed = true; followerGap = false; followerSaved = undefined; }
    if (missed) {
      history.length = 0; gap = true; resumed = false;
      for (const item of readers) item.frame({ kind: "reset", seq: frame.seq });
    } else if (frame.kind === "reset") { history.length = 0; gap = true; resumed = false; }
    if (atRender && (atRender.split(":")[0] !== epoch || frame.seq > Number(atRender.split(":")[1])) && (frame.kind === "invalidate" || frame.kind === "home_recent" || frame.kind === "directory" || (frame.kind === "platform" && frame.topic === "appearance"))) {
      if (frame.kind !== "invalidate") history.push(frame);
      else { const { subjects: _subjects, ...hint } = frame; history.push(hint); }
      if (history.length > 256) { history.shift(); gap = true; }
    }
    last = id;
    for (const item of readers) item.frame(frame);
  };
  if (channel) channel.onmessage = ({ data }) => {
    if (suspended || !readers.size) return;
    if (data === "lost") status("lost");
    else if (data === "open") status("open");
    else if (data?.status === "gone") gone(data.project);
    else receive(data?.id, data?.frame, true, data?.prev);
  };
  const connect = async (holding: AbortSignal) => {
    if (holding.aborted) return;
    const controller = new AbortController(); connection = controller;
    const signal = AbortSignal.any([holding, controller.signal]);
    const quiet = await openShellConnection(path, key, last ?? atRender, channel, currentShellProject(), signal, gone,
      () => { channel?.postMessage("open"); status("open"); },
      (id, frame) => {
        lost = false; delay = 1000;
        const prev = last ?? atRender;
        if (channel && frame.kind !== "transfer_hint") try { localStorage.setItem(key, id); } catch { /* volatile transport */ }
        channel?.postMessage({ id, frame, ...(prev ? { prev } : {}) }); receive(id, frame, false);
      });
    if (!signal.aborted) {
      if (!lost) { lost = true; status("lost"); channel?.postMessage("lost"); }
      if (quiet) delay = Math.max(delay, 30_000);
      retry = setTimeout(() => void connect(holding), delay);
      delay = Math.min(delay * 2, 120_000);
    }
  };
  const start = () => {
    if (suspended || document.hidden || goneProject === currentShellProject()) {
      if (document.hidden && lease) resumed = true;
      release(); return;
    }
    if (lease) return;
    checkFollowerGap();
    const held = new AbortController(); lease = held;
    const lead = async () => {
      if (held.signal.aborted) return;
      leading = true; followerGap = false; followerSaved = undefined; resumed = false;
      void connect(held.signal);
      await new Promise<void>(resolve => held.signal.addEventListener("abort", () => resolve(), { once: true }));
      leading = false;
    };
    if (!channel) { void lead(); return; }
    const acquire = () => navigator.locks.request(key, { signal: held.signal }, lead).catch(() => {});
    if (!followerGap) { void acquire(); return; }
    void navigator.locks.request(key, { ifAvailable: true }, async lock => {
      if (held.signal.aborted) return;
      if (lock) { await lead(); return; }
      if (followerGap) {
        const savedCursor = followerSaved;
        gap = true; followerGap = false; followerSaved = undefined; history.length = 0;
        if (savedCursor) last = savedCursor;
        const resetSeq = Number(last?.split(":")[1]) || 0;
        const targets = resumed ? readers : rendered;
        resumed = false;
        for (const item of targets) item.frame({ kind: "reset", seq: resetSeq });
      }
      await acquire();
    }).catch(() => {});
  };
  const hide = () => { suspended = true; resumed = true; release(); };
  const show = (event?: Event) => {
    const persisted = Boolean((event as PageTransitionEvent | undefined)?.persisted);
    if (suspended || persisted) resumed = true;
    suspended = false;
    if (persisted) release();
    start();
  };
  document.addEventListener("visibilitychange", start);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", show);
  return {
    readers, rendered, start,
    catchUp(item: Reader) {
      if (!atRender) return;
      // A leader resumes the server stream from atRender and receives exact replay or a server reset;
      // only a confirmed follower (ifAvailable lock probe returned null while behind localStorage) sets gap.
      if (gap) item.frame({ kind: "reset", seq: Number(last?.split(":")[1]) || 0 });
      else for (const hint of history) item.frame(hint);
    },
    reconnect() { release(); delay = 1000; lost = false; start(); },
    stop() {
      release(); channel?.close(); document.removeEventListener("visibilitychange", start);
      window.removeEventListener("pagehide", hide); window.removeEventListener("pageshow", show); streams.delete(key);
    },
  };
}

/** Also embedded in the pre-bundle attention reader. Keep dependencies explicit. */
export function subscribeShellEvents(reader: Reader, fromRenderedPage = false) {
  const path = "/api/events";
  const session = document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content.split(".")[2];
  const streams = window.molisShellStreams ??= new Map();
  // Cursor and Web Lock names are enumerable at this origin. Keep the session’s channel name out of both.
  const key = JSON.stringify(["molis-work-events", session?.slice(0, 32), path]);
  let bus = streams.get(key);
  if (!bus) {
    bus = createShellEventBus(path, key, session, streams);
    streams.set(key, bus);
  }
  bus.readers.add(reader);
  if (fromRenderedPage) { bus.rendered.add(reader); bus.catchUp(reader); }
  bus.start();
  return { reconnect: bus.reconnect, close() { if (!bus.readers.delete(reader)) return; bus.rendered.delete(reader); if (!bus.readers.size) bus.stop(); } };
}
