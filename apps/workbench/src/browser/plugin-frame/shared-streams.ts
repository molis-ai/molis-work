import { readEventStream } from "../browser-utils.js";
import { shellTopWindow } from "./port-rpc.js";

/**
 * What the pages of this window follow (their rounds, their boards) comes over one connection: a browser opens six to one address, and two
 * conversations side by side would hold most of them, leaving none for a request. A page asks and reads as it always did; only here its stream is
 * taken from the shared one. The server admits each by the page's own grant (`plugin-shared-streams.ts`).
 */
const PATHS = ["/api/host/plugin-run-stream", "/api/host/plugin-board-stream"], LINE = "/api/host/plugin-streams", HEADER = "x-molis-plugin-stream";
/** Frames a page may be behind. One further back loses its stream and starts again from the whole, so nothing piles up for a page that is stuck. */
const BEHIND = 256;
/** How long the connection waits for another stream once it carries none. */
const IDLE_MS = 10_000;

interface Sink { take(text: string): void; end(lost: boolean): void }
interface Attached { readonly response?: Response; readonly drop: () => void }
interface SharedStreams { attach(url: string, headers: Record<string, string>, signal: AbortSignal, sink: Sink): Promise<Attached> }
type Shell = Window & { molisPluginStreams?: SharedStreams };

export function createSharedStreams(): SharedStreams {
  const sinks = new Map<number, Sink>();
  let last = 0, line: { readonly name: Promise<string>; readonly over: AbortController } | null = null, idle: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    const over = new AbortController();
    let resolve!: (name: string) => void, reject!: (error: unknown) => void;
    const mine = { name: new Promise<string>((done, fail) => { resolve = done; reject = fail; }), over };
    mine.name.catch(() => { /* Whoever asked for it is told. */ });
    void (async () => {
      try {
        const response = await molisWorkRequest<Response>(LINE, { as: "response", control: true, signal: over.signal, headers: { accept: "text/event-stream" } });
        if (!response.ok || !response.body) throw new Error("Stream unavailable");
        await readEventStream(response.body, { message(data) {
          const frame = JSON.parse(data) as { id?: string; n?: number; text?: string; end?: true };
          if (frame.id) { resolve(frame.id); return; }
          const sink = sinks.get(frame.n!);
          if (frame.end) { sinks.delete(frame.n!); sink?.end(false); settle(); } else sink?.take(frame.text!);
        } });
        throw new Error("Stream closed");
      } catch (error) { reject(error); }
      if (line !== mine) return;
      line = null;
      const left = [...sinks.values()]; sinks.clear();
      for (const sink of left) sink.end(true);
    })();
    return mine;
  };
  const settle = () => {
    clearTimeout(idle);
    if (!sinks.size && line) idle = setTimeout(() => { if (!sinks.size && line) { const { over } = line; line = null; over.abort(); } }, IDLE_MS);
  };
  return {
    async attach(url, headers, signal, sink) {
      const n = ++last;
      // Heard from before its request is answered: the connection does not wait for that.
      sinks.set(n, sink);
      clearTimeout(idle);
      let name: string | undefined;
      const drop = () => {
        const held = sinks.delete(n);
        settle();
        if (held && name) void molisWorkRequest(LINE, { method: "POST", control: true, waitOnQuit: false, body: { id: name, drop: n } }).catch(() => { /* It ends with the connection. */ });
      };
      try {
        name = await (line ??= open()).name;
        signal.throwIfAborted();
        const response = await molisWorkRequest<Response>(url, { as: "response", signal, headers: { ...headers, [HEADER]: `${name}:${n}` } });
        if (response.status === 204) return { drop };
        sinks.delete(n);
        settle();
        return { response, drop: () => { /* Refused: there is nothing to give up. */ } };
      } catch (error) { drop(); throw error; }
    },
  };
}

const shared = () => { const shell = (shellTopWindow() ?? window) as Shell; return shell.molisPluginStreams ??= createSharedStreams(); };

/** Whether a page's request is one of these streams. */
export const followsShared = (method: string, url: URL): boolean => method === "GET" && PATHS.some(path => url.pathname.endsWith(path));

/** The answer a page would have had from a connection of its own. */
export async function sharedStream(url: string, headers: Record<string, string>, signal: AbortSignal, streams = shared()): Promise<Response> {
  const encoder = new TextEncoder();
  let out!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>, over = false, drop = () => { /* Not attached yet. */ };
  const finish = (how: () => void) => { if (over) return; over = true; how(); };
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(controller) { out = controller; }, cancel() { finish(() => drop()); } }, { highWaterMark: BEHIND });
  const sink: Sink = {
    take(text) { if (over) return; if ((out.desiredSize ?? 0) <= 0) finish(() => { drop(); out.error(new Error("The page fell behind")); }); else out.enqueue(encoder.encode(text)); },
    end(lost) { finish(() => { if (lost) out.error(new Error("Stream lost")); else out.close(); }); },
  };
  const attached = await streams.attach(url, headers, signal, sink);
  if (attached.response) return attached.response;
  drop = attached.drop;
  if (over) drop();
  signal.addEventListener("abort", () => finish(() => { drop(); out.error(signal.reason); }), { once: true });
  if (signal.aborted) finish(() => { drop(); out.error(signal.reason); });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
