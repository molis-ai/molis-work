import type { ActionSchema, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ServiceCall } from "@molis-ai/molis-work-plugin-sdk";

export const str = { type: "string", minLength: 1 } as const;
export const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
export const cursor = { type: ["string", "null"] } as const;

export const authAndRateFailures = { 401: "reauth_required", 429: "rate_limited" } as const;
export const requestFailures = { ...authAndRateFailures, 400: "invalid", 404: "not_found" } as const;
export const accessFailures = { ...authAndRateFailures, 400: "invalid", 403: "forbidden" } as const;
export const definite_failures = { ...requestFailures, 403: "forbidden" } as const;

// Each mutation declares its own success schema. An incomplete receipt leaves delivery unknown.
export function deliverMutation<S extends ActionSchema>(path: string, response: S, id: (data: InferActionInput<S>) => string) {
  return async (input: unknown, { request }: ServiceCall) => {
    const { data } = await request(path, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(input), response });
    return { id: id(data) };
  };
}
