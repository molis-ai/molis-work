import { randomUUID } from "node:crypto";
import { askingNobody, setOffByItself } from "@molis-ai/molis-work-contracts/platform/actions";
import { hostToolWithin, SECOND_LOOK_ROLE_ID, SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { agentRoundOver, type AgentRunRef, type AgentRunView, type AgentSessionOwner, type AgentSessionRef, type AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_LOOK_RESULT_SCHEMA, AGENT_REFUTE_RESULT_SCHEMA, type AgentLooker, type AgentLookPart, type AgentLookResult, type AgentRefuteResult } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { composePrompt, fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { shownBy, withPrinted } from "./checks/second-look.js";
import type { AgentHost, AgentStartAuthority } from "./index.js";
import { startedLike, withDefaults, type AgentDeclaration, type AgentRole } from "./rounds/going-on.js";
import { LOOK_ANGLES, SECOND_LOOK, SECOND_LOOK_AGAIN, SECOND_LOOK_AGAIN_TASK, SECOND_LOOK_ANGLE, SECOND_LOOK_LANGUAGE, SECOND_LOOK_REFUTE, SECOND_LOOK_REFUTE_TASK, SECOND_LOOK_TASK } from "./run-prompts.js";

/** What a look may hold, for what it needs to see: it reads, and runs what shows whether something holds. Nothing here edits a file, asks the person or hands work out. */
const LOOKS_WITH = ["context-remaining", "read-file", "list", "search", "find-symbol", "run-command"] as const;

/** The role a look is made as: the platform's own, or with the prompts of the one the plugin named, and no tool either it or the round whose work it is lacks. */
export function lookRole(manifest: AgentDeclaration, round: { readonly host_tools: readonly string[]; readonly execution: AgentRole["execution"] }): AgentRole | undefined {
  const asked = manifest.conversation.second_look;
  if (!asked) return undefined;
  const like = manifest.roles.find(role => role.role_id === asked.role_id), tools = LOOKS_WITH.filter(tool => round.host_tools.includes(tool) && (!like || like.host_tools.includes(tool)));
  const execution = tools.every(tool => hostToolWithin(tool, "read-only")) ? "read-only" : round.execution;
  return { role_id: SECOND_LOOK_ROLE_ID, name: SECOND_LOOK_ROLE_ID, execution, prompts: like ? [...like.prompts ?? []] : [], host_tools: [...tools, SUBMIT_RESULT_TOOL], result_schema: AGENT_LOOK_RESULT_SCHEMA };
}

const ASKED_AS = { whole: SECOND_LOOK, again: SECOND_LOOK_AGAIN, refute: SECOND_LOOK_REFUTE, angle: SECOND_LOOK_ANGLE } as const;
/** What it is asked to do: one that looks from an angle is told which. */
const taskFor = (part: AgentLookPart) => part === "whole" ? SECOND_LOOK_TASK : part === "again" ? SECOND_LOOK_AGAIN_TASK : part === "refute" ? SECOND_LOOK_REFUTE_TASK : LOOK_ANGLES[part];

/**
 * Asks another AI to look over what a round's work changed (115-8): a conversation of its own beside the round's, which the person is not asked
 * anything in and nothing goes on from. It is given the changes and the person's words, never what the round said or thought.
 */
export function secondLooker(host: AgentHost, runtimeId: string, owner: AgentSessionOwner, session: AgentSessionRef, given: AgentStartAuthority, { conversation: rules }: AgentDeclaration, role: AgentRole,
  pieces_of_work: NonNullable<AgentStartExecution["pieces_of_work"]>): AgentLooker {
  // What the call that started the round carried is that round's: the person's words in it, what goes with its task, who was there, the side panel, what it remembers of them,
  // and the round that handed it its work, whose tools the role above is held to already.
  const { original_input: _words, round_instructions: _told, executor_task: _task, startedBy: _starter, sidePanel: _panel, sidePanelOff: _off, turn_context: _context, saw_pick: _pick, goes_on: _goes, handing: _handing,
    delivered_questions: _questions, caller_tells: _tells, memory: _memory, undone: _undone, disposeDispatch: _dispose, work: _work, childSlot: _slot, call_id: _call, within: _within, beforeStart: _before, assertBeforeStart: _assert, ...rest } = given;
  // So is what the plugin gives its own rounds to read and holds their goals to.
  const { second_look: _look, materials_action: _materials, done: _done, ...conversation } = given.manifest.conversation ?? {};
  const others = given.manifest.roles.filter(one => one.role_id !== role.role_id), adapter = host.adapter(runtimeId);
  const manifestFor = (part: AgentLookPart) => ({ ...given.manifest, conversation, roles: [...others, part === "refute" ? { ...role, result_schema: AGENT_REFUTE_RESULT_SCHEMA } : role] });
  return { wanted: () => given.looksWanted?.() !== false, look: async ({ of, session_id, part, materials, refuse, signal, opened, began }) => {
    const authority: AgentStartAuthority = { ...rest, manifest: manifestFor(part), one_call: true, nobody_there: true, pieces_of_work, task_instruction: ASKED_AS[part === "whole" || part === "again" || part === "refute" ? part : "angle"],
      // A model can answer before the start has: its round is on record only once that is over.
      refuseResult: async (result, run) => { await starting; return refuse(result as unknown as AgentLookResult | AgentRefuteResult, (await adapter.read(run)).activity); },
      // Asked as the round itself was before it started: a plugin whose leave to run Agents was taken back since has none run for it here either.
      assertBeforeStart: () => { signal.throwIfAborted(); given.assertBeforeDispatch?.(); given.assertMayStart?.(); } };
    let run: AgentRunRef | undefined, starting: Promise<unknown> | undefined;
    try {
      signal.throwIfAborted();
      // In the round's place and on the model the person has it on by now.
      const { directory, model_selection, reasoning_effort } = startedLike(await adapter.read(of), rules);
      // One the Host went away in the middle of would first have to be closed by the person, who sees it nowhere: another is opened in its place.
      const there = session_id !== undefined && await adapter.readSession({ runtime_id: runtimeId, session_id }).then(view => !view.recovery, () => false);
      const at = !there ? await host.createSession(runtimeId, { ...owner, title: role.name, role_id: role.role_id, asked_in: session.session_id, looks_over: session.session_id, ...(directory ? { directory } : {}) }, authority) : { runtime_id: runtimeId, session_id: session_id! };
      await opened(at.session_id);
      const task = composePrompt(taskFor(part).body, ...(given.reply_language ? [fillPrompt(SECOND_LOOK_LANGUAGE.body, { language: given.reply_language.name })] : []));
      const started = host.start(runtimeId, { ...owner, session: at, role_id: role.role_id, ...(directory ? { directory } : {}), ...(model_selection ? { model_selection } : {}), ...(reasoning_effort ? { reasoning_effort } : {}), auto_skills: false, action_gateway: false, queued: "carry", task,
        original_input: { input_id: randomUUID(), text: task, written_by: "host", occurred_at: new Date().toISOString() }, text_materials: [...materials] }, authority);
      starting = started;
      run = (await started).ref;
      await began(run);
      const view = await over(run, signal);
      if (signal.aborted) return { missing: "stopped" };
      if (view.phase !== "completed") return { missing: "failed", ...(view.stop_category ? { stop_category: view.stop_category } : {}) };
      if (!view.submitted_result) return { missing: "no-result" };
      const result = view.submitted_result as unknown as AgentLookResult | AgentRefuteResult, { run_id } = run;
      return { result, activity: "findings" in result ? await withPrinted(view.activity, shownBy(result.findings, view.activity), call_id => adapter.readCommandOutput(at, { run_id, call_id })) : view.activity };
    } catch {
      // Nobody waits for it any more.
      if (run) await adapter.control(run, { kind: "cancel" }).catch(() => undefined);
      return { missing: signal.aborted ? "stopped" : "failed" };
    }
  } };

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

/** The looker for work that is over, which the person asks for: held to what the round whose work it is was held to, under the plugin's leave as it is now. */
export async function lookerFor(host: AgentHost, owner: AgentSessionOwner, session: AgentSessionRef, run: AgentRunRef, given: AgentStartAuthority): Promise<AgentLooker | undefined> {
  const manifest = withDefaults(given.manifest), { frozen } = await host.adapter(session.runtime_id).read(run), role = lookRole(manifest, frozen);
  return role && secondLooker(host, session.runtime_id, owner, session, given, manifest, role, askingNobody(setOffByItself(given.pieces_of_work)));
}
