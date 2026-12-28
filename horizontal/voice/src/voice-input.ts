import fs from "node:fs";
import os from "node:os";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { sameVoiceChoice, type VoiceAvailability, type VoiceProblem, type VoiceRoute, type VoiceSelection, type VoiceServerMessage, type VoiceServiceChoice, type VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";
import { NativeHelperConnection, type NativeHelperClosed } from "@molis-ai/molis-work-host-base";

/** What voice input refuses or fails with. The words are the platform's (`workbench.voice.error.*`). */
export const voiceErrors = defineErrorCodes("voice", {
  unsupported: "unavailable",
  missing: "unavailable",
  service_required: "unavailable",
  service_unavailable: "unavailable",
  choice_changed: "conflict",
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
  unsupported: ["Recording requires macOS 14 or newer", "common.voice.problem-unsupported"],
  missing: ["Voice helper missing", "common.voice.problem-missing"],
  service_required: ["This macOS cannot turn speech into text by itself and no service is chosen", "common.voice.problem-service-required"],
  service_unavailable: ["The chosen transcription service cannot be used", "common.voice.problem-service-unavailable"],
  choice_changed: ["The transcription choice changed before recording began", "common.voice.choice-changed"],
  busy: ["Another input is being dictated into", "workbench.voice.error.busy"],
  microphone_denied: ["The microphone is not allowed", "workbench.voice.error.microphone_denied"],
  no_microphone: ["No microphone could be started", "workbench.voice.error.no_microphone"],
  language_unsupported: ["This language has no recognizer on this computer", "workbench.voice.error.language_unsupported"],
  language_download: ["The language could not be fetched", "workbench.voice.error.language_download"],
  recorder_failed: ["The voice helper stopped or could not be started", "workbench.voice.error.recorder_failed"],
  nothing_heard: ["No speech was heard", "workbench.voice.error.nothing_heard"],
  not_transcribed: ["The recording was not turned into text", "workbench.voice.error.not_transcribed"],
};

const voiceError = (reason: VoiceReason): ActionError => voiceErrors[reason](WORDS[reason][0], { key: WORDS[reason][1] });
const voiceProblem = (problem: VoiceProblem): ActionError => voiceError(problem);

/** The helper's own codes, as this service words them; one it does not know is a recorder that failed. */
const FROM_HELPER: Readonly<Record<string, VoiceReason>> = {
  "voice.microphone_denied": "microphone_denied",
  "voice.no_microphone": "no_microphone",
  "voice.language_unsupported": "language_unsupported",
  "voice.language_download": "language_download",
  "voice.recognizer": "not_transcribed",
  "voice.empty": "nothing_heard",
};
const helperError = (code: string | undefined): ActionError => voiceError(FROM_HELPER[code ?? ""] ?? "recorder_failed");

export interface VoiceHelperStatus {
  readonly version: string;
  readonly pid: number;
  /** Whether macOS turns speech into text by itself here. */
  readonly device_recognition: boolean;
}

export type VoiceHelperEvent =
  /** While it records: how long, how loud (0 to 1), and how many bytes a compressed recording has. */
  | { readonly event: "level"; readonly seconds: number; readonly level: number; readonly bytes: number }
  | { readonly event: "fetching_language" }
  /** The microphone went away; what was recorded until then is kept. */
  | { readonly event: "interrupted" }
  | NativeHelperClosed;

interface VoiceHelperOptions {
  /** The built `Molis Work Voice Helper.app`; null when this install has none. */
  readonly appPath: string | null;
  /** Starts the helper. Defaults to LaunchServices; tests start a stand-in that speaks the same lines. */
  readonly launch?: (appPath: string, args: readonly string[]) => void;
  readonly platform?: { readonly os: NodeJS.Platform; readonly darwinMajor: number };
}

/** Darwin 23 is macOS 14, the oldest the helper is built for; Darwin 25 is macOS 26, the first whose recognizer has no length limit. */
const RECORDS_FROM = 23, RECOGNIZES_FROM = 25;

/** What the voice service needs of the helper. */
export type VoiceHelperPort = Pick<VoiceHelperConnection, "problemBefore" | "recognizes" | "ready" | "call" | "on">;

/** The connection to the macOS voice helper (`apps/local-host/native/voice`), the only process that opens the microphone. */
export class VoiceHelperConnection extends NativeHelperConnection<VoiceHelperStatus, VoiceHelperEvent> {
  private readonly install: VoiceHelperOptions;

  constructor(options: VoiceHelperOptions) {
    super({
      ...options, name: "voice",
      unsupported: () => { const problem = this.problemBefore(); return problem && voiceProblem(problem); },
      failures: {
        closed: () => voiceError("recorder_failed"), startTimedOut: () => voiceError("recorder_failed"),
        exitedDuringRequest: () => voiceError("recorder_failed"), notRunning: () => voiceError("recorder_failed"), requestTimedOut: () => voiceError("recorder_failed"),
        refused: ({ code }) => helperError(code),
      },
    });
    this.install = options;
  }

  private platform() { return this.install.platform ?? { os: process.platform, darwinMajor: Number(os.release().split(".")[0]) || 0 }; }

  /** What keeps this install from recording at all, known without starting anything. */
  problemBefore(): Extract<VoiceProblem, "unsupported" | "missing"> | null {
    const { os: system, darwinMajor } = this.platform();
    if (system !== "darwin" || darwinMajor < RECORDS_FROM) return "unsupported";
    return this.install.appPath && fs.existsSync(this.install.appPath) ? null : "missing";
  }

  /** Whether this computer turns speech into text by itself: what the helper said once it ran, and what the system's version says before. */
  recognizes(): boolean { return this.status()?.device_recognition ?? (this.platform().os === "darwin" && this.platform().darwinMajor >= RECOGNIZES_FROM); }
}

/** The transcription service the person chose, as the Host reaches it. Each send asks again whether that same choice still stands. */
export interface VoiceTranscriptionService {
  readonly choice: VoiceServiceChoice;
  /** The largest recording one request can carry. */
  readonly max_bytes: number;
  /** Whether the agreement this recording was made under still stands. */
  stillAgreed?(): boolean;
  transcribe(recording: Uint8Array, language: string, signal: AbortSignal): Promise<string>;
}
/** `unavailable`: a service was chosen and cannot be used now. It is said, never replaced by this computer or by another service. */
export type VoiceChoice = "device" | "unavailable" | VoiceTranscriptionService;

/** What a dictation tells its page; the connection adds the words of a failure. */
export type VoiceProgress = Exclude<VoiceServerMessage, { type: "ready" | "failed" }> | { readonly type: "failed"; readonly error: ActionError; readonly retry: boolean };

/** One page's hold on voice input, for as long as its connection lives. */
export interface VoiceDictation {
  /** The destination offered when this page connection was authenticated. */
  start(language: string, offered: VoiceSelection): void;
  finish(): void;
  /** Turns the kept recording into text once more. */
  retry(): void;
  /** Lets the recording go, whatever is under way. */
  cancel(): void;
  openSettings(): void;
}

/** The recording comes over in pieces of this size. */
const PIECE_BYTES = 512 * 1024;
/** A service's limit is said this long before it is reached. */
const WARN_SECONDS = 60;
/** The file around the sound (its index grows with the length) stays inside what the service takes. */
const FILE_SHARE = 0.97;

type Take = {
  readonly route: VoiceRoute; readonly service: VoiceTranscriptionService | null; readonly language: string;
  /** Ends whatever is waited for: the person let go, or the page went. */
  readonly ended: AbortController;
  phase: "preparing" | "recording" | "transcribing" | "kept";
  /** The microphone went away before the helper's answer that it had started. */
  interrupted?: true;
  readonly tell: (progress: VoiceProgress) => void;
};

/**
 * Voice input of one Home. There is one microphone, so one dictation at a time; another input asking meanwhile is told so. A take is
 * its recording: it lives in the helper's memory until its words arrived, the person let go of it, or its page went away.
 */
export class VoiceInput {
  private take: Take | null = null;
  private readonly off: () => void;

  constructor(private readonly ports: { readonly helper: VoiceHelperPort; readonly choice: () => VoiceChoice }) {
    this.off = ports.helper.on(event => this.heard(event));
  }

  /** Public snapshot for both the settings page and the authenticated connection. */
  selection(): Pick<VoiceSettings, keyof VoiceSelection | "service_unavailable"> {
    const choice = this.ports.choice();
    return { availability: this.available(choice), chosen: typeof choice === "object" ? choice.choice : null, service_unavailable: choice === "unavailable" };
  }

  availability(): VoiceAvailability {
    return this.available();
  }

  private available(selected?: VoiceChoice): VoiceAvailability {
    const problem = this.ports.helper.problemBefore();
    if (problem) return { available: false, problem };
    const choice = selected ?? this.ports.choice();
    if (choice === "unavailable") return { available: false, problem: "service_unavailable" };
    if (choice === "device") return this.device ? { available: true, route: { kind: "device" } } : { available: false, problem: "service_required" };
    return { available: true, route: { kind: "service", title: choice.choice.title, host: new URL(choice.choice.origin).host } };
  }

  /** Whether this computer turns speech into text by itself. */
  get device(): boolean { return this.ports.helper.recognizes(); }

  open(tell: (progress: VoiceProgress) => void): VoiceDictation {
    let mine: Take | null = null;
    const current = () => mine !== null && this.take === mine ? mine : null;
    return {
      start: (language, offered) => {
        if (current()?.phase === "kept") this.release(mine!);
        if (this.take?.phase === "kept" && this.take.service?.stillAgreed?.() === false) this.release(this.take);
        if (this.take) { if (this.take !== mine) tell({ type: "failed", error: voiceError("busy"), retry: false }); return; }
        const choice = this.ports.choice(), availability = this.available(choice);
        if (!availability.available) { tell({ type: "failed", error: voiceProblem(availability.problem), retry: false }); return; }
        if (!offered.availability.available || !sameVoiceChoice(offered.chosen, typeof choice === "object" ? choice.choice : null)) {
          tell({ type: "failed", error: voiceError("choice_changed"), retry: false });
          return;
        }
        mine = this.take = { route: availability.route, service: typeof choice === "object" ? choice : null, language, ended: new AbortController(), phase: "preparing", tell };
        void this.record(mine);
      },
      finish: () => { const take = current(); if (take?.phase === "recording") void this.transcribe(take); },
      retry: () => { const take = current(); if (take?.phase === "kept") void this.transcribe(take); },
      cancel: () => { const take = current(); if (take) this.release(take); },
      openSettings: () => { void this.ports.helper.call("open_settings").catch(() => undefined); },
    };
  }

  close(): void { if (this.take) this.release(this.take); this.off(); }

  private async record(take: Take): Promise<void> {
    const { helper } = this.ports, { signal } = take.ended;
    // A language download or the OS prompt can outlive the choice shown to the person.
    const current = () => {
      signal.throwIfAborted();
      const choice = this.ports.choice();
      if (choice === "unavailable" || !sameVoiceChoice(take.service?.choice ?? null, typeof choice === "object" ? choice.choice : null)
        || take.service?.stillAgreed?.() === false) throw voiceError("choice_changed");
    };
    take.tell({ type: "preparing", route: take.route, fetching_language: false });
    try {
      // The person may take their time over the system's question, and a language over its download: only letting go ends the wait.
      await helper.call("prepare", { language: take.language, device: take.service === null }, MAX_TIMER_MS, current);
      current();
      await helper.call("start", { compressed: take.service !== null }, undefined, current);
      if (signal.aborted) return;
      take.phase = "recording";
      take.tell({ type: "recording", route: take.route, seconds: 0, level: 0 });
      if (take.interrupted) void this.transcribe(take);
    } catch (error) { this.failed(take, error, false); }
  }

  private async transcribe(take: Take): Promise<void> {
    const { helper } = this.ports, { signal } = take.ended, current = () => signal.throwIfAborted();
    take.phase = "transcribing";
    take.tell({ type: "transcribing", route: take.route });
    try {
      await helper.call("stop", {}, undefined, current);
      signal.throwIfAborted();
      const text = take.service
        ? await take.service.transcribe(await this.recording(signal), take.language, signal)
        : (await helper.call<{ text: string }>("recognize", { language: take.language }, MAX_TIMER_MS, current)).text;
      if (signal.aborted) return;
      if (!text.trim()) { this.failed(take, voiceError("nothing_heard"), false); return; }
      this.release(take);
      take.tell({ type: "text", text: text.trim() });
    } catch (error) { this.failed(take, error, true); }
  }

  private async recording(signal: AbortSignal): Promise<Uint8Array> {
    const current = () => signal.throwIfAborted(), pieces: Buffer[] = [];
    for (let offset = 0, total = Infinity; offset < total;) {
      const piece = await this.ports.helper.call<{ total: number; bytes: string }>("read", { offset, length: PIECE_BYTES }, undefined, current);
      signal.throwIfAborted();
      const bytes = Buffer.from(piece.bytes, "base64");
      if (!bytes.length) throw voiceError("nothing_heard");
      pieces.push(bytes); offset += bytes.length; total = piece.total;
    }
    return Buffer.concat(pieces);
  }

  private heard(event: VoiceHelperEvent): void {
    const take = this.take;
    if (!take) return;
    if (event.event === "closed") return this.failed(take, voiceError("recorder_failed"), false);
    if (event.event === "fetching_language" && take.phase === "preparing") return take.tell({ type: "preparing", route: take.route, fetching_language: true });
    if (event.event === "interrupted" && take.phase === "preparing") take.interrupted = true;
    if (take.phase !== "recording") return;
    if (event.event === "interrupted") return void this.transcribe(take);
    if (event.event !== "level") return;
    const left = take.service && event.bytes ? Math.floor((take.service.max_bytes * FILE_SHARE - event.bytes) / (event.bytes / event.seconds)) : Infinity;
    if (left <= 0) return void this.transcribe(take);
    take.tell({ type: "recording", route: take.route, seconds: event.seconds, level: event.level, ...(left <= WARN_SECONDS ? { seconds_left: left } : {}) });
  }

  /** `kept`: the recording is there and can be tried again. Nothing is said to a page that already let go. */
  private failed(take: Take, error: unknown, kept: boolean): void {
    if (take.ended.signal.aborted || this.take !== take) return;
    const known = error instanceof ActionError ? error : voiceError("not_transcribed");
    const unavailable = known.code === "voice.service_unavailable" && !(take.service?.stillAgreed?.() ?? false);
    const retry = kept && known.code !== "voice.nothing_heard" && known.code !== "voice.recorder_failed" && !unavailable;
    if (retry) take.phase = "kept"; else this.release(take);
    take.tell({ type: "failed", error: known, retry });
  }

  private release(take: Take): void {
    take.ended.abort();
    if (this.take !== take) return;
    this.take = null;
    // The helper does what it is asked in order, so this also ends a microphone that is only opening. One that is gone, or never came,
    // holds no recording: it is not started to be told so.
    if (this.ports.helper.ready) void this.ports.helper.call("discard").catch(() => undefined);
  }
}
