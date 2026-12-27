import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { callerPlugin } from "./plugin-callers.js";

/** An outside mail desk: the first letter leaves and the line goes dead before it answers. */
export function mailDesk() {
  const plugin = callerPlugin("mail-desk"), sent: string[] = [], gate: { held?: Promise<object> } = {}, base = { scope: "project" as const, audiences: ["agent" as const], permissions: [], subject_kinds: [], output_schema: { type: "object" } };
  const send = { capability_id: "desk.send", operation: "command", action: { ...base, title: "Send a letter", description: "Send a letter by the outside mail desk", kind: "operation", effect: "external_send",
    input_schema: { type: "object", properties: { text: { type: "string", title: "Text" } }, required: ["text"] } } } as ActionDefinition;
  const log = { capability_id: "desk.log", operation: "query", action: { ...base, title: "Letters today", description: "What the mail desk wrote down", kind: "query", effect: "read", input_schema: { type: "object", properties: {} } } } as ActionDefinition;
  Object.assign(plugin.definition.manifest, { actions: [send, log] });
  Object.assign(plugin.definition, { start: async () => ({ actions: [
    { ...send, handle(_caller: unknown, input: { text: string }) {
      sent.push(input.text);
      if (sent.length === 1 && gate.held) return gate.held;
      if (sent.length === 1) throw new ActionError("actions.outcome_unknown", "The line went dead", { text_key: "common.error.unavailable" });
      return { ok: true };
    } },
    { ...log, handle: () => ({ note: "THE_LOG_OF_THE_DESK" }) },
  ] }) });
  return { ...plugin, sent, gate, call: (capability_id: string, input: object) => ({ name: capability_id === "desk.log" ? "read-capability" : "change-capability", input: { capability_id, provider_id: plugin.id, input } }) };
}
