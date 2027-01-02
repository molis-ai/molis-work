import { ActionError, type ActionErrorText, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  isHostSurfaceRefusal,
  type HostSurfaceExpectedTarget,
  type HostSurfaceRefusal,
  type HostSurfaceRefusalError,
} from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hostProcess, readWorkbenchText } from "@molis-ai/molis-work-host-base";

// ── Computer errors & refusals (repository-anti-corruption W3-02) ────────────

export const computerErrors = defineErrorCodes("computer", {
  invalid: "invalid",
  file_exists: "conflict",
  not_found: "not_found",
  closed: "unavailable",
  unsupported: "unavailable",
  missing: "unavailable",
  start_failed: "unavailable",
  crashed: "unavailable",
  restarting_too_often: "unavailable",
  timeout: "timeout",
  failed: "internal",
  driver_unavailable: "unavailable",
  person_present: "cancelled",
  screen_locked: "unavailable",
  outside_target: "forbidden",
  capture_password: "forbidden",
}, { timeout: "check_result" });

const REFUSAL = {
  "driver-unavailable": computerErrors.driver_unavailable,
  "person-present": computerErrors.person_present,
  "screen-locked": computerErrors.screen_locked,
  "outside-target": computerErrors.outside_target,
  "capture-password": computerErrors.capture_password,
} as const;

/** A desktop refusal: an owned error plus the reason Prologue reads. */
export function refused(refusal: HostSurfaceRefusal, message: string, text: ActionErrorText, partial = false): HostSurfaceRefusalError & ActionError {
  return Object.assign(REFUSAL[refusal](message, text), { refusal, partial });
}

export const isRefused = isHostSurfaceRefusal;

/** Marks an error as coming from the helper connection, including a wire code the helper process chose. */
export function markHelper(error: ActionError): ActionError {
  error.name = "HelperError";
  return error;
}

/** A failure whose code arrived from the helper process, not from this owner's table. */
export function helperFailure(
  code: string,
  message: string,
  partial?: boolean,
  detail?: Readonly<Record<string, unknown>>,
): ActionError & { readonly partial?: boolean; readonly detail?: Readonly<Record<string, unknown>> } {
  return Object.assign(
    markHelper(new ActionError(code, message, { kind: "unavailable", text_key: "common.error.unavailable" })),
    typeof partial === "boolean" ? { partial } : {},
    detail ? { detail } : {},
  );
}

export function isHelperFailure(error: unknown): error is ActionError & { readonly partial?: boolean; readonly detail?: Readonly<Record<string, unknown>> } {
  return error instanceof ActionError && error.name === "HelperError";
}

// ── App tiers & self-process isolation (C-07) ────────────────────────────────

export type AppTier = "forbidden" | "ask";

export interface AppIdentity { readonly bundle_id: string; readonly name: string }

export interface AppTierVerdict { readonly tier: AppTier; readonly reason: string; readonly built_in: boolean }

function parsePidList(raw: string | undefined): number[] {
  if (!raw) return [];
  return raw.split(/[\s,;]+/u).map(part => Number(part.trim())).filter(pid => Number.isInteger(pid) && pid > 0);
}

/** Real OS PIDs belonging to Molis Work itself (this Host process plus any Desktop shell PIDs passed via environment). */
export function defaultSelfPids(): readonly number[] {
  return [...new Set([
    process.pid,
    ...parsePidList(process.env.MOLIS_WORK_DESKTOP_PID),
    ...parsePidList(process.env.MOLIS_WORK_SELF_PIDS),
  ])];
}

/** Whether `pid` is one of Molis Work's own OS processes (C-07 real OS PID self-window isolation). */
export function isSelfProcess(pid: number | undefined, selfPids: readonly number[] = defaultSelfPids()): boolean {
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && selfPids.includes(pid);
}

/**
 * Whether `app` is Molis Work's own desktop application or helper by bundle ID: the Assistant must never reach its own approval
 * cards. The identifier is the running application's, provided by the Host (`hostProcess()`).
 */
export function isMolisApp(app: AppIdentity): boolean {
  const identifier = hostProcess().applicationIdentifier;
  return app.bundle_id === identifier || app.bundle_id.startsWith(`${identifier}.`);
}

