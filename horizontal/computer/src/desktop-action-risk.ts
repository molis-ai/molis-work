import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSurfaceAction } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk";
import { isRefused } from "./computer-policy.js";

/**
 * C-08 / Decision 88 Ruling 28 D9 desktop action risk assessment:
 * replaces brittle EN/ZH wordlists with AI risk evaluation over fenced untrusted UI context,
 * failing closed to explicit approval whenever risky, uncertain, malformed, or model-unavailable.
 */
export interface DesktopActionRiskInput {
  readonly action: HostSurfaceAction;
  readonly app: { readonly bundle_id: string; readonly name: string } | null;
  readonly window_title: string;
  readonly control_label?: string;
  readonly control_role?: string;
  readonly focused_field?: string;
}

export interface DesktopActionRiskResult {
  readonly irreversible: boolean;
  readonly why: string;
  /** A kept model reply for the local computer record. The SDK shortens the approval summary. */
  readonly raw_reply?: string;
}

export type DesktopActionRiskAssessor = (
  input: DesktopActionRiskInput,
  options?: { readonly signal?: AbortSignal; readonly beforeDispatch?: () => Promise<void> },
) => Promise<DesktopActionRiskResult>;

/**
 * Deterministic structural pre-classification before invoking AI (zero wordlists):
 * - Purely non-mutating viewport/observation primitives (`wait`, `scroll`, `hover`) are provably reversible.
 * - `app` and `navigate` keep their own dedicated approval/refusal gates; `viewport` is a browser's and never gets here.
 * - `upload` and `download` cross the machine/app file boundary and are unconditionally C-08 irreversible.
 * - Every other action (`pointer`, `menu`, `key`, `drag`, `text`) returns `null` so AI judges it.
 */
export function preAssessDesktopAction(action: HostSurfaceAction): DesktopActionRiskResult | null {
  switch (action.what) {
    case "wait":
    case "scroll":
    case "hover":
    case "viewport":
    case "app":
    case "navigate":
      return { irreversible: false, why: "" };
    case "upload":
    case "download":
      return { irreversible: true, why: readWorkbenchText("workbench.computer.risk.file-transfer") };
    case "pointer":
    case "menu":
    case "key":
    case "drag":
    case "text":
      return null;
  }
}

export function isDesktopRiskWithdrawalError(error: unknown): boolean {
  if (isRefused(error)) return true;
  if (isAbortError(error)) return true;
  if (error instanceof ActionError) {
    return error.code === "actions.forbidden"
      || error.code === "actions.provider_changed"
      || error.code === "agent.review_not_permitted";
  }
  return false;
}
