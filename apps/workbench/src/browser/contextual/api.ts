import type { ActionSubject, FragmentActionOffer } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  ContextActionChosen, ContextualDraft, ContextualJudgeRequest, ContextualJudgeResponse, SurfaceFocus, SurfaceLanding,
} from "@molis-ai/molis-work-contracts/services/contextual";

export type Prepared = Awaited<ReturnType<ContextActionChosen["prepare"]>> & Pick<FragmentActionOffer, "summary" | "editable" | "missing">;
type Control = Parameters<ContextActionChosen["prepare"]>[0];
type Choice = { pane_id: string; focus: SurfaceFocus; key: string; request_id: string; landing?: SurfaceLanding };
type Creation = { focus: SurfaceFocus; request_id: string; landing?: SurfaceLanding } & ({ key: string } | { intake_id: string; capability_id?: string });
type Created = { created: boolean; draft: ContextualDraft; subject?: ActionSubject; undo_token?: string };

export function newRequestId() {
  return crypto.randomUUID ? crypto.randomUUID() : "cx-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function createContextApi(route: (path: string) => string) {
  function post<T>(path: string, body: object, signal?: AbortSignal, page?: string) {
    return molisWorkRequest<T>(route(path), {
      body, signal, ...(page ? { headers: { "x-molis-context-page": page } } : {}),
      fallback: globalThis.t.text("workbench.context-actions.can-t-do-that-right-now-try-again"),
    });
  }
  return {
    candidates: (body: ContextualJudgeRequest, signal?: AbortSignal) =>
      post<ContextualJudgeResponse>("/api/contextual/candidates", body, signal),
    judge: (body: ContextualJudgeRequest, signal: AbortSignal) =>
      post<ContextualJudgeResponse>("/api/contextual/judge", body, signal),
    cancel: (pane_id: string) => post("/api/contextual/cancel", { pane_id }).catch(() => undefined),
    signal: (pane_id: string, focus: SurfaceFocus, key: string, signal: "accepted" | "ignored") =>
      post("/api/contextual/signal", { pane_id, focus, key, signal, event_id: newRequestId() }).catch(() => undefined),
    prepare: (body: Choice, control?: Control) => post<Prepared>("/api/contextual/prepare", body, control?.signal, control?.page_id),
    attach: (body: Choice & { landing: SurfaceLanding }, control?: Control) =>
      post("/api/contextual/attach", body, control?.signal, control?.page_id),
    create: (body: Creation) => post<Created>("/api/contextual/create", body),
    undo: (undo_token: string) => post("/api/contextual/undo", { undo_token }),
    dismissUndo: (undo_token: string) => molisWorkRequest(route("/api/contextual/undo"), {
      method: "DELETE", body: { undo_token }, keepalive: true,
    }).catch(() => undefined),
    card: (body: { source: { surface: string; title: string }; card: object; work_id?: string }) =>
      post<{ work_id: string }>("/api/assistant/cards", { message_id: newRequestId(), ...body }),
  };
}

export type ContextApi = ReturnType<typeof createContextApi>;
