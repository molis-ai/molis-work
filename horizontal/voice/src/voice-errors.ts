import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { VoicePermission, VoiceProblem } from "@molis-ai/molis-work-contracts/services/voice";

/** What voice input refuses or fails with. The words are the platform's (`workbench.voice.error.*`). */
export const voiceErrors = defineErrorCodes("voice", {
  unsupported: "unavailable",
  missing: "unavailable",
  service_required: "unavailable",
  service_unavailable: "unavailable",
  busy: "conflict",
  microphone_denied: "forbidden",
  no_microphone: "unavailable",
  language_unsupported: "unavailable",
  language_download: "unavailable",
  recorder_failed: "unavailable",
  nothing_heard: "invalid",
  not_transcribed: "unavailable",
});

type VoiceReason = keyof typeof voiceErrors;
const WORDS: Readonly<Record<VoiceReason, readonly [message: string, text_key: string]>> = {
  unsupported: ["Recording requires macOS 14 or newer", "workbench.voice.error.unsupported"],
  missing: ["Voice helper missing", "workbench.voice.error.missing"],
  service_required: ["This macOS cannot turn speech into text by itself and no service is chosen", "workbench.voice.error.service_required"],
  service_unavailable: ["The chosen transcription service cannot be used", "workbench.voice.error.service_unavailable"],
  busy: ["Another input is being dictated into", "workbench.voice.error.busy"],
  microphone_denied: ["The microphone is not allowed", "workbench.voice.error.microphone_denied"],
  no_microphone: ["No microphone could be started", "workbench.voice.error.no_microphone"],
  language_unsupported: ["This language has no recognizer on this computer", "workbench.voice.error.language_unsupported"],
  language_download: ["The language could not be fetched", "workbench.voice.error.language_download"],
  recorder_failed: ["The voice helper stopped or could not be started", "workbench.voice.error.recorder_failed"],
  nothing_heard: ["No speech was heard", "workbench.voice.error.nothing_heard"],
  not_transcribed: ["The recording was not turned into text", "workbench.voice.error.not_transcribed"],
};

export const voiceError = (reason: VoiceReason): ActionError => voiceErrors[reason](WORDS[reason][0], { key: WORDS[reason][1] });
export const voiceProblem = (problem: VoiceProblem): ActionError => voiceError(problem);

/** The helper's own codes, as this service words them; one it does not know is a recorder that failed. */
const FROM_HELPER: Readonly<Record<string, VoiceReason>> = {
  "voice.microphone_denied": "microphone_denied",
  "voice.no_microphone": "no_microphone",
  "voice.language_unsupported": "language_unsupported",
  "voice.language_download": "language_download",
  "voice.recognizer": "not_transcribed",
  "voice.empty": "nothing_heard",
};
export const helperError = (code: string | undefined): ActionError => voiceError(FROM_HELPER[code ?? ""] ?? "recorder_failed");

/** What the person has to allow before trying again. */
export const permissionNeeded = (error: ActionError): VoicePermission | undefined => error.code === "voice.microphone_denied" ? "microphone" : undefined;
