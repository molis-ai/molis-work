import type { BoundedInferenceReceipt } from "../services/agent-host.js";
import type { AgentOnDemandTextMaterial } from "../services/agent-host-start.js";
import type { ActionAvailability, ActionError } from "./actions.js";
import type { InstructedPrompt, InstructionPrompt } from "./model-prompts.js";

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
  /** Require the structured arguments of the submit_answer tool; ordinary reply text does not supply a value. */
  readonly tool?: true;
}

export const MODEL_SUBMIT_ANSWER_TOOL = "submit_answer";

export interface PluginModelRequest {
  /** Copied before the first wait. How many and how large is the plugin's call; the selected model and its provider answer for what they accept. */
  readonly images?: readonly PluginModelImage[];
  /** Full text available to this call through read_text_material; identify the material in the prompt data. */
  readonly text_materials?: readonly AgentOnDemandTextMaterial[];
  /** Exact selection for this call; absent uses the Host default. An unavailable selection is refused, never replaced. */
  readonly selection?: PluginModelSelection;
  /** Joined with the running action's own signal: either one ends the call. */
  readonly signal?: AbortSignal;
  /** Text as it is generated, in provider order. Refused after cancellation, loss of authority, or completion of this request. */
  readonly onText?: (delta: string) => void;
  /** One more of the plugin's own registered instructions, sent as the system prompt in the person's version. */
  readonly system?: InstructionPrompt;
  /**
   * "json": the answer is decoded (a code fence around it is allowed) and handed over as `value`; an answer that does not decode is still
   * handed over, as `text` with `json_invalid`. `{ schema }`: the model is asked for output in that structure (a standard JSON Schema
   * object), the Host checks the answer against it and hands the decoded answer over as `value`; an answer that is not that JSON alone
   * (a code fence around it is allowed) or does not fit the schema is still handed over, as `text` with `json_invalid`. The default is "text".
   */
  readonly output?: "text" | "json" | PluginModelSchemaOutput;
  /**
   * A positive integer, used as given; above the longest a JavaScript timer can wait (2^31-1 ms) it is that. Absent: no clock of the
   * call's own, so the reply, the action's signal or `signal` ends the wait.
   */
  readonly timeout_ms?: number;
  /** A positive integer, used as given. Absent: sized from the selected model's context window. */
  readonly max_output_tokens?: number;
}

export interface PluginModelResult {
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
  /** Only with `output: "json"` or `{ schema }`: the decoded answer. With "json" the service checks only that it is JSON; with a schema, that it fits. */
  readonly value?: unknown;
  /**
   * Only with `output: "json"` or `{ schema }`: the answer is not JSON (or does not fit the schema), so there is no `value`. It is the plugin's all the same (decision 70: a paid answer
   * is not thrown away): `text` is what the model wrote, for the plugin to keep, show or ask again about.
   */
  readonly json_invalid?: true;
  /** Why the model stopped generating, when reported by the Host inference adapter (`data-15`). */
  readonly stop_reason?: "end_turn" | "max_tokens" | "cancelled";
  /** True when the reply hit the output token / length cap and was cut short (`stop_reason === "max_tokens"`). */
  readonly truncated?: true;
  /** Only when the provider reported it; a model the Host was given for a test reports nothing. */
  readonly usage?: { readonly input_tokens: number; readonly output_tokens: number };
}

/** Execution failures keep their original receipt and commit guard when inference actually ran. */
export type PluginModelFailure = ActionError & {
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
   * `prompt` is the plugin's own registered instruction and this call's data (`instructed(instruction, data)`); a plain string is
   * refused. The person's version of the instruction is what is sent.
   */
  complete(prompt: InstructedPrompt, request?: PluginModelRequest): Promise<PluginModelResult>;
}
