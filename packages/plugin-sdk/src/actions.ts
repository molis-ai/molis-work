import { ActionError, bindActionHandler, type ActionCallContext, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionMetadata, type ActionSchema, type EffectClass, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { inspectActionDeclarations } from "./action-declarations.js";

/**
 * What calling an action does, as its author writes it (113 W1-d): `query` for a query, which only reads; for a command, its effect class —
 * `local_write`, `exec`, `external_send`, `destructive`, or `read` for a command that changes nothing. Nothing is inferred from the id.
 */
export type ActionShape = "query" | EffectClass;

/** Build the public descriptor. The author supplies what it does (`shape`), audiences, permissions and subject kinds explicitly. */
export function createActionDefinition<Input = unknown, Output = unknown>(
  capability_id: string,
  shape: ActionShape,
  metadata: Omit<ActionMetadata, "kind" | "scope" | "effect"> & Partial<Pick<ActionMetadata, "kind" | "scope">>,
): ActionDefinition<Input, Output> {
  const operation = shape === "query" ? "query" : "command";
  return {
    capability_id, operation,
    action: { ...metadata, scope: metadata.scope ?? "project", kind: metadata.kind ?? (operation === "query" ? "query" : "operation"), effect: shape === "query" ? "read" : shape },
  };
}

/** A definition whose schema is still a literal; one already typed `ActionSchema` has nothing to infer from and goes to the handwritten form. */
type LiteralSchemaDefinition<S extends ActionSchema, Output> = Omit<ActionDefinition<unknown, Output>, "action"> & {
  readonly action: Omit<ActionMetadata, "input_schema"> & { readonly input_schema: S & (string extends keyof S ? never : unknown) };
};

/** One author definition generates both manifest data and the runtime binding. The input type comes from the schema. */
export function defineAction<const S extends ActionSchema, Output>(
  definition: LiteralSchemaDefinition<S, Output>,
  handle: (context: ActionExecutionContext, input: InferActionInput<S>) => Output | Promise<Output>,
): { readonly definition: ActionDefinition<InferActionInput<S>, Output>; readonly handler: ActionHandlerBinding };
export function defineAction<Input, Output>(
  definition: ActionDefinition<Input, Output>,
  handle: (context: ActionExecutionContext, input: Input) => Output | Promise<Output>,
): { readonly definition: ActionDefinition<Input, Output>; readonly handler: ActionHandlerBinding };
export function defineAction<Input, Output>(
  definition: ActionDefinition<Input, Output>,
  handle: (context: ActionExecutionContext, input: Input) => Output | Promise<Output>,
): { readonly definition: ActionDefinition<Input, Output>; readonly handler: ActionHandlerBinding } {
  const problems = inspectActionDeclarations([definition], undefined);
  if (problems.length) throw new Error("Invalid action declaration", { cause: problems });
  return {
    definition: structuredClone(definition),
    handler: bindActionHandler(definition, (input, context) => handle(context, input)),
  };
}

/**
 * The session the Host itself bound a call to: an agent round's own, also when a plugin's running action hands the call on for it.
 * An external Runtime client names its own session over MCP or the gateway and the Host does not verify it, so that one is not a
 * bound session: nothing may be looked up or credited as that session's own (S-agent-evidence-own-session).
 */
export function hostBoundSession(caller: { readonly audience?: string; readonly delegated_audience?: string; readonly runtime_session_id?: string }): string | undefined {
  return (caller.delegated_audience ?? caller.audience) === "agent" ? caller.runtime_session_id : undefined;
}

/** The project a project-scoped action was called in. The Kernel refuses such a call without one; this hands the handler the id as a string. */
export function callerProject(caller: Pick<ActionCallContext, "project_id">): string {
  if (!caller.project_id) throw new ActionError("actions.project_required", "Action requires a project", { text_key: "workbench.assistant.error.project-required" });
  return caller.project_id;
}
