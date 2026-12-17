import {
  ACCOUNT_READ_AUDIENCES, ActionError, SERVICE_REFUSAL_KEYS, bindActionHandler, defineErrorCodes, serviceOutcomeUnknown,
  type ActionAccount, type ActionAccountClient, type ActionDefinition, type ActionHandlerBinding,
  type ActionMetadata, type ActionSchema, type InferActionInput,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionResponse } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { createActionDefinition } from "./actions.js";
import { assertJsonMatches, assertJsonSchema } from "./json-schema.js";

const errors = defineErrorCodes("service", {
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
  options: Pick<ActionMetadata, "title" | "description" | "title_text" | "description_text"> & {
    input: S; output: ActionSchema;
  } & ({ effect: "read"; account: ActionAccount & { send?: never } }
    | { effect: "external_send"; account: ActionAccount & { post?: never; send: NonNullable<ActionAccount["send"]> } }),
  run: (input: Omit<InferActionInput<ServiceSchema<S>>, "account">, call: ServiceCall) => Promise<O>
): { definition: ActionDefinition<InferActionInput<ServiceSchema<S>>, O>; handler: ActionHandlerBinding } {
  const { input, output, effect, ...metadata } = options;
  const write = effect === "external_send";
  const definition = createActionDefinition<InferActionInput<ServiceSchema<S>>, O>(id, write ? effect : "query", {
    ...metadata, scheduling: "concurrent", permissions: [PLUGIN_CONNECTIONS_PERMISSION], subject_kinds: ["connector"],
    ...(write ? { external: true, delegation: "confirmation-only", audiences: ["user", "agent"] as const }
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
