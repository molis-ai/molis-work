import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";

/** A refusal a person may read: `key` is an `issues.error.*` locale key, shown in their language; the developer-facing `message` is the key itself. */
export function issueError(code: string, key: string, args?: Record<string, string | number>): ActionError {
  return new ActionError(code, key, { text_key: key, ...(args ? { text_args: args } : {}) });
}
