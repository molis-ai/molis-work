import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

/**
 * A browser opens six connections to one address and no more. What the pages of a window follow (their rounds, their boards) therefore shares
 * one: the window opens it, and each stream a page asks for is written into it under a number of the window's own. Who may follow what is not
 * decided here: a page's request is held to its grant as before and its stream to the same check before every frame; this only carries them.
 */
export const SHARED_STREAM_HEADER = "x-molis-plugin-stream";
/** What a stream is written to: the page's own response, or its place on the window's connection. */
export interface StreamOut extends EventEmitter {
  readonly destroyed: boolean;
  writeHead(status: number, headers: Record<string, string>): unknown;
  flushHeaders(): void;
  write(text: string): boolean;
  end(): unknown;
}

class SharedOut extends EventEmitter implements StreamOut {
  destroyed = false;
  constructor(private readonly send: (frame: { text: string } | { end: true }) => boolean, private readonly leave: () => void) { super(); }
  /** The stream was admitted: its first frame may follow. */
  writeHead(): this { this.emit("admitted"); return this; }
  flushHeaders(): void { /* The connection's own are long sent. */ }
  write(text: string): boolean { return this.destroyed || this.send({ text }); }
  end(): this { if (!this.destroyed) { this.send({ end: true }); this.close(); } return this; }
  close(): void { if (this.destroyed) return; this.destroyed = true; this.leave(); this.emit("close"); }
}

export class SharedPageStreams {
  readonly #lines = new Map<string, { readonly response: ServerResponse; readonly outs: Map<number, SharedOut> }>();

  /** The window's connection: it says its name first, which only that window is told. */
  open(response: ServerResponse): void {
    const id = randomUUID(), outs = new Map<number, SharedOut>();
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.flushHeaders();
    this.#lines.set(id, { response, outs });
    response.on("drain", () => { for (const out of [...outs.values()]) out.emit("drain"); });
    response.once("close", () => { this.#lines.delete(id); for (const out of [...outs.values()]) out.close(); });
    response.write(`data: ${JSON.stringify({ id })}\n\n`);
  }

  /** A place on it for one stream, named `<connection>:<number>`. */
  attach(name: unknown): SharedOut {
    const [, id = "", number = ""] = /^([0-9a-f-]{36}):([1-9][0-9]{0,14})$/u.exec(String(name)) ?? [], line = this.#lines.get(id), n = Number(number);
    if (!line || line.outs.has(n)) throw new ActionError("actions.unavailable", "The window's stream connection is gone", { text_key: "common.error.unavailable" });
    const out = new SharedOut(frame => line.response.write(`data: ${JSON.stringify({ n, ...frame })}\n\n`), () => line.outs.delete(n));
    line.outs.set(n, out);
    return out;
  }

  /** The page follows it no more. One already over is no mistake. */
  drop(id: unknown, n: unknown): void { this.#lines.get(String(id))?.outs.get(Number(n))?.close(); }
}
