import type { ActionSchema, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";

export const str = { type: "string", minLength: 1 } as const;
export const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
export const cursor = { type: ["string", "null"] } as const;
export const stringSchema = { type: "string" } as const;
export const nonNegativeIntSchema = { type: "integer", minimum: 0 } as const;
export const positiveIntSchema = { type: "integer", minimum: 1 } as const;
export const jsonContentTypeHeader = { "content-type": "application/json" } as const;
export const idReceiptSchema = objectSchema({ id: str });
export const materialSubjectSchema = objectSchema({
  subject: objectSchema({ kind: str, id: str }),
  pin: objectSchema({ mode: { type: "string", const: "current" }, read_revision: str }),
});

export const authAndRateFailures = { 401: "reauth_required", 429: "rate_limited" } as const;
export const requestFailures = { ...authAndRateFailures, 400: "invalid", 404: "not_found" } as const;
export const accessFailures = { ...authAndRateFailures, 400: "invalid", 403: "forbidden" } as const;
export const definite_failures = { ...requestFailures, 403: "forbidden" } as const;

/**
 * A page position that remembers whether a page read so far was cut short. The service says it page by page, and a caller that reads to
 * the end goes by the last answer.
 */
export function cutPosition(cursor: ServiceCall["cursor"]) {
  const kept = cursor.read();
  return { at: kept?.slice(1), cut: kept?.startsWith("!") ?? false, next: (at: string, cut: boolean) => cursor.next((cut ? "!" : "=") + at) };
}

/** GraphQL may return successful fields and errors together in a 200 response. */
export function graphErrors(result: unknown) {
  if (!result || typeof result !== "object" || !("errors" in result)) return false;
  return !Array.isArray(result.errors) || result.errors.length !== 0;
}

// Each mutation declares its own success schema. An incomplete receipt leaves delivery unknown.
export function deliverMutation<S extends ActionSchema>(path: string, response: S, id: (data: InferActionInput<S>) => string) {
  const send = async (input: unknown, { request, refuse }: ServiceCall, expectedId?: string) => {
    const { data } = await request(path, { method: "POST", headers: jsonContentTypeHeader,
      body: JSON.stringify(input), response });
    const saved = id(data);
    if (graphErrors(data) || expectedId !== undefined && saved !== expectedId) return refuse();
    return { id: saved };
  };
  // The third argument of a service action is its caller. Only the action knows the target ID.
  return { deliver: (input: unknown, call: ServiceCall) => send(input, call), deliverTo: send };
}
