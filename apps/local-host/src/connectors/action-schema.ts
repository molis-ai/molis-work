import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";

export const CONNECTOR_ACCOUNTS_LIST_CAPABILITY_ID = "connectors.accounts.list";

export const authorizationInput = { type: "object", properties: { authorization_id: { type: "string", format: "uuid" } }, required: ["authorization_id"] } as const;

const localActionText = { type: "string", minLength: 1, maxLength: 4096 } as const;
export const localSetupInput = { type: "object", properties: {
  display_name: { type: "string", minLength: 1 },
  connection_id: { type: "string", format: "uuid", description: "For updates only, copy an existing connection ID from the query. Omit for new connections so the host generates it." },
  /** A program already on this machine: the person installs it themselves; the Host installs nothing. */
  source: { type: "object", properties: { kind: { const: "executable" }, executable: localActionText }, required: ["kind", "executable"] }, args: { type: "array", maxItems: 64, items: { type: "string", maxLength: 8192 } }, cwd: localActionText,
  environment_names: { type: "array", maxItems: 32, uniqueItems: true, items: { type: "string", pattern: "^[A-Z_][A-Z0-9_]{0,99}$" } },
}, required: ["display_name", "source", "args", "cwd", "environment_names"] } as const;
export type LocalMcpSetupInput = InferActionInput<typeof localSetupInput>;
