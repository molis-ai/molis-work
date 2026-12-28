import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ActionDefinition } from "../platform/actions.js";
import { objectSchema as object } from "../platform/shared-helpers.js";

/**
 * Voice input (120-2): the person speaks and the words go into the input they are in. One service for every input of the product.
 *
 * One dictation is one page connection at `VOICE_SOCKET_PATH`, authenticated like the other page sockets: the page says when to start,
 * finish, try again or let go, and hears how it is going. A connection that closes lets its recording go. The page keeps where the words
 * belong; the service never learns it. Nothing here gives sound to a page: a recording stays in memory between the native helper that
 * made it and what turns it into text, and is never written to disk (decision 68).
 *
 * Only the person starts one (S-voice-input): no action starts a recording, so an Agent, a workflow, an MCP client and a plugin's own
 * code have no way to. The action directory only says whether voice input can be used.
 */
export const VOICE_SOCKET_PATH = "/voice";

/** What turns the recording into words: this computer, or a transcription service the person chose (`capability.voiceTranscription`). */
export type VoiceRoute =
  | { readonly kind: "device" }
  | { readonly kind: "service"; readonly title: string; readonly host: string };

/**
 * Why voice input cannot be used now. `unsupported`: recording needs macOS 14. `missing`: this install has no recorder.
 * `service_required`: this macOS turns no speech into text by itself (that needs macOS 26) and no service is chosen.
 * `service_unavailable`: the chosen service is gone, switched off, without its key, or at another address than the person agreed to.
 */
export const VOICE_PROBLEMS = ["unsupported", "missing", "service_required", "service_unavailable"] as const;
export type VoiceProblem = typeof VOICE_PROBLEMS[number];

export type VoiceAvailability =
  | { readonly available: true; readonly route: VoiceRoute }
  | { readonly available: false; readonly problem: VoiceProblem };

export type VoiceClientMessage =
  | { readonly type: "auth"; readonly token: string }
  /** `language` is a BCP 47 tag, the language of the page. */
  | { readonly type: "start"; readonly language: string }
  | { readonly type: "finish" }
  /** Turns the recording that was kept into text once more. */
  | { readonly type: "retry" }
  /** Opens the system's own page where the microphone is allowed. */
  | { readonly type: "open_settings" };

export type VoiceServerMessage =
  | ({ readonly type: "ready" } & VoiceSelection)
  /** Before the first sound: the recorder starts, or the system fetches this language (`fetching_language`). */
  | { readonly type: "preparing"; readonly route: VoiceRoute; readonly fetching_language: boolean }
  /** `level` is how loud it is now, 0 to 1. `seconds_left` only when the chosen service can take little more. */
  | { readonly type: "recording"; readonly route: VoiceRoute; readonly seconds: number; readonly level: number; readonly seconds_left?: number }
  | { readonly type: "transcribing"; readonly route: VoiceRoute }
  | { readonly type: "text"; readonly text: string }
  /**
   * `message` is the sentence in the reader's language, read from the words `text_key` names. `retry`: the recording is still held.
   * `voice.microphone_denied` is the one the person has to answer in the system's settings.
   */
  | { readonly type: "failed"; readonly code: string; readonly text_key: string; readonly message: string; readonly retry: boolean };

/** A transcription service the person may choose, and the one they did. Read and written only by the person's own pages. */
export interface VoiceServiceChoice {
  readonly provider_id: string;
  readonly model_id: string;
  readonly title: string;
  /** The address recordings would go to, as the person sees it when they choose. */
  readonly origin: string;
}
/** What the page saw, without any credential or grant. The name can change without changing the destination. */
export interface VoiceSelection {
  readonly availability: VoiceAvailability;
  readonly chosen: VoiceServiceChoice | null;
}
export interface VoiceSettings extends VoiceSelection {
  /** A service was selected but can no longer be used, even if this install also lacks a recorder. */
  readonly service_unavailable: boolean;
  /** Whether this computer can turn speech into text by itself. */
  readonly device: boolean;
  readonly services: readonly VoiceServiceChoice[];
}

type Destination = Pick<VoiceServiceChoice, "provider_id" | "model_id" | "origin">;
export function sameVoiceChoice(a: Destination | null, b: Destination | null): boolean {
  return a === null || b === null ? a === b : a.provider_id === b.provider_id && a.model_id === b.model_id && a.origin === b.origin;
}

export const VOICE_PROVIDER_ID = "system.voice";

/**
 * How another part of the product, or a plugin, finds voice input. Starting it is the page's `window.molisDictate(field)`, on the
 * person's own press; the page gets the words in its field and nothing else.
 */
export const voiceStatusAction = {
  capability_id: "voice.status.read", provider_id: VOICE_PROVIDER_ID, operation: "query",
  action: {
    title: "Read voice input status", title_text: { key: "workbench.voice.action.status" },
    description: "Read whether the person can dictate into an input now, and whether speech becomes text on this computer or through a service they chose. This starts no recording: a page offers voice input for one of its text fields with window.molisDictate(field), and only the person's own press starts it.",
    description_text: { key: "workbench.voice.action.status-description" },
    kind: "query", effect: "read", scope: "home", audiences: ["user", "plugin"], permissions: [], subject_kinds: [], scheduling: "concurrent",
    input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
    output_schema: object({
      available: { type: "boolean" },
      route: { enum: ["device", "service", null] },
      problem: { enum: [...VOICE_PROBLEMS, null] },
    }),
  },
} as const satisfies ActionDefinition<Record<string, never>, VoiceStatus>;

export interface VoiceStatus {
  readonly available: boolean;
  readonly route: VoiceRoute["kind"] | null;
  readonly problem: VoiceProblem | null;
}
