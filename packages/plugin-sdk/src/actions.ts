import { createHash } from "node:crypto";
import { type ActionDelegationEffect, type ActionDelegationExtraction, type ActionMetadata, ActionError, bindActionHandler, type ActionCallContext, type ActionExecutionContext, type ActionDefinition, type ActionHandlerBinding, type ActionReference, type ActionSchema, type ActionView, type EffectClass, type ExactActionReference, type InferActionInput, ACCOUNT_READ_AUDIENCES, SERVICE_REFUSAL_KEYS, defineErrorCodes, serviceOutcomeUnknown, type ActionAccount, type ActionAccountClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson, type LocalPersonCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { UiPageContribution, UiSlotDescriptor, UiSurfaceDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import { actionDelegationDeclarationProblems, inspectActionDeclarations } from "./action-declarations.js";
import { canonicalJsonText, isRecord } from "./json-value.js";
import { PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionResponse } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { assertJsonMatches, assertJsonSchema } from "./json-schema.js";

const requiresConfirmation = (reason: Extract<ActionDelegationExtraction, { state: "confirmation-required" }>["reason"]): ActionDelegationExtraction =>
  ({ state: "confirmation-required", reason });

/** Extract only finite targets/effects. The caller must first validate the input with the original action schema.
 * A resolved result is not authority: current project, target owner, installation, mode and every grant row still apply.
 * A declared-but-unsupported input must not fall back to complete-parameter authorization. */
export function extractActionDelegation(action: Pick<ActionMetadata, "input_schema" | "delegation">, input: unknown): ActionDelegationExtraction {
  const declaration = action.delegation;
  if (declaration === undefined) return requiresConfirmation("undeclared");
  if (declaration === "confirmation-only") return requiresConfirmation("confirmation-only");
  if (actionDelegationDeclarationProblems("selected", action).length) return requiresConfirmation("invalid-declaration");
  const properties = action.input_schema.properties;
  if (!isRecord(input) || !isRecord(properties)
    || Object.keys(input).some(field => !Object.hasOwn(properties, field))) return requiresConfirmation("invalid-input");
  const active = declaration.operations.filter(operation => operation.when === "always" || operation.when.some(field => Object.hasOwn(input, field)));
  if (!active.length) return requiresConfirmation("no-operation");
  const fields = new Set(active.flatMap(operation => operation.fields));
  if (declaration.operations.some(operation => operation.fields.some(field => Object.hasOwn(input, field) && !fields.has(field)))) return requiresConfirmation("invalid-input");
  const targets = new Map(declaration.targets.map(target => [target.key, target]));
  const operations: ActionDelegationEffect[] = [];
  for (const operation of active) {
    const resolved: Array<[string, string]> = [];
    for (const key of operation.targets) {
      const target = targets.get(key)!;
      const value = Object.hasOwn(input, target.field) ? input[target.field] : target.default_value;
      if (value === undefined) return requiresConfirmation("target-missing");
      if (typeof value !== "string" || value !== value.trim() || target.allowed_values && !target.allowed_values.includes(value)) return requiresConfirmation("target-unsupported");
      resolved.push([key, value]);
    }
    operations.push({ key: operation.key, targets: Object.fromEntries(resolved) });
  }
  return { state: "resolved", operations };
}

// Generic only so an action's input type can be read from its schema: the values are what they always were.

/** An action object. Passing an empty required list makes each declared field optional. */
export function objectSchema<const P extends Readonly<Record<string, unknown>>, const R extends readonly string[] = readonly (keyof P & string)[]>(properties: P, required?: R) {
  return { type: "object" as const, properties, required: (required ?? Object.keys(properties)) as R };
}

export function arraySchema<const I>(items: I) {
  return { type: "array" as const, items };
}

export function nullableSchema<const S>(schema: S) {
  return { anyOf: [schema, { type: "null" as const }] as const };
}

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

/** A query that answers with a list, saying where the list is and what tells one item from another (`ActionMetadata.result_items`). */
export const withResultItems = <Input, Output>(definition: ActionDefinition<Input, Output>, items: NonNullable<ActionMetadata["result_items"]>): ActionDefinition<Input, Output> =>
  ({ ...definition, action: { ...definition.action, result_items: items } });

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
  if (!caller.project_id) throw new ActionError("actions.project_required", "Action requires a project", { text_key: "common.error.project-required" });
  return caller.project_id;
}

const errors = /* @__PURE__ */ defineErrorCodes("service", {
  reauth_required: "forbidden", scope_required: "forbidden", forbidden: "forbidden", not_found: "not_found",
  rate_limited: "rate_limited", upstream: "upstream", invalid: "invalid",
});

type Failure = keyof typeof errors;

const selector = { account: { type: "string", minLength: 1 } } as const;

type ServiceSchema<S> = S & { properties: typeof selector };

type ServiceRequest<S> = NonNullable<Parameters<ActionAccountClient["request"]>[1]> & { response: S; parameters?: Record<string, unknown> };

export interface ServiceCall {
  request<const S extends ActionSchema>(path: string, init: ServiceRequest<S>):
    Promise<{ data: InferActionInput<S>; hasNext: boolean; nextCursor?: string; header?: string }>;
  readonly cursor: ActionAccountClient["cursor"];
  refuse(providerCode?: string): never;
}

function refuse(reason: Failure, details?: Record<string, unknown>): never {
  throw errors[reason]("Service request refused: " + reason, { key: SERVICE_REFUSAL_KEYS[reason] }, details);
}

function checkRead({ status, headers }: PluginConnectionResponse) {
  if (status >= 200 && status < 300) return;
  if (status === 401) refuse("reauth_required");
  if (status === 429 || status === 403 && (headers["x-ratelimit-remaining"] === "0" || headers["retry-after"])) {
    const after = headers["retry-after"];
    const seconds = after && /^\d+$/u.test(after) ? Number(after) : (Date.parse(after ?? "") - Date.now()) / 1000;
    // Match the Host's one-hour bound on an upstream Retry-After hint.
    refuse("rate_limited", seconds > 0 ? { retry_after: Math.min(3600, Math.ceil(seconds)) } : {});
  }
  if (status === 403) refuse("forbidden");
  if (status === 404) refuse("not_found");
  refuse(status >= 400 && status < 500 ? "invalid" : "upstream");
}

/**
 * The Host consumes the optional selector and supplies a call-bound request port.
 * A pasted token without reported scopes gets one send attempt. Map a definite provider scope refusal to scope_required.
 */
export function serviceAction<const S extends ActionSchema, O>(id: string,
  options: Pick<ActionMetadata, "title" | "description" | "title_text" | "description_text" | "press_text"> & {
    input: S; output: ActionSchema;
  } & ({ effect: "read"; finds?: true; result_items?: NonNullable<ActionMetadata["result_items"]>; account: ActionAccount & { send?: never } }
    | { effect: "external_send"; account: ActionAccount & { post?: never; send: NonNullable<ActionAccount["send"]> } }),
  run: (input: Omit<InferActionInput<ServiceSchema<S>>, "account">, call: ServiceCall) => Promise<O>
): { definition: ActionDefinition<InferActionInput<ServiceSchema<S>>, O>; handler: ActionHandlerBinding } {
  const { input, output, effect, ...metadata } = options;
  const write = effect === "external_send";
  const definition = createActionDefinition<InferActionInput<ServiceSchema<S>>, O>(id, write ? effect : "query", {
    ...metadata, scheduling: "concurrent", permissions: [PLUGIN_CONNECTIONS_PERMISSION], subject_kinds: ["connector"],
    // What a write answers with is the service's own message, task or file, never a connector: nothing here keeps or opens it by that id.
    ...(write ? { result_subject: false, external: true, delegation: "confirmation-only", audiences: ["user", "agent", "workflow"] as const }
      : { audiences: ACCOUNT_READ_AUDIENCES }),
    input_schema: { ...input, properties: { ...input.properties as object, ...selector }, additionalProperties: false },
    output_schema: output,
  });
  const handler = bindActionHandler(definition, (fields, caller) => {
    const account = caller.account;
    if (!account) throw new ActionError("actions.forbidden", "Missing Host account", { text_key: SERVICE_REFUSAL_KEYS.account_required });
    let requested = false;
    function rejected(code?: string): never {
      if (!write || !requested) return refuse(code && Object.hasOwn(errors, code) ? code as Failure : "upstream");
      const failures = options.account.send.definite_failures;
      if (!code || !failures || !Object.hasOwn(failures, code)) throw serviceOutcomeUnknown();
      return refuse(failures[code]!, { provider_code: code });
    }
    return run(fields, { cursor: account.cursor, refuse: rejected,
      async request<S extends ActionSchema>(path: string, { response, parameters, ...init }: ServiceRequest<S>) {
        assertJsonSchema(response, () => refuse("invalid"));
        const post = options.account.post;
        requested = true;
        const reply = await account.request(path, post ? { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify(post.graphql !== undefined ? { query: post.graphql, variables: parameters ?? {} }
            : path === post.cursor_path ? parameters : { ...post.fixed, ...parameters }) } : init);
        if (!write) checkRead(reply);
        else if (reply.status < 200 || reply.status >= 300) rejected(String(reply.status));
        const invalid = (): never => {
          if (write) throw serviceOutcomeUnknown();
          return refuse("upstream");
        };
        let data: unknown;
        try { data = JSON.parse(reply.body); } catch { return invalid(); }
        assertJsonMatches(response, data, invalid);
        return { data: data as InferActionInput<S>, hasNext: reply.hasNext, nextCursor: reply.nextCursor, header: reply.header };
      },
    });
  });
  return { definition, handler };
}

export interface PrimaryPageContributionOptions {
  readonly surfaces?: readonly UiSurfaceDescriptor[];
  readonly slots?: readonly UiSlotDescriptor[];
  readonly navigation_id?: string;
}

/** Build a standard `primary-page` `UiPageContribution` defaulting to a single `workbench.main` declarative-html surface. */
export function definePrimaryPageContribution(
  contributionId: string,
  label: string,
  options?: PrimaryPageContributionOptions,
): UiPageContribution {
  return {
    descriptor: {
      contribution_id: contributionId,
      kind: "primary-page",
      label,
      ...(options?.navigation_id !== undefined ? { navigation_id: options.navigation_id } : {}),
      surfaces: options?.surfaces ?? [
        { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
      ],
      slots: options?.slots ?? [],
    },
  };
}

/** Extract an `ExactActionReference` (`{ capability_id, provider_id }`) from an `ActionView`. */
export function actionReferenceOf(view: Pick<ActionView, "capability_id" | "provider">): ExactActionReference {
  return { capability_id: view.capability_id, provider_id: view.provider.provider_id };
}

/** Compare two action references by exact `capability_id` and `provider_id` equality. */
export function sameActionReference(
  left: ActionReference | undefined,
  right: ActionReference | undefined,
): boolean {
  if (!left || !right) return false;
  return left.capability_id === right.capability_id && left.provider_id === right.provider_id;
}

/** Whether a directory row is the very action a reference names: the same capability of the same provider. The reference may be unread input. */
export function isExactAction(view: Pick<ActionView, "capability_id" | "provider">, reference: { readonly capability_id?: unknown; readonly provider_id?: unknown }): boolean {
  return view.capability_id === reference.capability_id && view.provider.provider_id === reference.provider_id;
}

/** Compute the hex SHA-256 digest of `JSON.stringify(value)`. */
export function sha256Json(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("Value cannot be serialized to JSON");
  return createHash("sha256").update(json).digest("hex");
}

/** SHA-256 of a value's canonical JSON text, so key order does not matter. `"null"` writes an unsupported scalar as `null`; `"omit"` leaves it out
 * as `JSON.stringify` does. A stored digest keeps the treatment it was made with. */
export function sha256CanonicalJson(value: unknown, unsupported: "null" | "omit" = "null"): string {
  const json = canonicalJsonText(value, unsupported);
  if (json === undefined) throw new TypeError("Value cannot be serialized to JSON");
  return createHash("sha256").update(json).digest("hex");
}

/** Assert that `caller` is the direct local person (never delegated, never a plugin/runtime/judgment call); throws `actions.forbidden` otherwise. */
export function assertDirectLocalPerson(caller: LocalPersonCaller, refuse?: () => Error): void {
  if (!isDirectLocalPerson(caller)) {
    throw refuse
      ? refuse()
      : new ActionError("actions.forbidden", "Operation requires the direct local person", {
          text_key: "common.error.forbidden",
        });
  }
}
