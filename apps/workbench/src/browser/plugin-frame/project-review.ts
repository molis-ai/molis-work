import type { UiPageFragmentResponse, UiProjectReviewPort } from "@molis-ai/molis-work-contracts/platform/ui";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

type ReviewRequestUp = Extract<FrameUp, { type: "project-review-request" }>;
type ReviewDecideUp = Extract<FrameUp, { type: "project-review-decide" }>;
type ReviewMessage = ReviewRequestUp | ReviewDecideUp;

async function readResponse(response: Response): Promise<UiPageFragmentResponse> {
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { ok: response.ok, status: response.status, text, body };
}

function isOwnAction(action: unknown, pluginId: string): action is { capability_id: string; version: number; provider_id: string } {
  if (!action || typeof action !== "object" || Array.isArray(action)) return false;
  const record = action as Record<string, unknown>;
  return typeof record.capability_id === "string" && record.capability_id.length > 0 && record.capability_id.length <= 200
    && typeof record.version === "number" && Number.isInteger(record.version) && record.version >= 1
    && record.provider_id === pluginId;
}

/**
 * Trusted Host mediation for a plugin's own project-approval decisions (`C-08`):
 * - Only runs while the frame is live, visible, actively focused (`document.activeElement === frame`), and backed by a fresh user activation.
 * - Restricts `action.provider_id` strictly to `pluginId` (never another plugin or platform provider).
 * - Holds the server-issued `reference` opaquely on the parent side; the child receives only a single-use opaque `reference_token`.
 * - Verifies `plugin-page-check` before submitting `/api/project-approvals/{request,decide}`.
 */
export function pageProjectReview(
  port: MessagePort,
  scope: FrameScope,
  root: HTMLElement,
  frame: HTMLIFrameElement,
  pluginId: string,
  pageId: string,
  route: (path: string) => string,
  visible: () => boolean,
  consumeGesture: FrameGestureCheck = fallbackGestureCheck,
) {
  const references = new Map<string, { reference: unknown }>();
  scope.own(() => references.clear());
  const reply = (id: number, result: UiPageFragmentResponse) => {
    if (scope.alive) port.postMessage({ type: "project-review-result", id, result } satisfies FrameDown);
  };
  const fail = (id: number, message: string, status = 0) => {
    if (scope.alive) port.postMessage({ type: "project-review-result", id, error: message, status } satisfies FrameDown);
  };
  const isStillFocused = () =>
    scope.alive && root.isConnected && !frame.hidden && visible() && document.activeElement === frame;

  return async (message: ReviewMessage): Promise<void> => {
    const id = message.id;
    if (!Number.isSafeInteger(id) || id <= 0) return;
    if (!isStillFocused() || !consumeGesture(message.credential, { requireFocus: true })) {
      fail(id, "Forbidden", 403);
      return;
    }
    try {
      await molisWorkRequest(route("/api/host/plugin-page-check"), {
        body: {}, scope, headers: { "x-molis-plugin-page": pageId },
      });
      scope.assertCurrent();
      if (!isStillFocused()) {
        fail(id, "Forbidden", 403);
        return;
      }
      if (message.type === "project-review-request") {
        if (!isOwnAction(message.action, pluginId) || typeof message.request_id !== "string" || !message.request_id || message.request_id.length > 256
          || !message.draft || typeof message.draft !== "object" || Array.isArray(message.draft)) {
          fail(id, "Invalid review request", 400);
          return;
        }
        const response = await molisWorkRequest<Response>(route("/api/project-approvals/request"), {
          method: "POST",
          as: "response",
          scope,
          body: { action: message.action, request_id: message.request_id, draft: message.draft },
        });
        scope.assertCurrent();
        const parsed = await readResponse(response);
        if (parsed.ok && parsed.body && typeof parsed.body === "object" && "reference" in parsed.body) {
          const token = crypto.randomUUID();
          references.set(token, { reference: (parsed.body as { reference: unknown }).reference });
          if (references.size > 64) {
            const oldest = references.keys().next().value;
            if (oldest !== undefined) references.delete(oldest);
          }
          const sanitized: Record<string, unknown> = { ...(parsed.body as Record<string, unknown>), reference_token: token };
          delete sanitized.reference;
          reply(id, { ...parsed, body: sanitized, text: JSON.stringify(sanitized) });
          return;
        }
        reply(id, parsed);
        return;
      }
      const held = typeof message.reference_token === "string" ? references.get(message.reference_token) : undefined;
      if (!held || typeof message.choice_id !== "string" || !message.choice_id || message.choice_id.length > 100
        || typeof message.request_key !== "string" || !message.request_key || message.request_key.length > 256) {
        fail(id, "Invalid review decision", 400);
        return;
      }
      const response = await molisWorkRequest<Response>(route("/api/project-approvals/decide"), {
        method: "POST",
        as: "response",
        scope,
        body: { reference: held.reference, choice_id: message.choice_id, request_key: message.request_key },
      });
      scope.assertCurrent();
      const decided = await readResponse(response);
      if (decided.ok) references.delete(message.reference_token);
      reply(id, decided);
    } catch (error) {
      if (!scope.alive) return;
      const err = error as { message?: string; status?: number };
      fail(id, err?.message || "Project review request failed", typeof err?.status === "number" ? err.status : 0);
    }
  };
}

export function childProjectReview(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): UiProjectReviewPort {
  let seq = 0;
  const pending = new Map<number, { resolve(value: UiPageFragmentResponse): void; reject(error: Error): void; cleanup(): void }>();
  scope.own(() => {
    for (const entry of [...pending.values()]) {
      entry.cleanup();
      entry.reject(new DOMException("View closed", "AbortError"));
    }
    pending.clear();
  });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "project-review-result") return;
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    entry.cleanup();
    if (event.data.result) entry.resolve(event.data.result);
    else {
      const error = new Error(event.data.error || "Project review request failed") as Error & { status?: number };
      error.status = event.data.status ?? 0;
      entry.reject(error);
    }
  });
  const call = (build: (id: number) => ReviewMessage, signal?: AbortSignal) => new Promise<UiPageFragmentResponse>((resolve, reject) => {
    if (!scope.alive) { reject(new DOMException("View closed", "AbortError")); return; }
    if (signal?.aborted) { reject(signal.reason || new DOMException("Aborted", "AbortError")); return; }
    const id = ++seq;
    const onAbort = () => {
      if (!pending.delete(id)) return;
      reject(signal?.reason || new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    pending.set(id, { resolve, reject, cleanup });
    signal?.addEventListener("abort", onAbort, { once: true });
    port.postMessage(build(id));
  });
  return {
    request: (input, signal) => call(id => {
      const credential = takeCredential?.();
      return { type: "project-review-request", id, action: input.action, request_id: input.request_id, draft: input.draft, ...(credential ? { credential } : {}) };
    }, signal),
    decide: (input, signal) => call(id => {
      const credential = takeCredential?.();
      return { type: "project-review-decide", id, reference_token: input.reference_token, choice_id: input.choice_id, request_key: input.request_key, ...(credential ? { credential } : {}) };
    }, signal),
  };
}