const FORBIDDEN_IDS: Readonly<Record<string, string>> = {
  "com.apple.systempreferences": "workbench.computer.app-category.system-settings",
  "com.apple.SystemSettings": "workbench.computer.app-category.system-settings",
  "com.apple.keychainaccess": "workbench.computer.app-category.keychain",
  "com.apple.Passwords": "workbench.computer.app-category.passwords",
  "com.apple.SecurityAgent": "workbench.computer.app-category.security-dialog",
  "com.apple.loginwindow": "workbench.computer.app-category.login-window",
  "com.apple.notificationcenterui": "workbench.computer.app-category.notification-center",
  "com.1password.1password": "workbench.computer.app-category.password-manager",
  "com.agilebits.onepassword7": "workbench.computer.app-category.password-manager",
  "com.agilebits.onepassword-osx": "workbench.computer.app-category.password-manager",
  "com.agilebits.onepassword4": "workbench.computer.app-category.password-manager",
  "com.bitwarden.desktop": "workbench.computer.app-category.password-manager",
  "com.8bit.bitwarden": "workbench.computer.app-category.password-manager",
  "com.lastpass.LastPass": "workbench.computer.app-category.password-manager",
  "com.dashlane.dashlanephonefinal": "workbench.computer.app-category.password-manager",
  "org.keepassxc.keepassxc": "workbench.computer.app-category.password-manager",
  "com.keepassium.ios": "workbench.computer.app-category.password-manager",
  "in.sinew.Enpass-Desktop": "workbench.computer.app-category.password-manager",
  "com.callpod.keepermac": "workbench.computer.app-category.password-manager",
  "com.nordpass.macos.nordpass": "workbench.computer.app-category.password-manager",
  "me.proton.pass.electron": "workbench.computer.app-category.password-manager",
  "com.siber.roboform": "workbench.computer.app-category.password-manager",
  "com.markmcguill.strongbox.mac": "workbench.computer.app-category.password-manager",
  "com.alipay.iphoneclient": "workbench.computer.app-category.payment-app",
  "com.paypal.PPClient": "workbench.computer.app-category.payment-app",
  "com.cmbchina.MPBBank": "workbench.computer.app-category.banking-app",
  "com.icbc.iphoneclient": "workbench.computer.app-category.banking-app",
  "com.ccb.CCBMobileBank": "workbench.computer.app-category.banking-app",
  "com.abchina.ebank": "workbench.computer.app-category.banking-app",
  "com.boc.BOCMBCI": "workbench.computer.app-category.banking-app",
  "com.unionpay.chsp": "workbench.computer.app-category.payment-app",
};

// 词表：守 C-07（决定 90）；命中只会让助理不看不动，从不据此放行；含简体、繁体和日文写法；精确的应用 ID 见 FORBIDDEN_IDS。
const FORBIDDEN_NAME = /password|密码|1password|bitwarden|keepass|lastpass|dashlane|enpass|keeper|nordpass|proton pass|roboform|strongbox|keychain|钥匙串|\bbank\b|银行|\bpay\b|支付|钱包|wallet|alipay|paypal|unionpay|云闪付|证券|securities|broker|股票|基金|信用卡|robinhood|coinbase|binance|crypto|ledger live|trezor|富途|futu|老虎证券|雪球|同花顺|东方财富|銀行|証券|證券|密碼|パスワード|キーチェーン|鑰匙圈|錢包|ウォレット|クレジット|決済|paypay|雲閃付|暗号資産|coincheck|bitflyer|ビットフライヤー/iu;
const FORBIDDEN_ID = /bank|alipay|paypal|paypay|wallet|unionpay|securities|password|keychain/iu;

