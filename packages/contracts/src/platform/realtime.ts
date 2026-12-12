import type { JsonValue } from "./json.js";

/** Room membership and attribution come from the authenticated connection. */
export interface RealtimeParticipant {
  readonly id: string;
  readonly userId: string;
  readonly kind: "human" | "ai";
  readonly initiator?: string;
}

export type RealtimeMessage =
  | { type: "op"; id: string; value: JsonValue; ai?: boolean }
  | { type: "presence"; value: JsonValue; ai?: boolean };

export type RealtimeEvent =
  | { type: "op"; id: string; seq: number; value: JsonValue; participant: RealtimeParticipant }
  | { type: "presence"; value: JsonValue; participant: RealtimeParticipant }
  | { type: "leave"; participant: RealtimeParticipant }
  | { type: "ready"; readOnly: boolean; aiAllowed?: boolean; participant?: RealtimeParticipant }
  | { type: "error"; code: string; id?: string }
  | { type: "disconnected" };

/** A space hint only wakes an authorized incremental pull. */
export interface RealtimeChangeHint { type: "change-hint" }

/** Scoped to the host's current installation and project. Credentials stay at the host. */
export interface RealtimeBridge {
  open(room: string, after: number, receive: (event: RealtimeEvent) => void): {
    send(message: RealtimeMessage): void;
    close(): void;
  };
}

/** Plugin-owned text ranges. Positions never cross the network or determine authorization. */
export interface RealtimeDraftSpan { field: string; from: number; text: string }
export type RealtimeOperation = Extract<RealtimeMessage, { type: "op" }>;
export interface RealtimeDraft { op: RealtimeOperation; spans: RealtimeDraftSpan[] }
export interface RealtimeDraftEdit { id: string; spans: RealtimeDraftSpan[] }
export type RealtimeDraftChange = { append: RealtimeOperation; edits: RealtimeDraftEdit[] } | { ack: string };
