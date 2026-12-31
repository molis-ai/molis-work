import type { Runtime } from "@prologue/sdk";
import { GATEWAY_FEEDBACK, toolReply } from "../gateway-prompts.js";
import { mayWriteFiles } from "../tool-catalog.js";
import type { RoundState } from "./prologue-node-kit.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

/** Sending a helper off changes nothing yet: what it does is asked about in its own name. Ending a command that runs there changes nothing more. */
const CHANGES_NOTHING: ReadonlySet<string> = new Set(["dispatch-subagent", "command-stop"]);

/**
 * While another AI tool on this computer changes a folder for a part it was handed (`DispatchSlots.aloneAt`), no round changes a file or runs a command
 * there, its helpers and those of any other conversation included: one at a time changes a folder (S-agent-handover). Reading goes on. Asked at each
 * call, so a round that was under way as the tool began is held to it as well.
 */
export function registerFolderAlone({ runtime, index, state, alone }: { readonly runtime: Runtime; readonly index: Pick<SessionIndexStore, "read">; readonly state: Pick<RoundState, "activeRuns">; alone(workspace_id: string): boolean }): void {
  runtime.hooks.register({ id: "molis-folder-alone", event: "tool-before", blocking: true, handler: async ({ toolName, origin }) => {
    if (!toolName || CHANGES_NOTHING.has(toolName) || !mayWriteFiles(toolName) || !origin?.session || !origin.run) return { kind: "allow" };
    let saved = await index.read(origin.session), run: string | undefined = origin.run;
    // A helper works where the round that sent it off does, unless it has a folder of its own.
    while (saved?.parent_run && !saved.attempts.find(attempt => attempt.run_id === run)?.frozen.directories) { run = saved.parent_run.run_id; saved = await index.read(saved.parent_run.session_id); }
    const at = saved?.attempts.find(attempt => attempt.run_id === run)?.frozen.directories?.execution;
    return at?.kind === "folder" && alone(at.workspace_id) ? { kind: "deny", why: toolReply(GATEWAY_FEEDBACK.folderAlone, state.activeRuns.get(origin.run)?.selectPrompt) } : { kind: "allow" };
  } });
}
