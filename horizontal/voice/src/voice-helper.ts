import fs from "node:fs";
import os from "node:os";
import { NativeHelperConnection, type NativeHelperClosed } from "@molis-ai/molis-work-host-base";
import type { VoiceProblem } from "@molis-ai/molis-work-contracts/services/voice";
import { helperError, voiceError, voiceProblem } from "./voice-errors.js";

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
        closed: () => voiceError("recorder_failed"), startTimedOut: () => voiceError("recorder_failed"), restartingTooOften: () => voiceError("recorder_failed"),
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
