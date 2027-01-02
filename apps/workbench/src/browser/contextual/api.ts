import type { ActionSubject, FragmentActionOffer } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiRequest, UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ContextActionChosen,
  ContextualCandidate,
  ContextualDraft,
  ContextualJudgeRequest,
  ContextualJudgeResponse,
  SurfaceFocus,
  SurfaceLanding,
} from "@molis-ai/molis-work-contracts/services/contextual";
import { searchReferences } from "../reference-search.js";
import type { workRecordsFactory } from "../shell/plugin-event-recovery.js";

export interface PaneHost {
  translate: UiTextTool["text"];
  route(path: string): string;
  paneMessages: { fromParent(event: MessageEvent): boolean };
}

export interface ContextHost extends Omit<PaneHost, "paneMessages"> {
  showToast(message: string, error: boolean): void;
  openSearch?(query: string | undefined): void;
  width?(): number;
  records?: Pick<ReturnType<typeof workRecordsFactory>, "record" | "subject">;
  /** In the personal space: puts this object aside to publish and opens the panel where that is confirmed. Null for a kind that is not published. */
  publish?(item: { readonly kind: string; readonly id: string; readonly title: string }): (() => void) | null;
}

export interface Source {
  pane: string;
  element: Element | null;
  frame: HTMLIFrameElement | null;
}

export interface ActiveFocus {
  focus: SurfaceFocus;
  source: Source;
  at: number;
}

export type SideFrame = (event: MessageEvent) => HTMLIFrameElement | null;
export type ShowError = (error: unknown) => void;
export type SelectionOnly = { surfaceOnly: true };

export function visible(element: Element | null): element is Element {
  return Boolean(element?.isConnected && element.getClientRects().length && !element.closest("[hidden]"));
}

export type KnownSurface = { kind: string; plugin_id: string };
export type Surfaces = Record<string, KnownSurface>;
export type KnownSurfaces = () => Promise<Surfaces>;

/** One read per project address for both the toolbar and plugin frames (BL-458). */
export function sharedSurfaces() {
  const page = globalThis as { molisWorkRequest: UiRequest; molisWorkContextualSurfaces?: (address: string) => Promise<Surfaces> };
  if (page.molisWorkContextualSurfaces) return page.molisWorkContextualSurfaces;
  const reads = new Map<string, Promise<Surfaces>>();
  document.addEventListener("molis-work:plugins-changed", () => reads.clear());
  const read = (address: string) => {
    const kept = reads.get(address);
    if (kept) return kept;
    const pending = page.molisWorkRequest<{ surfaces: Surfaces }>(address).then(value => value?.surfaces || {});
    reads.set(address, pending);
    pending.catch(() => { if (reads.get(address) === pending) reads.delete(address); });
    return pending;
  };
  page.molisWorkContextualSurfaces = read;
  return read;
}

export type Prepared = Awaited<ReturnType<ContextActionChosen["prepare"]>> & Pick<FragmentActionOffer, "summary" | "editable" | "missing">;
type Control = Parameters<ContextActionChosen["prepare"]>[0];
type Choice = { pane_id: string; focus: SurfaceFocus; key: string; request_id: string; landing?: SurfaceLanding };
type Creation = { focus: SurfaceFocus; request_id: string; landing?: SurfaceLanding } & ({ key: string } | { intake_id: string; plugin_id?: string });
/** Which creation entry: a choice of the bar, or one named by its owner's id. */
type EntryName = { key: string } | { intake_id: string; plugin_id?: string };
export type DraftAsk = { request_id: string; as_written?: boolean; complete?: boolean; several?: boolean } & EntryName
  & ({ focus: SurfaceFocus; landing?: SurfaceLanding } | { said: string });
export interface Destination { key: string; title: string; plugin_title: string; plugin_id?: string; multiple?: true; at_once?: true }
export type Drafted = ContextualDraft & { items?: ContextualDraft[]; destinations?: Destination[] };
export interface MadeOne { subject?: ActionSubject; undo_token?: string; error?: string }
export interface Found { targets: readonly Target[]; indexing?: boolean }
export interface Target { subject: ActionSubject; title: string; plugin_title: string; verb: string; action: { capability_id: string; provider_id: string } }
type Created = { created: boolean; draft: ContextualDraft; subject?: ActionSubject; undo_token?: string };

