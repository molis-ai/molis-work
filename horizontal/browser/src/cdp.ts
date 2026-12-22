import type { Readable, Writable } from "node:stream";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostLog } from "@molis-ai/molis-work-host-base";

/**
 * One DevTools connection to the browser, with page sessions multiplexed over it (`Target.attachToTarget` with
 * `flatten`). Only CDP, no automation library: the same stance as Prologue's reference driver, and the protocol the
 * side panel's screencast, input and the assistant's driver all share. It runs over two pipes only the Host and its browser hold: a DevTools
 * port asks for no password, so any program on this computer, a sandboxed command included, could drive the browser through one (115-2).
 */
export type CdpParams = Record<string, unknown>;
type CdpResult = Record<string, unknown>;
type CdpEventHandler = (params: CdpParams, sessionId: string | undefined) => void;

export class CdpError extends Error {
  constructor(readonly method: string, message: string, readonly kind: "timeout" | "closed" | "transport" | "protocol" = "protocol") {
    super(message);
    this.name = "CdpError";
  }
}

/** The longest message taken from the browser. A page decides how much it logs, and one text can hold no more than about twice this. */
export const LONGEST_MESSAGE = 256 * 1024 * 1024;

export class CdpConnection {
  private nextId = 0;
  private readonly waiting = new Map<number, { resolve(value: CdpResult): void; reject(error: Error): void; method: string }>();
  private readonly handlers = new Map<string, Set<CdpEventHandler>>();
  private closedReason: string | null = null;
  private readonly closeHandlers = new Set<(reason: string) => void>();

  /** `input` is what the browser reads commands from, `output` what it writes answers and events to. Each message ends with a zero byte. */
  constructor(private readonly input: Writable, private readonly output: Readable) {
    let partial: Buffer[] = [], held = 0;
    /** Adds to the message being read; too long a one ends the connection, and with it the browser. */
    const take = (part: Buffer): boolean => {
      held += part.length;
      if (held <= LONGEST_MESSAGE) { partial.push(part); return true; }
      partial = [];
      output.destroy();
      this.fail("Browser message too long");
      return false;
    };
    output.on("data", (chunk: Buffer) => {
      let from = 0;
      for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, from)) {
        if (!take(chunk.subarray(from, end))) return;
        const text = Buffer.concat(partial).toString("utf8");
        partial = []; held = 0; from = end + 1;
        this.receive(text);
      }
      if (from < chunk.length) take(chunk.subarray(from));
    });
    output.on("close", () => this.fail("Browser connection lost"));
    for (const pipe of [input, output]) pipe.on("error", () => this.fail("Browser connection failed"));
  }

  get closed(): boolean { return this.closedReason !== null; }

  send(method: string, params: CdpParams = {}, sessionId?: string, timeoutMs = 30_000, beforeSend?: () => void): Promise<CdpResult> {
    if (this.closedReason !== null) return Promise.reject(new CdpError(method, this.closedReason, "closed"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.waiting.delete(id)) return;
        reject(new CdpError(method, `Browser command timed out after ${timeoutMs} ms`, "timeout"));
      }, timeoutMs);
      this.waiting.set(id, {
        method,
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      try {
        const frame = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
        requireSynchronous(beforeSend?.());
        this.input.write(frame + "\0", error => {
          if (!error) return;
          const held = this.waiting.get(id);
          this.waiting.delete(id);
          held?.reject(new CdpError(method, "Failed to send browser command", "transport"));
        });
      } catch (error) { this.waiting.delete(id); clearTimeout(timer); reject(error); }
    });
  }

  on(method: string, handler: CdpEventHandler): () => void {
    let set = this.handlers.get(method);
    if (!set) this.handlers.set(method, set = new Set());
    set.add(handler);
    return () => { set!.delete(handler); };
  }

  onClose(handler: (reason: string) => void): () => void {
    if (this.closedReason !== null) { handler(this.closedReason); return () => undefined; }
    this.closeHandlers.add(handler);
    return () => { this.closeHandlers.delete(handler); };
  }

  close(): void {
    this.input.end();
    this.output.destroy();
    this.fail("Browser connection closed");
  }

  private receive(text: string): void {
    let frame: { id?: number; method?: string; params?: CdpParams; result?: CdpResult; error?: { message?: string }; sessionId?: string };
    try { frame = JSON.parse(text); } catch { return; }
    if (typeof frame.id === "number") {
      const held = this.waiting.get(frame.id);
      if (!held) return;
      this.waiting.delete(frame.id);
      if (frame.error) held.reject(new CdpError(held.method, frame.error.message ?? "Browser rejected the command"));
      else held.resolve(frame.result ?? {});
      return;
    }
    if (typeof frame.method !== "string") return;
    for (const handler of this.handlers.get(frame.method) ?? []) {
      try { handler(frame.params ?? {}, frame.sessionId); } catch (error) { hostLog.warn("browser", "cdp_handler_failed", error, { method: frame.method }); }
    }
  }

  private fail(reason: string): void {
    if (this.closedReason !== null) return;
    this.closedReason = reason;
    for (const held of this.waiting.values()) held.reject(new CdpError(held.method, reason, "closed"));
    this.waiting.clear();
    for (const handler of this.closeHandlers) handler(reason);
    this.closeHandlers.clear();
  }
}
