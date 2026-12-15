import { TOOL_PROMPTS } from "../tool-prompts.js";
import { listBuiltInProtocols, type JsonSchema, type ModelParams, type ToolCall, type ToolSpec } from "@prologue/sdk";
import { checkPrologueLocalStructure, type PrologueStructuredRequest } from "../inference.js";

/**
 * How a schema-shaped answer is asked for (decision Q7, hardcoding remediation W0-1b; user 2026-12-14, decision 99). `tool`: the model is
 * given exactly one tool whose input schema is the requested one, and must call it (`toolChoice: "required"`); its arguments are the
 * answer, checked by Prologue against the schema. `local`: the call cannot carry that tool, so the schema goes in the instructions and the
 * text is checked against it after the fact. The answer is never dug out of free text.
 * A protocol's own structured-output field is never asked for: a protocol declares only what its wire can carry, and Anthropic- and
 * OpenAI-compatible services accept the field and answer in prose anyway (MiniMax, 2026-12-14). Asking for it per model, where a model
 * is known to honour it, belongs to the project model settings (62-2/3).
 */
export type StructuredRoute =
  | { readonly kind: "local"; readonly params: ModelParams; readonly schema: JsonSchema }
  | { readonly kind: "tool"; readonly params: ModelParams; readonly tools: readonly ToolSpec[]; readonly schema: JsonSchema;
    /** The answer inside the tool's arguments: tool arguments are always an object, so another shape travels under `answer`. */
    readonly answerOf: (call: ToolCall) => unknown };

const PROTOCOL_KNOBS: ReadonlyMap<string, readonly string[]> = new Map(listBuiltInProtocols().map(described => [described.protocol, described.supports]));

/** The one tool the model is given on the `tool` route. Model-visible text, English (batch 127). */
const SUBMIT_ANSWER = { name: "submit_answer", description: TOOL_PROMPTS.submitAnswer.body } as const;

export function structuredRoute(protocol: string, request: PrologueStructuredRequest, options: { readonly tool?: boolean } = {}): StructuredRoute {
  const knobs = PROTOCOL_KNOBS.get(protocol) ?? [];
  const { schema } = request, name = request.name ?? "answer";
  if (options.tool !== false && knobs.includes("toolChoice")) {
    const isObject = schema.type === "object";
    const parameters: JsonSchema = isObject ? schema : { type: "object", properties: { answer: schema }, required: ["answer"] };
    return { kind: "tool", schema, params: { toolChoice: "required" }, tools: [{ ...SUBMIT_ANSWER, parameters }],
      answerOf: call => isObject ? call.input : call.input.answer };
  }
  return { kind: "local", schema, params: { structured: { mode: "local", schema, name } } };
}

/** The submitted answer's call: the first call of the one declared tool (Prologue already refused any other name). */
export function submittedCall(calls: readonly ToolCall[]): ToolCall | undefined {
  return calls.find(call => call.name === SUBMIT_ANSWER.name);
}

/** A tool-free local check has no schema on the wire. Give the model the Host's schema alongside the owner's instructions. */
export function toolFreeInstructions(prompt: string, route: StructuredRoute) {
  const messages = [{ role: "system" as const, text: prompt }];
  if (route.kind === "local") messages.push({ role: "system", text: JSON.stringify({ response_schema: route.schema }) });
  return messages;
}

/** The text checked against the schema the way Prologue's local check reads it; undefined when it does not fit. */
export function locallyChecked(text: string, schema: JsonSchema, accepts?: PrologueStructuredRequest["accepts"]): { value: unknown } | undefined {
  try { return checkPrologueLocalStructure(text, schema, accepts); } catch { return undefined; }
}
