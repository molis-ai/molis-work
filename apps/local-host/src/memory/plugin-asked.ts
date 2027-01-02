import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";

/** What a plugin says the person wrote for its AI, in one call that was answered. */
export interface PluginAsked { readonly plugin_id: string; readonly project_id: string | null; readonly words: readonly string[]; readonly origin: Pick<ActionCallContext, "audience" | "sent_by_page"> }
/** Who learns from it (`memory-calls.ts`), once memory runs for this Home. */
export const pluginAskedLearners = homeBinding<(asked: PluginAsked) => void>("memory-calls");

/** One AI call of a plugin's was answered: what the person wrote in it is learned from like a message (decision 164). Nothing waits for it, and it fails nothing. */
export function askedOfPlugin(home: string, asked: PluginAsked): void {
  try { pluginAskedLearners.get(home)?.(asked); } catch (error) { hostLog.warn("memory", "call_not_learned", error); }
}
