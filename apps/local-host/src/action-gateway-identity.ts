import { createHash } from "node:crypto";
import { resolveHomeDirectory } from "@molis-ai/molis-work-storage";

/** A Home reached through a link still has the same transport identity. */
export const actionGatewayHomeId = (home: string) => createHash("sha256").update(resolveHomeDirectory(home)).digest("hex");

/** What a forwarding process may ask the gateway for; each has its own checks and its own body size (`action-gateway-http.ts`). */
export const ACTION_GATEWAY_OPERATIONS = ["discover", "discoverOne", "invoke", "home.snapshot", "management.invoke", "plugin.install",
  "context.describe", "context.tool", "context.restore", "context.alias", "account.connect"] as const;
export type ActionGatewayOperation = typeof ACTION_GATEWAY_OPERATIONS[number];
/**
 * The header that names the operation, so the Host knows which checks and which size limit apply before it reads any of the body.
 * The body names the same operation (`operation`); a body for another operation is refused.
 */
export const ACTION_GATEWAY_OPERATION_HEADER = "x-molis-work-operation";
