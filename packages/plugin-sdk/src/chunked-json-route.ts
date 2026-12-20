import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding, PluginRouteRequest, PluginRouteResponse } from "@molis-ai/molis-work-contracts/platform/plugin";

// L5-16: the Host holds and parses one complete UTF-8 JSON request per actor.
const BUFFER_BYTES = 32 * 1024 * 1024;
const BUFFER_IDLE_MS = 60_000;

interface Transfer {
  readonly id: string;
  readonly route: PluginRouteBinding;
  readonly project: string | undefined;
  readonly path: string;
  buffer: Buffer;
  bytes: number;
  offset: number;
  expires?: ReturnType<typeof setTimeout>;
  dispatching?: true;
}

const pending = new Map<string, Map<string, Transfer>>();

/** The Host reassembles large requests for this route before handing one complete request to the plugin. */
export function chunkedJsonRoute(route: PluginRouteBinding): PluginRouteBinding {
  return { ...route, chunked_json: true };
}

/** Run at the Host router so the actor's budget is shared across projects, routes, and plugin workers. */
export async function dispatchChunkedJsonRoute(route: PluginRouteBinding, request: PluginRouteRequest): Promise<PluginRouteResponse> {
  const body = request.body;
  if (request.method !== "POST" || !body || typeof body !== "object" || !("chunked_json" in body)) return route.handle(request);

  const invalid = () => new ActionError("actions.input_invalid", "Invalid chunked request", { text_key: "common.error.incomplete-request" });
  const chunk = body.chunked_json;
  if (!chunk || typeof chunk !== "object" || Array.isArray(chunk) || Object.keys(body).length !== 1) throw invalid();
  const { id, offset, text, final } = chunk as Record<string, unknown>;
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/u.test(id) || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0
    || typeof text !== "string" || !text.length || /[\uD800-\uDFFF]/u.test(text) || typeof final !== "boolean") throw invalid();

  await request.execution?.beforeEffect?.();
  request.execution?.assert_authority_current?.();
  request.execution?.signal?.throwIfAborted();
  const actor = request.actor_id, project = request.execution?.project_id;
  const actorTransfers = pending.get(actor);
  const prior = actorTransfers?.get(id);
  if (prior && (prior.dispatching || prior.route !== route || prior.project !== project || prior.path !== request.pathname)) {
    throw new ActionError("actions.conflict", "Another chunked request is in progress", { text_key: "common.error.request-busy" });
  }
  if (offset !== (prior?.offset ?? 0)) throw invalid();

  const transfer: Transfer = prior ?? { id, route, project, path: request.pathname, buffer: Buffer.alloc(0), bytes: 0, offset: 0 };
  clearTimeout(transfer.expires);
  delete transfer.expires;
  const clear = () => {
    const map = pending.get(actor);
    if (map?.get(id) === transfer) {
      map.delete(id);
      if (map.size === 0) pending.delete(actor);
    }
  };
  try {
    const bytes = Buffer.byteLength(text), required = transfer.bytes + bytes;
    let otherBytes = 0;
    for (const entry of actorTransfers?.values() ?? []) if (entry !== transfer) otherBytes += entry.bytes;
    if (otherBytes + required > BUFFER_BYTES) {
      throw new ActionError("actions.input_too_large", "Chunked request exceeds the per-actor buffer limit", { details: { max_bytes: BUFFER_BYTES }, text_key: "common.error.request-too-large", text_args: { limit: BUFFER_BYTES } });
    }
    // Grow a byte buffer so many small chunks do not keep one string or array entry per chunk.
    if (required > transfer.buffer.length) {
      const next = Buffer.allocUnsafe(Math.min(BUFFER_BYTES - otherBytes, Math.max(required, 2 * transfer.buffer.length)));
      transfer.buffer.copy(next, 0, 0, transfer.bytes);
      transfer.buffer = next;
    }
    transfer.buffer.write(text, transfer.bytes, bytes, "utf8");
    transfer.bytes = required;
    transfer.offset += text.length;
    const map = actorTransfers ?? new Map<string, Transfer>();
    map.set(id, transfer);
    pending.set(actor, map);
    if (!final) {
      transfer.expires = setTimeout(clear, BUFFER_IDLE_MS);
      transfer.expires.unref();
      return { status: 200, body: { accepted: true } };
    }

    transfer.dispatching = true;
    let complete: unknown;
    try { complete = JSON.parse(transfer.buffer.toString("utf8", 0, transfer.bytes)); } catch { throw invalid(); }
    transfer.buffer = Buffer.alloc(0);
    return await route.handle({ ...request, body: complete });
  } finally {
    if (final || transfer.expires === undefined) clear();
  }
}
