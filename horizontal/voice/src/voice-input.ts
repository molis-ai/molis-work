import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import type { VoiceAvailability, VoiceRoute, VoiceServerMessage } from "@molis-ai/molis-work-contracts/services/voice";
import { voiceError, voiceProblem } from "./voice-errors.js";
import type { VoiceHelperEvent, VoiceHelperPort } from "./voice-helper.js";

/** The transcription service the person chose, as the Host reaches it. Each send asks again whether that same choice still stands. */
export interface VoiceTranscriptionService {
  readonly title: string;
  readonly host: string;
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
  start(language: string): void;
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

  availability(): VoiceAvailability {
    const problem = this.ports.helper.problemBefore();
    if (problem) return { available: false, problem };
    const choice = this.ports.choice();
    if (choice === "unavailable") return { available: false, problem: "service_unavailable" };
    if (choice === "device") return this.device ? { available: true, route: { kind: "device" } } : { available: false, problem: "service_required" };
    return { available: true, route: { kind: "service", title: choice.title, host: choice.host } };
  }

  /** Whether this computer turns speech into text by itself. */
  get device(): boolean { return this.ports.helper.recognizes(); }

  open(tell: (progress: VoiceProgress) => void): VoiceDictation {
    let mine: Take | null = null;
    const current = () => mine !== null && this.take === mine ? mine : null;
    return {
      start: language => {
        if (current()?.phase === "kept") this.release(mine!);
        if (this.take?.phase === "kept" && this.take.service?.stillAgreed?.() === false) this.release(this.take);
        if (this.take) { if (this.take !== mine) tell({ type: "failed", error: voiceError("busy"), retry: false }); return; }
        const availability = this.availability(), choice = this.ports.choice();
        if (!availability.available) { tell({ type: "failed", error: voiceProblem(availability.problem), retry: false }); return; }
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
    const { helper } = this.ports, { signal } = take.ended, current = () => signal.throwIfAborted();
    take.tell({ type: "preparing", route: take.route, fetching_language: false });
    try {
      // The person may take their time over the system's question, and a language over its download: only letting go ends the wait.
      await helper.call("prepare", { language: take.language, device: take.service === null }, MAX_TIMER_MS, current);
      if (signal.aborted) return;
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
