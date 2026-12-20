import { INTERACTION_CREDENTIAL_TTL_MS } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { UiProjectReviewResponse, UiProjectReviewPort } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

type ReviewRequestUp = Extract<FrameUp, { type: "project-review-request" }>;
type ReviewDecideUp = Extract<FrameUp, { type: "project-review-decide" }>;
type ReviewMessage = ReviewRequestUp | ReviewDecideUp;

async function readResponse(response: Response): Promise<UiProjectReviewResponse> {
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { ok: response.ok, status: response.status, text, body };
}

function isOwnAction(action: unknown, pluginId: string): action is { capability_id: string; provider_id: string } {
  if (!action || typeof action !== "object" || Array.isArray(action)) return false;
  const record = action as Record<string, unknown>;
  return typeof record.capability_id === "string" && record.capability_id.length > 0 && record.capability_id.length <= 200
    && record.provider_id === pluginId;
}

const REVIEW_FORBIDDEN_KEY = "workbench.plugin-frame.project-review-forbidden";
const REVIEW_INVALID_KEY = "workbench.plugin-frame.project-review-invalid";
const REVIEW_FAILED_KEY = "workbench.plugin-frame.project-review-failed";

/**
 * Trusted Host mediation for a plugin's own project-approval decisions (`C-08`):
 * - Only runs while the frame is live, visible, actively focused (`document.activeElement === frame`), and backed by a fresh single-use frame gesture credential.
 * - A successful `project-review-request` binds a one-shot, short-lived, focus-bound follow-up authorization to its issued `reference_token` so a single human click
 *   can complete `request()` + `decide()` without reopening parent `userActivation` fallback; explicit invalid credentials and replays always fail closed (`403`).
 * - Restricts `action.provider_id` strictly to `pluginId` (never another plugin or platform provider).
 * - Holds the server-issued `reference` opaquely on the parent side; the child receives only a single-use opaque `reference_token`.
 * - Chains at most one immediate `decide()` onto the `request()` gesture for the same `reference_token` while focused (S4-2-P1-02).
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
  now: () => number = () => Date.now(),
) {
  const references = new Map<string, { reference: unknown; canDecideWithoutGesture: boolean; decideExpiresAt: number }>();
  const revokeDecideGrants = () => {
    for (const entry of references.values()) entry.canDecideWithoutGesture = false;
  };
  const revokeDecideIfUnfocused = () => {
    if (document.activeElement !== frame || !scope.visible) revokeDecideGrants();
  };
  if (typeof window !== "undefined") scope.listen(window, "blur", revokeDecideGrants);
  if (typeof document !== "undefined") {
    scope.listen(document, "focusin", revokeDecideIfUnfocused);
    scope.listen(document, "pointerdown", revokeDecideIfUnfocused);
  }
  scope.whenVisible(() => () => revokeDecideGrants());
  scope.own(() => references.clear());
  const reply = (id: number, result: UiProjectReviewResponse) => {
    if (scope.alive) port.postMessage({ type: "project-review-result", id, result } satisfies FrameDown);
  };
  const fail = (id: number, message: string, status = 0, textKey?: string) => {
    if (scope.alive) port.postMessage({ type: "project-review-result", id, error: message, ...(textKey ? { text_key: textKey } : {}), status } satisfies FrameDown);
  };
  const isStillFocused = () =>
    scope.alive && root.isConnected && !frame.hidden && visible() && document.activeElement === frame;

  return async (message: ReviewMessage): Promise<void> => {
    const id = message.id;
    if (!Number.isSafeInteger(id) || id <= 0) return;
    if (!isStillFocused()) {
      revokeDecideGrants();
      fail(id, uiText.text(REVIEW_FORBIDDEN_KEY), 403, REVIEW_FORBIDDEN_KEY);
      return;
    }
    const heldForDecide = message.type === "project-review-decide" && typeof message.reference_token === "string"
      ? references.get(message.reference_token)
      : undefined;
    if (message.type === "project-review-request") {
      if (!consumeGesture(message.credential, { requireFocus: true })) {
        fail(id, uiText.text(REVIEW_FORBIDDEN_KEY), 403, REVIEW_FORBIDDEN_KEY);
        return;
      }
    } else if (message.credential !== undefined) {
      if (heldForDecide) heldForDecide.canDecideWithoutGesture = false;
      if (!consumeGesture(message.credential, { requireFocus: true })) {
        fail(id, uiText.text(REVIEW_FORBIDDEN_KEY), 403, REVIEW_FORBIDDEN_KEY);
        return;
      }
    } else {
      const authorized = Boolean(heldForDecide?.canDecideWithoutGesture && now() <= heldForDecide.decideExpiresAt);
      if (heldForDecide) heldForDecide.canDecideWithoutGesture = false;
      if (!authorized) {
        fail(id, uiText.text(REVIEW_FORBIDDEN_KEY), 403, REVIEW_FORBIDDEN_KEY);
        return;
      }
    }
    try {
      await molisWorkRequest(route("/api/host/plugin-page-check"), {
        body: {}, scope, headers: { "x-molis-plugin-page": pageId },
      });
      scope.assertCurrent();
      if (!isStillFocused()) {
        revokeDecideGrants();
        fail(id, uiText.text(REVIEW_FORBIDDEN_KEY), 403, REVIEW_FORBIDDEN_KEY);
        return;
      }
      if (message.type === "project-review-request") {
        if (!isOwnAction(message.action, pluginId) || typeof message.request_id !== "string" || !message.request_id || message.request_id.length > 256
          || !message.draft || typeof message.draft !== "object" || Array.isArray(message.draft)) {
          fail(id, uiText.text(REVIEW_INVALID_KEY), 400, REVIEW_INVALID_KEY);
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
          references.set(token, {
            reference: (parsed.body as { reference: unknown }).reference,
            canDecideWithoutGesture: isStillFocused(),
            decideExpiresAt: now() + INTERACTION_CREDENTIAL_TTL_MS,
          });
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
      const held = heldForDecide ?? (typeof message.reference_token === "string" ? references.get(message.reference_token) : undefined);
      if (!held || typeof message.choice_id !== "string" || !message.choice_id || message.choice_id.length > 100
        || typeof message.request_key !== "string" || !message.request_key || message.request_key.length > 256) {
        fail(id, uiText.text(REVIEW_INVALID_KEY), 400, REVIEW_INVALID_KEY);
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
      const status = typeof err?.status === "number" ? err.status : 0;
      if (err?.message) fail(id, err.message, status);
      else fail(id, uiText.text(REVIEW_FAILED_KEY), status, REVIEW_FAILED_KEY);
    }
  };
}

export function childProjectReview(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): UiProjectReviewPort {
  let seq = 0;
  const pending = new Map<number, { resolve(value: UiProjectReviewResponse): void; reject(error: Error): void; cleanup(): void }>();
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
      const error = new Error(event.data.error || "Project review request failed") as Error & { status?: number; text_key?: string };
      error.status = event.data.status ?? 0;
      if (event.data.text_key) error.text_key = event.data.text_key;
      entry.reject(error);
    }
  });
  const call = (build: (id: number) => ReviewMessage, signal?: AbortSignal) => new Promise<UiProjectReviewResponse>((resolve, reject) => {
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
