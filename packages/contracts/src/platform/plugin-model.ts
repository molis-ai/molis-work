import type { BoundedInferenceReceipt } from "../services/agent-host.js";
import type { AgentOnDemandTextMaterial } from "../services/agent-host-start.js";
import type { ActionAvailability, ActionError } from "./actions.js";
import type { PromptCall } from "./model-prompts.js";
import type { ModelProviderCheckReason } from "../modules/model-providers.js";

/** A model already configured by the person in this Home; never an endpoint or a credential. */
export interface PluginModelSelection {
  readonly provider_id: string;
  readonly model_id: string;
}

export interface PluginModelChoice extends PluginModelSelection {
  readonly label: string;
  /** What the person marked in model settings: true can see pictures, false cannot; absent when they marked neither. */
  readonly vision?: boolean;
  readonly reasoning_effort: boolean;
}

/** Original image bytes; no caller-supplied path, URL or credential. */
export interface PluginModelImage {
  readonly bytes: Uint8Array;
  readonly label?: string;
}

/** Structured output for one call: copied before the first wait. `name` is what the provider is told the structure is called. */
export interface PluginModelSchemaOutput {
  readonly schema: { readonly [keyword: string]: unknown };
  readonly name?: string;
}

export interface PluginModelRequest {
  /** Copied before the first wait. How many and how large is the plugin's call; the selected model and its provider answer for what they accept. */
  readonly images?: readonly PluginModelImage[];
  /** Request a temporary check for retrying the save of this answer in a later invocation of this action.
   * No call, permission or answer is retained by the check. Release it when the retry is no longer offered. */
  readonly retain_for_retry?: true;
  /** Full text available to this call through read_text_material; identify the material in the prompt data. */
  readonly text_materials?: readonly AgentOnDemandTextMaterial[];
  /** Exact selection for this call; absent uses the Host default. An unavailable selection is refused, never replaced. */
  readonly selection?: PluginModelSelection;
  /** Joined with the running action's own signal: either one ends the call. */
  readonly signal?: AbortSignal;
  /** Text in provider order. Team delivery waits for the final member check. No delivery after cancellation, loss of authority or completion. */
  readonly onText?: (delta: string) => void;
  /** One ID or an ordered, nonempty list of distinct instruction IDs from this same Manifest.
   * The Host resolves each in force before the main instruction. Only the main instruction controls reply language. */
  readonly system?: string | readonly string[];
  /**
   * `{ schema }`: the model is asked for an answer in that structure (a standard JSON Schema object). Where its protocol can require a tool,
   * it is given one, `submit_answer`, that it must call and whose arguments are the answer; otherwise the structure goes into the instructions
   * and its text is checked against the schema afterwards (decision 99). A protocol's own structured-output field is not asked for.
   * The Host hands the answer that fits over as `value`; one that does not is still handed over, as `text` with `json_invalid`. An answer
   * is never dug out of prose around it. The default is "text".
   */
  readonly output?: "text" | PluginModelSchemaOutput;
  /**
   * A positive integer, used as given; above the longest a JavaScript timer can wait (2^31-1 ms) it is that. Absent: no clock of the
   * call's own, so the reply, the action's signal or `signal` ends the wait.
   */
  readonly timeout_ms?: number;
  /** A positive integer, used as given. Absent: sized from the selected model's context window. */
  readonly max_output_tokens?: number;
}

/** Only the activation that produced the answer may hold this in memory. Never persist or return it. */
export interface PluginModelRetry {
  /** Recheck the original actor, project and binding under the current model action. No new generation.
   * A successful check also protects this invocation's following beforeEffect and platform writes. */
  recheck(): Promise<void>;
  /** Forget the check after saving, superseding the answer or closing its interaction. */
  release(): void;
}

