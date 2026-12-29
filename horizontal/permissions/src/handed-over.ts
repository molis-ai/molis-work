import { WORKSPACE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SESSIONS_HISTORY_PERMISSION } from "@molis-ai/molis-work-contracts/services/sessions";

/** What an action that names it hands to whoever calls it: the text of the person's own files and conversations. */
const HANDED_OVER: ReadonlySet<string> = new Set([WORKSPACE_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION]);
export const handedOver = (permissions: readonly string[]): readonly string[] => permissions.filter(permission => HANDED_OVER.has(permission));
