import { open } from "node:fs/promises";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";

/** `response` is the raw reply as the Provider sent it (status and full streamed text), read from a clone after dispatch: diagnosis only, never billing. */
export interface EvaluationAttempt { bytes: number; body: unknown; startedAt: string; intentIndex: number; checkpointDurationMs?: number;
  response?: { status: number; text: string } | { error: string } }
export interface DispatchObservation {
  /** `signal` is this attempt's own: it fires when the Runtime withdraws the request or the evaluation stops. */
  beforeDispatch?(attempt: EvaluationAttempt, signal: AbortSignal): Promise<void>;
  signal?: AbortSignal;
}

/** The append-only journal owns dispatch intents, not outcomes or billing claims.
 * Progress snapshots own event results; they never reconstruct or overwrite these intents.
 * An intent may survive a crash before forwarding; its dispatch state then remains unknown.
 * file.sync plus the SIGKILL test cover process interruption, not power-loss durability of directory entries.
 */
export async function createEvaluationAttemptJournal(path: string) {
  const file = await open(path, "wx", 0o600);
  let closed = false, failure: unknown;
  try { await file.sync(); } catch (error) { await file.close(); throw error; }
  return {
    async beforeDispatch(attempt: EvaluationAttempt) {
      if (closed || failure) throw new Error("attempt 落盘已停止/closed；不得继续派出");
      try {
        await file.writeFile(`${JSON.stringify({ state: "dispatch-intent", attempt })}\n`);
        await file.sync();
      } catch (error) { failure = error; throw error; }
    },
    async close() { if (!closed) { closed = true; await file.close(); } },
  };
}

/**
 * The evaluation's only way out to the Provider: a loopback gate the Runtime is pointed at instead of the Provider.
 *
 * The SDK sends model requests over its own transport, not `globalThis.fetch`, so the declared target, the byte and output
 * limits, the attempt budget and the durable intent are checked here, on the request the Runtime actually sent, before it is
 * forwarded. A refused request is answered 400 and never reaches the Provider. Counts every request (including SDK retries);
 * observes without rebuilding the prompt.
 */
export async function openEvaluationGate(target: string, maxAttempts: number = 8,
  limits: () => { maxOutputTokens: number; maxRequestBytes: number } = () => ({ maxOutputTokens: 1024, maxRequestBytes: 12000 }),
  observation: DispatchObservation = {}) {
  const path = new URL(target).pathname;
  const fixtureRequests: Array<{ endpoint: string; bytes: number }> = [];
  const requests: EvaluationAttempt[] = [];
  const cancelled = new AbortController();
  let failure: unknown, intentIndex = 0, queue: Promise<void> = Promise.resolve();
  const stop = (reason: unknown = "评测已停止") => { failure ??= reason; cancelled.abort(reason); };
  const assertActive = () => {
    if (failure) throw new Error(`评测派出已停止：${String(failure)}`);
    observation.signal?.throwIfAborted();
  };
  const forward = async (raw: string, headers: Headers, caller: AbortSignal) => {
    assertActive();
    if (raw === "") throw new Error("评测无法核对请求大小；未发出");
    const bytes = Buffer.byteLength(raw);
    if (bytes > limits().maxRequestBytes) throw new Error("评测请求超过已批准字节上限；未发出");
    const body: { max_tokens?: unknown; model?: unknown } = JSON.parse(raw);
    if (typeof body.max_tokens !== "number" || body.max_tokens > limits().maxOutputTokens) throw new Error("模型请求未遵守已批准输出上限；未发出");
    // Only the bounded reservation/checkpoint is serialized. Never wait for a response in this queue.
    let send!: Promise<Response>;
    const reserved = queue.then(async () => {
      assertActive();
      if (requests.length >= maxAttempts) throw new Error("评测网络 attempt 预算已用尽；不再发出请求");
      const signal = AbortSignal.any([cancelled.signal, caller, ...(observation.signal ? [observation.signal] : [])]);
      signal.throwIfAborted();
      const attempt: EvaluationAttempt = { bytes, body, startedAt: new Date().toISOString(), intentIndex: intentIndex++ };
      const checkpointStarted = performance.now();
      try { await observation.beforeDispatch?.(attempt, signal); }
      catch (error) { stop(error); throw error; }
      attempt.checkpointDurationMs = performance.now() - checkpointStarted;
      assertActive(); signal.throwIfAborted();
      requests.push(attempt);
      send = fetch(target, { method: "POST", headers, body: raw, signal });
      // Attach immediately: a fast transport failure must not become an unhandled rejection while reservation settles.
      // The reply is read from a clone, so the Runtime's own stream is untouched and nothing here waits for it.
      void send.then(response => response.clone().text().then(text => { attempt.response = { status: response.status, text }; }),
        (error: unknown) => { attempt.response = { error: error instanceof Error ? error.message : String(error) }; }).catch(() => {});
    });
    queue = reserved.catch(() => {});
    await reserved;
    return send;
  };
  const server = createServer(async (request, reply) => {
    // The Runtime giving up on this request (cancel, timeout) withdraws it here too, before or after it was forwarded.
    const caller = new AbortController();
    reply.once("close", () => { if (!reply.writableFinished) caller.abort(new Error("评测请求已被调用方撤回")); });
    try {
      if (request.method !== "POST" || request.url !== path) throw new Error("评测拒绝未声明的网络目标");
      let raw = "";
      for await (const chunk of request.setEncoding("utf8")) raw += chunk;
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === "string" && !HOP_BY_HOP.has(name)) headers.set(name, value);
      }
      const response = await forward(raw, headers, caller.signal);
      reply.writeHead(response.status, Object.fromEntries([...response.headers].filter(([name]) => !HOP_BY_HOP.has(name) && name !== "content-encoding")));
      const body = response.body?.getReader();
      for (let read = await body?.read(); read && !read.done; read = await body!.read()) reply.write(read.value);
      reply.end();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!reply.headersSent) reply.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }));
      else reply.destroy();
    }
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("评测网关没有打开本机端口");
  return { endpoint: `http://127.0.0.1:${address.port}${path}`, requests, fixtureRequests,
    /** Source setup's scripted loopback model reports each of its calls here: setup cost, never an evaluated attempt. */
    recordFixture(request: { endpoint: string; bytes: number }) { fixtureRequests.push(request); },
    stop,
    async close() {
      stop("observer restored");
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    } };
}

const HOP_BY_HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "accept-encoding", "upgrade"]);