export interface PluginModelResult {
  /** Present only when explicitly requested by retain_for_retry. Does not extend validateResult. */
  readonly retry?: PluginModelRetry;
  /** Original inference facts, absent only when the Host injected a text-only implementation. */
  readonly execution?: BoundedInferenceReceipt;
  /**
   * After beforeEffect, immediately before synchronous commit: rechecks this original call and model binding. The platform also
   * runs this check itself (PG-047): at every write the call makes through a platform service, at each nested call, and at the end
   * of the call's every `beforeEffect`, the one its background work is given included; an answer that no longer stands is refused
   * there with the same code, called or not, and so is every later write of the call, whatever it rests on.
   */
  validateResult(): void;
  readonly text: string;
  /** Only with `output: { schema }`: the answer, checked to fit the schema. */
  readonly value?: unknown;
  /**
   * Only with `output: { schema }`: the answer does not fit, so there is no `value`. It is the plugin's all the same (decision 70: a paid answer
   * is not thrown away): `text` is what the model gave (its submitted arguments as JSON text, or its text), for the plugin to keep, show or ask again about.
   */
  readonly json_invalid?: true;
  /** Why the model stopped generating, when reported by the Host inference adapter (`data-15`). */
  readonly stop_reason?: "end_turn" | "max_tokens" | "cancelled";
  /** True when the reply hit the output token / length cap and was cut short (`stop_reason === "max_tokens"`). */
  readonly truncated?: true;
  /** Only when the provider reported it; a model the Host was given for a test reports nothing. */
  readonly usage?: { readonly input_tokens: number; readonly output_tokens: number };
}

/** What `details.reason` says of a `plugin.model_failed` where the platform knows: a blank reply, or why the provider failed the call. */
export type PluginModelFailureReason = "agent.inference.empty" | `model_provider.${ModelProviderCheckReason}`;

/** Execution failures keep their original receipt and commit guard when inference actually ran. */
export type PluginModelFailure = ActionError & {
  readonly details?: Readonly<Record<string, unknown>> & { readonly reason?: PluginModelFailureReason };
  readonly execution?: BoundedInferenceReceipt;
  readonly validateResult?: () => void;
};

/**
 * Model display metadata only; never a credential reference or endpoint. `vision` is what the model settings say about the model
 * this call would use: true reads images, false does not, absent when the person has not marked it. `complete()` refuses images
 * only for false; an unmarked model is sent them with a line telling it to say so rather than guess (decision 51 ③), so a plugin
 * attaches them unless this is false.
 */
export type PluginModelAvailability = ActionAvailability & { readonly runtime_label?: string; readonly vision?: boolean };

/**
 * The Host's text model, for a plugin the Host runs itself. The list and availability need `model:read` or `model:invoke`, as the
 * permission service answers on each call (batch 113 P3; on the space's default unless the person refused it). `complete()`
 * needs `model:invoke`, and works only inside one of the plugin's own actions that declares `model:invoke` and is scheduled
 * "concurrent": the Host knows which action is running, the plugin passes no call context. The call's `beforeEffect()` is asked before the model is and again before the answer is handed over,
 * so a call that was cancelled, revoked, stopped, or whose action has already returned (`actions.expired`) gets no answer.
 * The plugin still checks `beforeEffect()` itself before it writes, and commits against the version it read.
 */
export interface PluginModelClient {
  /** Available model names and capabilities only; no request or credential decryption. Needs `model:read` or `model:invoke`. */
  choices(): readonly PluginModelChoice[];
  /** Whether this selection (or the Host default) is available now, while the plugin is running with `model:read` or `model:invoke`. */
  availability(selection?: PluginModelSelection): PluginModelAvailability;
  /**
   * `prompt` names one of the plugin's own `instruction` prompts (the Manifest's `prompts`) and gives this call's data; an id the plugin
   * does not declare is refused, and so is a plain string. The person's version is sent as the system prompt.
   * The user message contains `data` verbatim, followed by `materials` as fenced evidence when supplied.
   */
  complete(prompt: PromptCall, request?: PluginModelRequest): Promise<PluginModelResult>;
}
