import {
  ActionError, SERVICE_REFUSAL_KEYS, bindActionHandler, defineErrorCodes,
  type ActionAccount, type ActionAccountClient,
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

export interface ServiceCall {
  request<const S extends ActionSchema>(path: string, init: Parameters<ActionAccountClient["request"]>[1] & { response: S }):
    Promise<{ data: InferActionInput<S>; hasNext: boolean }>;
  readonly cursor: ActionAccountClient["cursor"];
  refuse(reason: Failure): never;
}

function refuse(reason: Failure, details?: Record<string, unknown>): never {
  throw errors[reason]("Service request refused: " + reason, details, { key: SERVICE_REFUSAL_KEYS[reason] });
}

function unknown(): never {
  throw new ActionError("actions.outcome_unknown", "Delivery could not be confirmed", { text_key: SERVICE_REFUSAL_KEYS.unknown });
}

function checkResponse({ status, headers }: PluginConnectionResponse, write: boolean) {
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
  if (write && (status >= 500 || status === 408)) unknown();
  refuse(status >= 400 && status < 500 ? "invalid" : "upstream");
}

function serviceInput<S extends ActionSchema>(input: S) {
  return { ...input, properties: { ...input.properties as object, account: { type: "string", minLength: 1 } }, additionalProperties: false } as const;
}

/** The Host consumes the optional selector and supplies a call-bound request port. */
export function serviceAction<const S extends ActionSchema, O>(id: string,
  options: Pick<ActionMetadata, "title" | "description" | "title_text" | "description_text"> & {
    account: ActionAccount; effect: "read" | "external_send"; input: S; output: ActionSchema;
  }, run: (input: Omit<InferActionInput<ReturnType<typeof serviceInput<S>>>, "account">, call: ServiceCall) => Promise<O>
) {
  const { input, output, effect, ...metadata } = options;
  const write = effect === "external_send";
  const input_schema = serviceInput(input);
  const definition = createActionDefinition<InferActionInput<typeof input_schema>, O>(id, write ? effect : "query", {
    ...metadata, scheduling: "concurrent", permissions: [PLUGIN_CONNECTIONS_PERMISSION], subject_kinds: ["connector"],
    ...(write ? { external: true, delegation: "confirmation-only", audiences: ["user", "agent"] as const }
      : { audiences: ["user", "agent", "workflow", "mcp"] as const }),
    input_schema, output_schema: output,
  });
  const handler = bindActionHandler(definition, (fields, caller) => {
    const account = caller.account;
    if (!account) throw new ActionError("actions.forbidden", "Missing Host account", { text_key: SERVICE_REFUSAL_KEYS.account_required });
    return run(fields, { cursor: account.cursor, refuse,
      async request<S extends ActionSchema>(path: string, { response, ...init }: Parameters<ActionAccountClient["request"]>[1] & { response: S }) {
        assertJsonSchema(response, () => refuse("invalid"));
        const reply = await account.request(path, init);
        checkResponse(reply, write);
        const invalid = () => write ? unknown() : refuse("upstream");
        let data: unknown;
        try { data = JSON.parse(reply.body); } catch { return invalid(); }
        assertJsonMatches(response, data, invalid);
        // RFC 8288. A link reports continuation only. Its address is never requested.
        return { data: data as InferActionInput<S>, hasNext: /;\s*rel="?next"?(?:[,;\s]|$)/iu.test(reply.headers.link ?? "") };
      },
    });
  });
  return { definition, handler };
}
