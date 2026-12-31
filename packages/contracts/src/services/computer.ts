/**
 * AI's use of the person's Mac (specs/computer-use), as the side panel's 「电脑」 tab sees it. One computer per
 * Home: one work at a time may use it, and the person can pause, stop, take over and hand back at any time. The tab
 * hears state and the target app's pictures over one socket at `COMPUTER_SOCKET_PATH`, authenticated like the browser's.
 *
 * Binary socket messages are pictures (PNG) of the app AI is looking at — only that app's window (captures showing
 * another process or an uncovered password field are refused before leaving the helper); everything else is JSON.
 */
export const COMPUTER_SOCKET_PATH = "/computer";

export type ComputerPermission = "accessibility" | "screen_recording" | "input_monitoring";

/** unsupported: not macOS 14+; missing: this install has no helper; stopped: not started yet (it starts on first use). */
export type ComputerHelperState = "unsupported" | "missing" | "stopped" | "ready" | "crashed";

/**
 * idle: nobody's work holds the computer. assistant: a round holds it. paused: the person paused it or touched the mouse
 * and keyboard. taken-over: the person took it over. In the last two every look and action is refused until hand-back.
 */
export type ComputerControlMode = "idle" | "assistant" | "paused" | "taken-over";

export type ComputerAppTier = "forbidden" | "look-and-click" | "ask";

export interface ComputerActivity {
  readonly unchanged_repeats?: number;
  /** What AI is doing, in the person's words (「在「备忘录」点击「新建」」). */
  readonly summary: string;
  /** Where in the target app's window, in points from its top-left corner, for the pointer marker. */
  readonly point: { readonly x: number; readonly y: number } | null;
  readonly at: string;
  readonly app: string | null;
}

export interface ComputerAppView {
  readonly bundle_id: string;
  readonly name: string;
  readonly tier: ComputerAppTier;
  readonly reason: string;
}

export interface ComputerState {
  /** The person's master switch: off until they turn it on in settings. */
  readonly enabled: boolean;
  readonly helper: {
    readonly state: ComputerHelperState;
    readonly problem: { readonly code: string; readonly message: string } | null;
    readonly version: string | null;
  };
  /** The helper's system permissions; null before it ever started. */
  readonly permissions: Readonly<Record<ComputerPermission, boolean>> | null;
  readonly presence: { readonly locked: boolean; readonly away: boolean; readonly reason: string | null };
  readonly control: {
    readonly mode: ComputerControlMode;
    /** The session whose round holds the computer (the Assistant's, Coding's, a workflow's or another plugin's); null when none. */
    readonly session_id: string | null;
    /** The plugin whose AI it is, where that is known. */
    readonly plugin_id?: string;
    readonly paused_reason: "person-input" | "person" | null;
    readonly activity: ComputerActivity | null;
    /** The person has the computer, and a round goes on once they hand it back. */
    readonly awaited?: true;
  };
  /** The app AI is looking at; null before it chose one. */
  readonly target: ComputerAppView | null;
  /** Ordinary desktop apps permanently allowed by the person in UnifiedPermissionService (Decision 70). */
  readonly allowed_apps: readonly string[];
  /** The record of the round using the computer. */
  readonly record_id: string | null;
  /** The rounds that wait for the computer, the next one first. */
  readonly queue: readonly ComputerWaiting[];
}

/** A round that waits for the computer. The person can let it go first, or have it do without (`computer.control.set`). */
export interface ComputerWaiting {
  readonly id: string;
  readonly session_id: string;
  /** The plugin whose AI it is, where that is known. */
  readonly plugin_id?: string;
  /** What its conversation is called, once the Host has read it. */
  readonly title?: string;
}

export type ComputerClientMessage =
  | { readonly type: "auth"; readonly token: string }
  | { readonly type: "watch" }
  | { readonly type: "visible"; readonly visible: boolean }
  | { readonly type: "pause" }
  | { readonly type: "takeover" }
  | { readonly type: "handback" };

export type ComputerServerMessage =
  | { readonly type: "ready" }
  | { readonly type: "state"; readonly state: ComputerState }
  /** A refusal: `message` is the sentence in the reader's language, read from the dictionary words `text_key` names (decision 97). */
  | { readonly type: "error"; readonly code: string; readonly text_key: string; readonly message: string };
