import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";

type Status = "open" | "lost" | "gone";
type Reader = { frame(frame: ShellEventFrame): void; visible?(): boolean; status?(status: Status): void };
interface Stream { catchUp(reader: Reader): void; readers: Set<Reader>; rendered: Set<Reader>; start(): void; stop(): void; reconnect(): void }
declare global { interface Window { molisShellStreams?: Map<string, Stream> } }

/** Also embedded in the pre-bundle attention reader. Keep dependencies explicit. */
export function subscribeShellEvents(reader: Reader, fromRenderedPage = false) {
  const path = "/api/events";
  const session = document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content.split(".")[2];
  const streams = window.molisShellStreams ??= new Map();
  // Cursor and Web Lock names are enumerable at this origin. Keep the session’s channel name out of both.
  const key = JSON.stringify(["molis-work-events", session?.slice(0, 32), path]);
  let bus = streams.get(key);
  if (!bus) {
    const readers = new Set<Reader>();
    const rendered = new Set<Reader>();
    const cursorMeta = document.querySelector<HTMLMetaElement>('meta[name="molis-work-event-cursor"]')?.content;
    const atRender = cursorMeta && /^[a-f0-9-]{36}:\d+$/.test(cursorMeta) ? cursorMeta : undefined;
    // Keep only routing hints for owners which mount after the transport. Object IDs never enter this local replay.
    const history: ShellEventFrame[] = [];
    let last: string | undefined;
    let gap = false;
    let leading = false;
    let followerGap = false;
    let followerSaved: string | undefined;
    let resumed = false;
    const channel = session && typeof BroadcastChannel === "function" && navigator.locks ? new BroadcastChannel("molis-work-events:" + session.slice(32)) : undefined;
    const parseCursor = (value: string | null | undefined): [string, number] | null => {
      if (typeof value !== "string") return null;
      const sep = value.indexOf(":");
      if (sep <= 0) return null;
      const seq = Number(value.slice(sep + 1));
      if (!Number.isSafeInteger(seq) || seq < 0 || value !== value.slice(0, sep) + ":" + seq) return null;
      return [value.slice(0, sep), seq];
    };
    const checkFollowerGap = () => {
      const cursor = parseCursor(last ?? atRender);
      if (!channel || !cursor) return;
      try {
        const saved = localStorage.getItem(key);
        const parsed = parseCursor(saved);
        if (parsed && (parsed[0] !== cursor[0] || parsed[1] > cursor[1])) {
          followerGap = true;
          followerSaved = saved!;
        }
      } catch { /* The stream can still resume from the document cursor. */ }
    };
    checkFollowerGap();
    let lease: AbortController | undefined, connection: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined, delay = 1000, lost = false;
    const project = () => document.querySelector<HTMLElement>(".chooser")?.dataset.selected || document.body.dataset.projectId || null;
    let goneProject: string | null | undefined, suspended = false;
    const status = (value: Status) => { for (const item of readers) item.status?.(value); };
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
        else if (fromChannel) {
          if (typeof prev === "string") {
            if (prev !== previousCursor) missed = true;
          } else if (frame.seq > Number(seq) + 1) {
            missed = true;
          }
        }
      }
      if (fromChannel && !leading && followerGap) { missed = true; followerGap = false; followerSaved = undefined; }
      if (missed) {
        history.length = 0;
        gap = true;
        resumed = false;
        for (const item of readers) item.frame({ kind: "reset", seq: frame.seq });
      } else if (frame.kind === "reset") {
        history.length = 0;
        gap = true;
        resumed = false;
      }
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
    const release = () => { clearTimeout(retry); connection?.abort(); connection = undefined; lease?.abort(); lease = undefined; };
    const gone = (id: string | null) => {
      if (id !== project()) return;
      goneProject = id;
      release();
      status("gone");
    };
    const connect = async (holding: AbortSignal) => {
      if (holding.aborted) return;
      const controller = new AbortController();
      connection = controller;
      const openingProject = project();
      const signal = AbortSignal.any([holding, controller.signal]);
      let heard = false;
      let opened = false;
      let cursor: string | undefined;
      try {
        // A new leader which joined after the last frame can recover its predecessor's cursor too.
        cursor = last ?? atRender;
        if (cursor === undefined && channel) try {
          const saved = localStorage.getItem(key);
          if (saved !== null) cursor = saved;
        } catch { /* in-memory cursor still works */ }
        const response = await molisWorkRequest<Response>(path, { as: "response", control: true, signal, headers: {
          accept: "text/event-stream", ...(cursor === undefined ? {} : { "last-event-id": String(cursor) }),
        } });
        if (signal.aborted) return;
        if (response.status === 404 && (await response.json().catch(() => null))?.code === "catalog.project_not_found") {
          if (!signal.aborted) {
            channel?.postMessage({ status: "gone", project: openingProject });
            gone(openingProject);
          }
          return;
        }
        if (!response.ok || !response.body) throw new Error("Stream unavailable");
        opened = true;
        channel?.postMessage("open"); status("open");
        const stream = response.body.getReader(), decoder = new TextDecoder();
        let buffer = "";
        while (!signal.aborted) {
          const part = await stream.read(); if (part.done || signal.aborted) break;
          buffer += decoder.decode(part.value, { stream: true });
          let end: number;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            const line = block.split("\n").find(value => value.startsWith("data: "));
            const id = block.split("\n").find(value => value.startsWith("id: "))?.slice(4);
            if (!line || !id) continue;
            const frame: ShellEventFrame = JSON.parse(line.slice(6));
            if (!Number.isSafeInteger(frame.seq)) continue;
            heard = true; lost = false; delay = 1000;
            const prev = last ?? atRender;
            if (channel && frame.kind !== "transfer_hint") try { localStorage.setItem(key, id); } catch { /* volatile transport */ }
            channel?.postMessage({ id, frame, ...(prev ? { prev } : {}) }); receive(id, frame, false);
          }
        }
      } catch { /* The next leader or connection resumes from the last complete frame. */ }
      finally {
        if (!signal.aborted) {
          if (!lost) { lost = true; status("lost"); channel?.postMessage("lost"); }
          if (!heard && !(opened && cursor !== undefined)) delay = Math.max(delay, 30_000);
          retry = setTimeout(() => void connect(holding), delay);
          delay = Math.min(delay * 2, 120_000);
        }
      }
    };
    const start = () => {
      if (suspended || document.hidden || goneProject === project()) {
        if (document.hidden && lease) resumed = true;
        release();
        return;
      }
      if (lease) return;
      checkFollowerGap();
      const held = new AbortController(); lease = held;
      const lead = async () => {
        if (held.signal.aborted) return;
        leading = true;
        followerGap = false;
        followerSaved = undefined;
        resumed = false;
        void connect(held.signal);
        await new Promise<void>(resolve => held.signal.addEventListener("abort", () => resolve(), { once: true }));
        leading = false;
      };
      if (channel) {
        const acquire = () => navigator.locks.request(key, { signal: held.signal }, lead).catch(() => {});
        if (followerGap) {
          void navigator.locks.request(key, { ifAvailable: true }, async lock => {
            if (held.signal.aborted) return;
            if (lock) { await lead(); return; }
            if (followerGap) {
              const savedCursor = followerSaved;
              gap = true;
              followerGap = false;
              followerSaved = undefined;
              history.length = 0;
              if (savedCursor) last = savedCursor;
              const resetSeq = Number(last?.split(":")[1]) || 0;
              const targets = resumed ? readers : rendered;
              resumed = false;
              for (const item of targets) if (item.visible?.() !== false) item.frame({ kind: "reset", seq: resetSeq });
            }
            await acquire();
          }).catch(() => {});
        } else {
          void acquire();
        }
      } else {
        void lead();
      }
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
    bus = { readers, rendered, start, catchUp(item: Reader) {
      if (!atRender) return;
      // A hidden view ignores resets, but it still needs matching changes observed since the gap.
      // A leader resumes the server stream from atRender and receives exact replay or a server reset;
      // only a confirmed follower (ifAvailable lock probe returned null while behind localStorage) sets gap.
      if (gap && item.visible?.() !== false) item.frame({ kind: "reset", seq: Number(last?.split(":")[1]) || 0 });
      else for (const hint of history) item.frame(hint);
    }, reconnect() { release(); delay = 1000; lost = false; start(); }, stop() {
      release(); channel?.close(); document.removeEventListener("visibilitychange", start);
      window.removeEventListener("pagehide", hide); window.removeEventListener("pageshow", show); streams.delete(key);
    } };
    streams.set(key, bus);
  }
  bus.readers.add(reader); if (fromRenderedPage) { bus.rendered.add(reader); bus.catchUp(reader); } bus.start();
  return { reconnect: bus.reconnect, close() { if (!bus.readers.delete(reader)) return; bus.rendered.delete(reader); if (!bus.readers.size) bus.stop(); } };
}
