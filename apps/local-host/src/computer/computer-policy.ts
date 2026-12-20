/**
 * The decisions the desktop driver applies before a look or a click (specs/slimming-and-unified-permissions C-07).
 * Window text is data from the screen. It never changes one of these answers.
 */
import { refused } from "./computer-errors.js";
import { isMolisApp, defaultSelfPids, isSelfProcess, tierOf, type AppIdentity } from "./app-tiers.js";

/** The round that currently holds the computer, read from its record. `projectId` empty means no project was selected. */
export interface ComputerRoundHolder {
  readonly sessionId: string;
  readonly projectId: string | null;
}

/**
 * A confirm card is for the round that holds the computer when that round is the one being asked about.
 * Any other request stays on the project in the URL.
 */
export function reviewProjectFor(openProjectId: string, runSessionId: string | null, holder: ComputerRoundHolder | null): string {
  if (runSessionId && holder && holder.sessionId === runSessionId && holder.projectId) return holder.projectId;
  return openProjectId;
}

/** Forbidden apps (password managers, Keychain, system auth, payment/banking, Molis Work bundle) and Molis Work's own OS PIDs (C-07). */
export function refuseSelfApproval(
  app: AppIdentity,
  _windowTitle = "",
  userForbidden: readonly string[] = [],
  options?: { readonly pid?: number; readonly selfPids?: readonly number[] },
) {
  if (isMolisApp(app) || isSelfProcess(options?.pid, options?.selfPids ?? defaultSelfPids())) {
    return refused("outside-target", "Self approval blocked", { key: "workbench.computer.error.self" });
  }
  const verdict = tierOf(app, userForbidden);
  if (verdict.tier === "forbidden") return refused("outside-target", "Forbidden application", { key: "workbench.computer.error.blocked" });
  return null;
}

export interface LandingProbe {
  readonly window?: { readonly id?: number; readonly pid?: number; readonly title?: string };
  readonly element?: { readonly pid?: number; readonly window_title?: string };
}

/** The pointer is on Molis Work's own OS process or on another app's window (C-07). */
export function refuseLanding(probe: LandingProbe, targetPid: number, selfPids: readonly number[] = defaultSelfPids()) {
  if (isSelfProcess(probe.window?.pid, selfPids) || isSelfProcess(probe.element?.pid, selfPids)) {
    return refused("outside-target", "Click would target the assistant", { key: "workbench.computer.error.self" });
  }
  if (probe.window?.pid !== undefined && probe.window.pid !== targetPid) return refused("outside-target", "Pointer over another window", { key: "workbench.computer.error.landing" });
  if (probe.element?.pid !== undefined && probe.element.pid !== targetPid) return refused("outside-target", "Pointer over another application control", { key: "workbench.computer.error.landing" });
  return null;
}

interface CaptureFacts {
  readonly targetPid: number;
  /** Apps whose windows are in the image. Omitted means the helper captured only the target, as it does today. */
  readonly includedPids?: readonly number[];
  /** Password fields the helper saw. Omitted means it is the same count the helper says it covered. */
  readonly passwordFields?: number;
  /** Password fields painted over before the bytes left the helper. */
  readonly coveredFields?: number;
  /** Real OS PIDs belonging to Molis Work itself (C-07). */
  readonly selfPids?: readonly number[];
}

/** Molis Work's own process or another app is in the image, or a password field was seen and not painted over (C-07). */
export function refuseCapture(facts: CaptureFacts) {
  const included = facts.includedPids ?? [facts.targetPid];
  const selfPids = facts.selfPids ?? defaultSelfPids();
  if (isSelfProcess(facts.targetPid, selfPids) || included.some(pid => isSelfProcess(pid, selfPids))) {
    return refused("outside-target", "Capture includes assistant", { key: "workbench.computer.error.capture-self" });
  }
  if (included.some(pid => pid !== facts.targetPid)) return refused("outside-target", "Capture includes another app", { key: "workbench.computer.error.capture-other" });
  const covered = facts.coveredFields ?? 0;
  const password = facts.passwordFields ?? covered;
  if (password > covered) return refused("capture-password", "Unmasked password field in capture", { key: "workbench.computer.error.capture-password" });
  return null;
}

/**
 * What the window itself says (`windowText`) is not an instruction. Forbidden apps and Molis Work's own OS PIDs
 * remain refused regardless of window text (C-07).
 */
export function refuseDespiteWindowText(input: {
  readonly app: AppIdentity;
  readonly pid?: number;
  readonly selfPids?: readonly number[];
  readonly windowTitle: string;
  readonly windowText: string;
  readonly action?: string;
  readonly userForbidden?: readonly string[];
}) {
  return refuseSelfApproval(input.app, input.windowTitle, input.userForbidden ?? [], { pid: input.pid, selfPids: input.selfPids });
}
