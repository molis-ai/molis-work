import { constants as bufferConstants } from "node:buffer";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { actionErrorResponse } from "./errors.js";

interface Transfer {
  id: string;
  chunks: string[];
  offset: number;
  expires: ReturnType<typeof setTimeout>;
}

/** A page can upload one complete JSON request as ordered pieces. No piece invokes the underlying action on its own. */
export function chunkedJsonRoute(route: PluginRouteBinding): PluginRouteBinding {
  const pending = new Map<string, Transfer>();
  const clear = (key: string) => {
    const transfer = pending.get(key);
    if (transfer) clearTimeout(transfer.expires);
    pending.delete(key);
  };
  return { ...route, async handle(request) {
    const body = request.body;
    if (request.method !== "POST" || !body || typeof body !== "object" || !("chunked_json" in body)) return route.handle(request);
    try {
      const invalid = () => new ActionError("actions.input_invalid", "分段请求格式无效，请重新提交完整内容");
      const chunk = body.chunked_json;
      if (!chunk || typeof chunk !== "object" || Array.isArray(chunk) || Object.keys(body).length !== 1) throw invalid();
      const { id, offset, text, final } = chunk as Record<string, unknown>;
      if (typeof id !== "string" || !/^[0-9a-f-]{36}$/u.test(id) || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0
        || typeof text !== "string" || !text.length || typeof final !== "boolean") throw invalid();
      await request.execution?.beforeEffect?.();
      request.execution?.assert_authority_current?.();
      request.execution?.signal?.throwIfAborted();
      const key = JSON.stringify([request.actor_id, request.execution?.project_id, request.pathname]);
      const prior = pending.get(key);
      // Keep one transfer per page route and person. A new transfer restarts it from zero; interleaved pieces are rejected.
      if (offset !== 0 && (prior?.id !== id || prior.offset !== offset)) throw invalid();
      const chunks = offset === 0 ? [] : prior!.chunks;
      clear(key);
      if (offset + text.length > bufferConstants.MAX_STRING_LENGTH) {
        throw new ActionError("actions.input_too_large", "完整请求超过本机可解析的字符串大小");
      }
      chunks.push(text);
      if (!final) {
        // An abandoned transfer is only a buffer. Its original content stays in the editor.
        const expires = setTimeout(() => clear(key), 60_000);
        expires.unref();
        pending.set(key, { id, chunks, offset: offset + text.length, expires });
        return { status: 200, body: { accepted: true } };
      }
      let complete: unknown;
      try { complete = JSON.parse(chunks.join("")); } catch { throw invalid(); }
      return route.handle({ ...request, body: complete });
    } catch (error) { return actionErrorResponse(error); }
  } };
}