/** The tier of one app. `userForbidden` are bundle ids the person added; they can only make an app forbidden. */
export function tierOf(app: AppIdentity, userForbidden: readonly string[] = []): AppTierVerdict {
  const id = app.bundle_id;
  if (isMolisApp(app)) {
    return { tier: "forbidden", reason: readWorkbenchText("workbench.computer.tier.self"), built_in: true };
  }
  const named = FORBIDDEN_IDS[id];
  if (named) return { tier: "forbidden", reason: readWorkbenchText("workbench.computer.tier.forbidden-named", undefined, textArgs({ category: readWorkbenchText(named) })), built_in: true };
  if (FORBIDDEN_ID.test(id) || FORBIDDEN_NAME.test(app.name)) {
    return { tier: "forbidden", reason: readWorkbenchText("workbench.computer.tier.forbidden-sensitive"), built_in: true };
  }
  if (userForbidden.includes(id)) return { tier: "forbidden", reason: readWorkbenchText("workbench.computer.tier.forbidden-user"), built_in: false };
  return { tier: "ask", reason: readWorkbenchText("workbench.computer.tier.ask"), built_in: true };
}

// ── Window target identity ───────────────────────────────────────────────────

type Frame = readonly [number, number, number, number];

/** Facts emitted by the helper for one observed window. No titles, document paths or field values are needed on the wire. */
export interface ComputerWindowTarget {
  readonly bundle_id: string;
  readonly pid: number;
  readonly launch_time: number;
  readonly window_id: number;
  readonly frame: Frame;
  readonly title_hash: string;
  readonly document_hash?: string;
  readonly focus?: string;
}

export const NO_APP_SCOPE = "desktop:no-app";

function frameOf(value: unknown): value is Frame {
  return Array.isArray(value) && value.length === 4 && value.every(part => typeof part === "number" && Number.isFinite(part))
    && value[2] > 0 && value[3] > 0;
}

export function computerWindowTarget(value: unknown): ComputerWindowTarget {
  if (typeof value === "object" && value !== null && "bundle_id" in value && "pid" in value && "launch_time" in value
    && "window_id" in value && "frame" in value && typeof value.bundle_id === "string" && value.bundle_id
    && typeof value.pid === "number" && Number.isSafeInteger(value.pid) && value.pid > 0
    && typeof value.launch_time === "number" && Number.isFinite(value.launch_time) && value.launch_time > 0
    && typeof value.window_id === "number" && Number.isSafeInteger(value.window_id) && value.window_id > 0 && frameOf(value.frame)
    && "title_hash" in value && typeof value.title_hash === "string" && value.title_hash.length > 0
    && (!("document_hash" in value) || typeof value.document_hash === "string" && value.document_hash.length > 0)
    && (!("focus" in value) || typeof value.focus === "string" && value.focus.length > 0)) {
    return { bundle_id: value.bundle_id, pid: value.pid, launch_time: value.launch_time, window_id: value.window_id,
      frame: value.frame, title_hash: value.title_hash,
      ...("document_hash" in value && typeof value.document_hash === "string" ? { document_hash: value.document_hash } : {}),
      ...("focus" in value && typeof value.focus === "string" ? { focus: value.focus } : {}) };
  }
  throw refused("outside-target", "Target window changed", { key: "workbench.computer.error.window-changed" });
}

export function sameComputerWindow(original: ComputerWindowTarget, current: ComputerWindowTarget): boolean {
  return original.pid === current.pid && original.launch_time === current.launch_time
    && original.bundle_id === current.bundle_id && original.window_id === current.window_id
    && original.document_hash === current.document_hash;
}

export function expectedComputerWindow(expected: HostSurfaceExpectedTarget, takeovers: number): ComputerWindowTarget | null {
  let parsed: unknown;
  try { parsed = JSON.parse(expected.identity); }
  catch { throw refused("outside-target", "Target window changed", { key: "workbench.computer.error.window-changed" }); }
  if (!Array.isArray(parsed) || parsed[1] !== takeovers) throw refused("outside-target", "Desktop observation expired", { key: "workbench.computer.error.observation-expired" });
  if (expected.scope === NO_APP_SCOPE && parsed[0] === null) return null;
  const window = computerWindowTarget(parsed[0]);
  if (window.bundle_id !== expected.scope) throw refused("outside-target", "Target application changed", { key: "workbench.computer.error.app-changed" });
  return window;
}

// ── Desktop driver policy decisions (C-07) ───────────────────────────────────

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
  readonly includedPids?: readonly number[];
  readonly passwordFields?: number;
  readonly coveredFields?: number;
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

/** What the window itself says (`windowText`) is not an instruction. Forbidden apps and Molis Work's own OS PIDs remain refused regardless of window text (C-07). */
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
