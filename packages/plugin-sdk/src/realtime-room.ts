import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import type { RealtimeDraft, RealtimeDraftEdit, RealtimeBridge, RealtimeEvent, RealtimeMessage } from "@molis-ai/molis-work-contracts/platform/realtime";

export type { RealtimeBridge, RealtimeEvent, RealtimeMessage, RealtimeParticipant } from "@molis-ai/molis-work-contracts/platform/realtime";

export interface RealtimeRoom {
  /** A null value withdraws this participant's presence. */
  presence(value: JsonValue, ai?: boolean): void;
  /** The id stays the same across reconnects, including when the acknowledgement was lost. */
  submit(value: JsonValue, ai?: boolean, edits?: (id: string) => RealtimeDraftEdit[]): string;
  close(): void;
}

const terminal = new Set(["TEAM_ACCESS_CHANGED", "TEAM_PROJECT_DENIED", "TEAM_MEMBERSHIP_REVOKED", "TEAM_SEAT_REVOKED", "TEAM_ACCESS_DENIED",
  "TEAM_POLICY_DENIED", "TENANT_DISABLED", "SESSION_EXPIRED", "SPACE_OWNERSHIP_MISMATCH"]);

/** Consume the ordered log, then flush outstanding local edits. Only the plugin interprets the payload. */
export function connectRealtimeRoom(
  host: { readonly realtime?: RealtimeBridge; readonly drafts?: UiPageDrafts },
  room: string,
  listen: (event: RealtimeEvent) => void,
  restore?: (drafts: RealtimeDraft[]) => void,
): RealtimeRoom {
  const bridge = host.realtime;
  if (!bridge) throw new ActionError("realtime.unavailable", "REALTIME_UNAVAILABLE: realtime bridge is unavailable", { kind: "unavailable", text_key: "common.error.unavailable" });
  let link: ReturnType<RealtimeBridge["open"]> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let after = 0;
  let delay = 250;
  let ready = false;
  let readOnly = false;
  let aiAllowed = true;
  let closed = false;
  const pending = new Map<string, Extract<RealtimeMessage, { type: "op" }>>();
  const store = host.drafts?.room;
  const saving = new Set<string>();
  const presence = new Map<boolean, Extract<RealtimeMessage, { type: "presence" }>>();

  function detach() {
    generation++;
    ready = false;
    link?.close();
    link = undefined;
  }

  function close() {
    closed = true;
    clearTimeout(retry);
    detach();
    pending.clear();
    presence.clear();
  }

  function storageFailed() {
    if (closed) return;
    close();
    listen({type: "error", code: "REALTIME_DRAFT_FAILED"});
  }
  function acknowledge(id: string) {
    if (pending.delete(id) && store) void store(room, {ack: id}).catch(storageFailed);
  }

  function reconnect() {
    if (closed || retry !== undefined) return;
    detach();
    retry = setTimeout(() => { retry = undefined; connect(); }, delay);
    delay = Math.min(delay * 2, 5000);
    listen({ type: "disconnected" });
  }

  function send(message: RealtimeMessage) {
    if (!ready || !link) return;
    try { link.send(message); } catch { reconnect(); }
  }

  function receive(event: RealtimeEvent) {
    switch (event.type) {
      case "disconnected":
        reconnect();
        return;
      case "op":
        if (event.seq > after + 1) { reconnect(); return; }
        acknowledge(event.id);
        if (event.seq <= after) return;
        after = event.seq;
        break;
      case "ready": {
        const first = !ready;
        const resumed = first || readOnly;
        const resumedAI = resumed || !aiAllowed;
        ready = true;
        readOnly = event.readOnly;
        aiAllowed = event.aiAllowed !== false && !readOnly;
        delay = 250;
        // Flush the older queue before the plugin can submit a new edit from its ready handler.
        if (!readOnly) {
          for (const op of pending.values()) {
            if (saving.has(op.id)) continue;
            if (op.ai ? aiAllowed && resumedAI : resumed) send(op);
          }
        }
        if (first) {
          for (const state of presence.values()) {
            if (!state.ai || aiAllowed) send(state);
          }
        }
        break;
      }
      case "error":
        if (event.code === "UNAUTHORIZED") { reconnect(); return; }
        if (terminal.has(event.code)) close();
        else if (event.code === "TEAM_SYNC_READ_ONLY" || event.code === "SYNC_READ_ONLY") {
          readOnly = true;
          listen({ type: "ready", readOnly, aiAllowed: false });
        } else if (event.code === "TEAM_AI_DENIED" || event.code === "INVALID_REALTIME_FRAME") {
          if (event.id) acknowledge(event.id);
          if (event.code === "TEAM_AI_DENIED") {
            aiAllowed = false;
            presence.delete(true);
          }
        }
        break;
    }
    listen(event);
  }

  function connect() {
    if (closed) return;
    const current = ++generation;
    try {
      link = bridge!.open(room, after, event => {
        // Even a synchronous host callback sees the fully opened link.
        queueMicrotask(() => { if (!closed && current === generation) receive(event); });
      });
    } catch { reconnect(); }
  }
  // Restore local identities before consuming the server log. Replay may already contain
  // their receipts, in which case nothing will be sent when the connection becomes ready.
  if (store) {
    void store(room).then(rows => {
      if (closed) return;
      for (const row of rows) pending.set(row.op.id, row.op);
      restore?.(rows);
      connect();
    }).catch(storageFailed);
  } else queueMicrotask(connect);
  return {
    presence(value, ai = false) {
      if (closed || (ai && (!aiAllowed || readOnly) && value !== null)) return;
      const message = { type: "presence" as const, value: structuredClone(value), ai };
      presence.set(ai, message);
      send(message);
    },
    submit(value, ai = false, edits) {
      if (closed) throw new ActionError("realtime.closed", "REALTIME_CLOSED: realtime room is closed", { kind: "conflict", text_key: "common.error.conflict" });
      if (readOnly) throw new ActionError("realtime.read_only", "TEAM_SYNC_READ_ONLY: realtime room is read-only", { kind: "conflict", text_key: "common.error.sync-read-only" });
      if (ai && !aiAllowed) throw new ActionError("realtime.ai_denied", "TEAM_AI_DENIED: AI writes are not allowed in this realtime room", { kind: "forbidden", text_key: "common.error.forbidden" });
      const id = crypto.randomUUID();
      const message = { type: "op" as const, id, value: structuredClone(value), ai };
      const changes = edits?.(id) ?? [];
      pending.set(id, message);
      if (store) {
        saving.add(id);
        void store(room, {append: message, edits: changes}).then(() => {
          saving.delete(id);
          if (pending.has(id) && !readOnly && (!ai || aiAllowed)) send(message);
        }, storageFailed);
      } else send(message);
      return id;
    },
    close,
  };
}
