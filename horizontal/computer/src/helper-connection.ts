import fs from "node:fs";
import os from "node:os";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { NativeHelperConnection, type NativeHelperClosed } from "@molis-ai/molis-work-host-base";
import { computerErrors, defaultSelfPids, helperFailure, markHelper } from "./computer-policy.js";

/**
 * The connection to the macOS computer helper (specs/computer-use D09): the shared connection to a native helper of this product
 * (`NativeHelperConnection`), with what is this helper's own: the systems it runs on, its codes and words, and the process ids it
 * must treat as Molis Work's own windows.
 */
export type HelperPermission = "accessibility" | "screen_recording" | "input_monitoring";

interface HelperPresence {
  readonly locked: boolean;
  readonly screensaver: boolean;
  readonly displays_asleep: boolean;
  readonly on_console: boolean;
  readonly idle_seconds: number;
}

export interface HelperStatus {
  readonly version: string;
  readonly pid: number;
  readonly bundle_id: string;
  readonly permissions: Readonly<Record<HelperPermission, boolean>>;
  readonly presence: HelperPresence;
  readonly watching: boolean;
  /** When the helper last posted an input event, in seconds since 1970 (0 when never). */
  readonly last_synthetic: number;
}

export type HelperEvent =
  | ({ readonly event: "status" } & HelperStatus)
  | { readonly event: "input"; readonly kind: "move" | "click" | "scroll" | "key"; readonly at: number; readonly point: readonly [number, number]; readonly front_pid: number }
  | { readonly event: "front"; readonly pid: number; readonly bundle_id: string }
  | { readonly event: "app_exit"; readonly pid: number; readonly bundle_id: string }
  | { readonly event: "watch_failed" }
  | NativeHelperClosed;

/** Why the helper cannot be used right now, in a code the driver turns into Prologue's `driver-unavailable`. */
type HelperProblem = "computer.unsupported" | "computer.missing" | "computer.start_failed" | "computer.crashed" | "computer.restarting_too_often";

interface HelperConnectionOptions {
  /** The built `Molis Work Computer Helper.app`; null when this install has none. */
  readonly appPath: string | null;
  /** Starts the helper. Defaults to LaunchServices (`open -n -g`); tests start a stand-in that speaks the same lines. */
  readonly launch?: (appPath: string, args: readonly string[]) => void;
  readonly startTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  /** macOS major version check; the helper needs macOS 14. Defaults to this machine's. */
  readonly platform?: { readonly os: NodeJS.Platform; readonly darwinMajor: number };
}

function darwinMajor(): number { return Number(os.release().split(".")[0]) || 0; }

function unsupportedOn(options: HelperConnectionOptions): ActionError | null {
  const platform = options.platform ?? { os: process.platform, darwinMajor: darwinMajor() };
  // Darwin 23 is macOS 14, the first with the screenshot interface the helper uses (D11).
  if (platform.os !== "darwin" || platform.darwinMajor < 23) return computerErrors.unsupported("Computer control requires macOS 14 or newer", { key: "workbench.side-panel-computer.using-computer-needs-mac-os-14-later" });
  if (!options.appPath || !fs.existsSync(options.appPath)) return computerErrors.missing("Computer helper missing", { key: "workbench.computer.error.helper-missing" });
  return null;
}

/** The desktop's own and the Host's process ids, forwarded only in their validated shape (C-07). */
function selfPidEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["MOLIS_WORK_DESKTOP_PID", "MOLIS_WORK_SELF_PIDS"] as const) {
    const raw = process.env[key]?.trim();
    if (raw && /^[0-9,\s;]+$/u.test(raw)) env[key] = raw;
  }
  return env;
}

export class HelperConnection extends NativeHelperConnection<HelperStatus, HelperEvent> {
  constructor(options: HelperConnectionOptions) {
    super({
      ...options, name: "computer",
      unsupported: () => unsupportedOn(options),
      arguments: () => { const pids = defaultSelfPids(); return pids.length ? ["--self-pids", pids.join(",")] : []; },
      environment: selfPidEnvironment,
      failures: {
        closed: () => markHelper(computerErrors.closed("Computer helper closed", { key: "common.error.unavailable" })),
        startTimedOut: () => markHelper(computerErrors.start_failed("Computer helper startup timed out", { key: "workbench.computer.error.helper-start" })),
        restartingTooOften: () => markHelper(computerErrors.restarting_too_often("Computer helper restart limit reached", { key: "workbench.computer.error.helper-restarts" })),
        exitedDuringRequest: () => markHelper(computerErrors.crashed("Computer helper exited during a step", { key: "workbench.computer.error.check-result" })),
        notRunning: () => markHelper(computerErrors.crashed("Computer helper is not running", { key: "common.error.unavailable" })),
        requestTimedOut: () => markHelper(computerErrors.timeout("Computer helper response timed out", { key: "workbench.computer.error.check-result" })),
        refused: ({ code, partial, detail }) => code ? helperFailure(code, "Computer helper request failed", partial, detail)
          : markHelper(computerErrors.failed("Computer helper request failed", { key: "common.error.internal" })),
      },
    });
  }

  /** Asked for in the middle of a round: the driver answers a helper that cannot be used at all like one that failed. */
  override async ensure(asked?: { readonly by_person: true }): Promise<HelperStatus> {
    try { return await super.ensure(asked); } catch (error) { throw error instanceof ActionError ? markHelper(error) : error; }
  }

  override problem(): HelperProblem | null { return super.problem() as HelperProblem | null; }
}