export function newRequestId() {
  return crypto.randomUUID ? crypto.randomUUID() : "cx-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** Edits may return to a previously submitted value. Reuse its ID only for the lifetime of this draft. */
export function pendingRequest(pending: Map<string, string>, key: string, initial?: string) {
  const id = pending.get(key) ?? (pending.size || !initial ? newRequestId() : initial);
  pending.set(key, id);
  return id;
}

export function createContextApi(route: (path: string) => string) {
  const failureText = () => globalThis.t.text("workbench.context-actions.can-t-do-that-right-now-try-again");
  function post<T>(path: string, body: object, signal?: AbortSignal, page?: string) {
    return molisWorkRequest<T>(route(path), {
      body, signal, ...(page ? { headers: { "x-molis-context-page": page } } : {}),
      fallback: failureText(),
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
    draft: (body: DraftAsk, signal: AbortSignal) => post<Drafted>("/api/contextual/draft", body, signal),
    make: (draft: Pick<ContextualDraft, "action" | "intake_id">, inputs: readonly object[]) =>
      post<{ made: MadeOne[] }>("/api/contextual/make", { action: draft.action, intake_id: draft.intake_id, inputs }),
    find: (focus: SurfaceFocus, query: string, signal: AbortSignal) => post<Found>("/api/contextual/find", { focus, query }, signal),
    references: async (kinds: readonly string[], query: string, signal: AbortSignal): Promise<Found> => {
      const { candidates, status } = await searchReferences(route, { kinds, query }, { signal, fallback: failureText() });
      const targets = candidates.map(({ kind, id, label, plugin_title }) => ({
        subject: { kind, id }, title: label, plugin_title, verb: "", action: { capability_id: "", provider_id: "" },
      }));
      return { indexing: status === "indexing", targets };
    },
    put: (focus: SurfaceFocus, target: Target) => post<MadeOne>("/api/contextual/put", { focus, target: target.subject, action: target.action }),
    undo: (undo_token: string) => post("/api/contextual/undo", { undo_token }),
    dismissUndo: (undo_token: string) => molisWorkRequest(route("/api/contextual/undo"), {
      method: "DELETE", body: { undo_token }, keepalive: true,
    }).catch(() => undefined),
    card: (body: { source: { surface: string; title: string }; card: object; work_id?: string }) =>
      post<{ work_id: string }>("/api/assistant/cards", { message_id: newRequestId(), ...body }),
  };
}

export type ContextApi = ReturnType<typeof createContextApi>;

export type Chosen = ContextActionChosen & { _surface?: Element };

export function selectionMaterial(focus: SurfaceFocus, label: string) {
  return {
    title: label + (focus.object.title ? " · " + focus.object.title : ""),
    text: focus.selection_text ?? focus.targets.map(target => target.text).join("\n\n"),
  };
}

export function inHand(focus: SurfaceFocus) {
  return {
    new: true, source: { surface: focus.plugin_id, title: focus.object.title || "" }, object: focus.object,
    materials: [selectionMaterial(focus, globalThis.t.text("workbench.context-actions.selection"))],
  };
}
export type InHand = ReturnType<typeof inHand>;

export function openAssistant(detail: (InHand & { open?: false }) | { work_id: string }) {
  document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail }));
}

/** The owning page decides whether to take the choice. Only its bridge supplies the page header. */
export async function deliver(api: ContextApi, pane_id: "main" | "pane", focus: SurfaceFocus, candidate: ContextualCandidate, target?: Element | null) {
  const request_id = newRequestId();
  const event = new CustomEvent<Chosen>("molis:assistant-context-action-chosen", { cancelable: true, detail: {
    plugin_id: focus.plugin_id, context_id: focus.context_id, key: candidate.key, offer_id: candidate.offer_id,
    apply: candidate.apply, intent: candidate.intent, title: candidate.title, object: focus.object,
    ...(candidate.scope ? { scope: candidate.scope } : {}), ...(target ? { _surface: target } : {}),
    prepare: control => api.prepare({ pane_id, focus, key: candidate.key, request_id }, control),
  } });
  window.dispatchEvent(event);
  const taken = event.detail.handled ? await event.detail.handled : event.defaultPrevented;
  return taken ? null : inHand(focus);
}
