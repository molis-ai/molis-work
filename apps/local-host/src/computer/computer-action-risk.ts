import { randomBytes } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, instructed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { HostSurfaceAction } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import type { PrologueStructuredRequest } from "@molis-ai/molis-work-service-agent-host";
import { resolveModelPrompt } from "../agent-definitions/instructions.js";
import { COMPUTER_ACTION_RISK } from "../agent-definitions/system-prompts.js";
import { hostTextGeneration, type HostTextGeneration, type HostTextRequestOptions } from "../host-complete-text.js";
import { isRefused } from "./computer-errors.js";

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
}

export type DesktopActionRiskAssessor = (
  input: DesktopActionRiskInput,
  options?: { readonly signal?: AbortSignal; readonly beforeDispatch?: () => Promise<void> },
) => Promise<DesktopActionRiskResult>;

const RISK_VERDICT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["reversible", "irreversible", "uncertain"] },
    reason: { type: "string", minLength: 1 },
  },
  required: ["verdict", "reason"],
} satisfies NonNullable<PrologueStructuredRequest["schema"]>;

const FAIL_CLOSED_UNAVAILABLE = "未配置可用风险评估模型，按不可撤回处理并请用户确认";
const FAIL_CLOSED_MALFORMED = "无法确认这一步是否存在风险，按不可撤回处理并请用户确认";
const FAIL_CLOSED_ERROR = "风险评估未能完成，按不可撤回处理并请用户确认";

/**
 * Deterministic structural pre-classification before invoking AI (zero wordlists):
 * - Purely non-mutating viewport/observation primitives (`wait`, `scroll`, `hover`) are provably reversible.
 * - `app` and `navigate` keep their own dedicated approval/refusal gates.
 * - `upload` and `download` cross the machine/app file boundary and are unconditionally C-08 irreversible.
 * - Every other action (`pointer`, `menu`, `key`, `drag`, `text`) returns `null` so AI judges it.
 */
export function preAssessDesktopAction(action: HostSurfaceAction): DesktopActionRiskResult | null {
  switch (action.what) {
    case "wait":
    case "scroll":
    case "hover":
    case "app":
    case "navigate":
      return { irreversible: false, why: "" };
    case "upload":
    case "download":
      return { irreversible: true, why: "交出或取出文件算对外发送" };
    case "pointer":
    case "menu":
    case "key":
    case "drag":
    case "text":
      return null;
  }
}

/** Fail-closed parser for the AI risk verdict: only an explicit `"reversible"` verdict with a non-empty reason clears the risk gate. */
export function parseDesktopActionRiskVerdict(raw: unknown): DesktopActionRiskResult {
  let candidate: unknown = raw;
  if (typeof candidate === "string") {
    const trimmed = candidate.trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "").trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
      return { irreversible: true, why: FAIL_CLOSED_MALFORMED };
    }
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return { irreversible: true, why: FAIL_CLOSED_MALFORMED };
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { irreversible: true, why: FAIL_CLOSED_MALFORMED };
  }
  const record = candidate as Record<string, unknown>;
  const verdict = record.verdict;
  const reason = typeof record.reason === "string" ? record.reason.trim() : "";
  if (!reason) return { irreversible: true, why: FAIL_CLOSED_MALFORMED };
  if (verdict === "reversible") return { irreversible: false, why: "" };
  if (verdict === "irreversible" || verdict === "uncertain") {
    return { irreversible: true, why: reason.slice(0, 240) };
  }
  return { irreversible: true, why: FAIL_CLOSED_MALFORMED };
}

function summarizeActionForModel(input: DesktopActionRiskInput): Record<string, unknown> {
  const { action } = input;
  const base: Record<string, unknown> = {
    action_kind: action.what,
    app: input.app ? { bundle_id: input.app.bundle_id, name: input.app.name } : null,
    window_title: input.window_title,
  };
  switch (action.what) {
    case "pointer":
      return {
        ...base,
        button: action.button,
        clicks: action.clicks,
        control_label: input.control_label ?? "",
        ...(input.control_role ? { control_role: input.control_role } : {}),
      };
    case "menu":
      return { ...base, menu_path: [...action.path] };
    case "key":
      return { ...base, keys: [...action.keys] };
    case "drag":
      return { ...base, from: [action.x, action.y], to: [action.to_x, action.to_y] };
    case "text":
      return {
        ...base,
        ...(input.focused_field ? { focused_field: input.focused_field } : {}),
        text_length: [...action.text].length,
        text_has_newline: /[\r\n]/u.test(action.text),
      };
    default:
      return base;
  }
}

export function isDesktopRiskWithdrawalError(error: unknown): boolean {
  if (isRefused(error)) return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  if (error instanceof ActionError) {
    return error.code === "actions.forbidden"
      || error.code === "actions.provider_changed"
      || error.code === "agent.review_not_permitted";
  }
  return false;
}

/**
 * Host-backed AI risk assessor for desktop actions (D9 / C-08).
 * - Uses the protected `COMPUTER_ACTION_RISK` prompt with random-nonce `fencedMaterials` (C-05).
 * - Uses `timeoutMs: "until-cancelled"` and `maxOutputTokens: "model-window"` (zero hardcoded wall-clock kills, D8).
 * - Preserves C-09 cancellation/revocation errors while failing closed on unavailable/errored/malformed model responses.
 */
export function createDesktopActionRiskAssessor(
  homeDirectory: string,
  generation: () => HostTextGeneration | undefined = () => hostTextGeneration({ homeDirectory }),
): DesktopActionRiskAssessor {
  return async (input, options = {}) => {
    options.signal?.throwIfAborted();
    if (options.beforeDispatch) await options.beforeDispatch();
    options.signal?.throwIfAborted();

    const generate = generation();
    if (!generate) return { irreversible: true, why: FAIL_CLOSED_UNAVAILABLE };

    const data = fencedMaterials(summarizeActionForModel(input), `COMPUTER_RISK_${randomBytes(8).toString("hex")}`);
    const controller = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
    let authorityError: { cause: unknown } | undefined;
    const beforeDispatch = options.beforeDispatch
      ? async () => {
        try {
          await options.beforeDispatch!();
        } catch (cause) {
          authorityError = { cause };
          controller.abort(cause);
          throw cause;
        }
      }
      : undefined;

    try {
      const request: HostTextRequestOptions = {
        structured: { mode: "local", name: "computer_action_risk", schema: RISK_VERDICT_SCHEMA },
        timeoutMs: "until-cancelled",
        maxOutputTokens: "model-window",
        signal,
        ...(beforeDispatch !== undefined ? { beforeDispatch } : {}),
      };
      const result = await generate(
        resolveModelPrompt(homeDirectory, instructed(COMPUTER_ACTION_RISK, data), "computer.action-risk"),
        request,
      );
      result.validateResult();
      signal.throwIfAborted();
      if (beforeDispatch) await beforeDispatch();
      return parseDesktopActionRiskVerdict(result.structured ?? result.value);
    } catch (error) {
      if (signal.aborted || (authorityError && error === authorityError.cause) || isDesktopRiskWithdrawalError(error)) {
        throw error;
      }
      return { irreversible: true, why: FAIL_CLOSED_ERROR };
    }
  };
}
