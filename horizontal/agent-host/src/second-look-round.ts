import { randomUUID } from "node:crypto";
import { hostToolWithin, SECOND_LOOK_ROLE_ID, SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentRoundOver, type AgentRunRef, type AgentRunView, type AgentSessionOwner, type AgentSessionRef, type AgentStartExecution, type AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_LOOK_RESULT_SCHEMA, type AgentLookResult } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import type { AgentHost, AgentStartAuthority } from "./index.js";
import type { AgentDeclaration, AgentRole } from "./rounds/going-on.js";
import { SECOND_LOOK, SECOND_LOOK_AGAIN } from "./run-prompts.js";

/** What a look may hold, for what it needs to see: it reads, and runs what shows whether something holds. Nothing here changes a file, asks the person or hands work out. */
const LOOKS_WITH = ["context-remaining", "read-file", "list", "search", "find-symbol", "run-command"] as const;

/** The role a look is made as: the platform's own, or with the prompts and Skills of the one the plugin named, and no tool either it or the round whose work it is lacks. */
export function lookRole(manifest: AgentDeclaration, round: { readonly host_tools: readonly string[]; readonly execution: AgentRole["execution"] }): AgentRole | undefined {
  const asked = manifest.conversation.second_look;
  if (!asked) return undefined;
  const like = manifest.roles.find(role => role.role_id === asked.role_id), tools = LOOKS_WITH.filter(tool => round.host_tools.includes(tool) && (!like || like.host_tools.includes(tool)));
  const execution = tools.every(tool => hostToolWithin(tool, "read-only")) ? "read-only" : round.execution;
  return { role_id: SECOND_LOOK_ROLE_ID, name: SECOND_LOOK_ROLE_ID, execution, prompts: like ? [...like.prompts ?? []] : [], ...(like?.skills ? { skills: like.skills } : {}),
    host_tools: [...tools, SUBMIT_RESULT_TOOL], result_schema: AGENT_LOOK_RESULT_SCHEMA };
}

/**
 * Asks another AI to look over what a round's work changed (115-8): a conversation of its own beside the round's, which the person is not asked
 * anything in and nothing goes on from. It is given the changes and the person's words, never what the round said or thought.
 */
export function secondLooker(host: AgentHost, runtimeId: string, owner: AgentSessionOwner, session: AgentSessionRef, given: AgentStartAuthority, role: AgentRole,
  like: Pick<AgentStartRequest, "directory" | "model_selection" | "reasoning_effort">, pieces_of_work: NonNullable<AgentStartExecution["pieces_of_work"]>): NonNullable<AgentStartExecution["secondLook"]> {
  // What the call that started the round carried is that round's: the person's words in it, what goes with its task, who was there, the side panel and what it remembers of them.
  const { original_input: _words, round_instructions: _told, executor_task: _task, startedBy: _starter, sidePanel: _panel, sidePanelOff: _off, turn_context: _context, saw_pick: _pick, goes_on: _goes, handing: _handing,
    delivered_questions: _questions, caller_tells: _tells, memory: _memory, undone: _undone, disposeDispatch: _dispose, work: _work, childSlot: _slot, call_id: _call, beforeStart: _before, assertBeforeStart: _assert, ...rest } = given;
  const adapter = host.adapter(runtimeId);
  return async ({ again, materials, refuse, signal, began }) => {
    const activityOf = async (run: AgentRunRef) => (await adapter.read(run)).activity;
    const authority: AgentStartAuthority = { ...rest, manifest: { ...given.manifest, roles: [...given.manifest.roles, role] }, one_call: true, nobody_there: true, pieces_of_work, task_instruction: again ? SECOND_LOOK_AGAIN : SECOND_LOOK,
      refuseResult: async (result, run) => refuse(result as unknown as AgentLookResult, await activityOf(run)), assertBeforeStart: () => { signal.throwIfAborted(); given.assertBeforeDispatch?.(); } };
    let run: AgentRunRef | undefined;
    try {
      const at = again ? { runtime_id: runtimeId, session_id: again } : await host.createSession(runtimeId, { ...owner, title: role.name, role_id: role.role_id, asked_in: session.session_id, ...(like.directory ? { directory: like.directory } : {}) }, authority);
      // What is handed in is read by the person, and a tool's arguments do not follow the reply's language by themselves.
      const task = `${again ? "Look at what was done about your findings." : "Look over these changes."}${given.reply_language ? ` Hand in every sentence in ${given.reply_language.name}.` : ""}`;
      run = (await host.start(runtimeId, { ...owner, session: at, role_id: role.role_id, ...like, auto_skills: false, action_gateway: false, queued: "carry", task,
        original_input: { input_id: randomUUID(), text: task, written_by: "host", occurred_at: new Date().toISOString() }, text_materials: [...materials] }, authority)).ref;
      await began(run);
      const view = await over(run, signal);
      if (signal.aborted) return { missing: "stopped" };
      if (view.phase !== "completed") return { missing: "failed" };
      return view.submitted_result ? { result: view.submitted_result as unknown as AgentLookResult, activity: view.activity } : { missing: "no-result" };
    } catch {
      return { missing: signal.aborted ? "stopped" : "failed" };
    }
  };

  /** The end of the look, which the end of the round it is made for brings about at once. */
  function over(run: AgentRunRef, signal: AbortSignal): Promise<AgentRunView> {
    return new Promise((resolve, reject) => {
      let off: (() => void) | undefined, done = false;
      const stop = () => { void adapter.control(run, { kind: "cancel" }).catch(() => undefined); };
      const settle = (view: AgentRunView) => {
        if (done || !agentRoundOver(view)) return;
        done = true;
        signal.removeEventListener("abort", stop);
        queueMicrotask(() => off?.());
        resolve(view);
      };
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      try { off = adapter.observe(run, settle); } catch (error) { signal.removeEventListener("abort", stop); reject(error); }
    });
  }
}
