import { joinMaterialText, type MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginActionClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { QUESTION_REASK, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { codingMaterialKey, materialSelection, savedMaterials } from "./materials.js";
import { codingData } from "./model-data.js";
import { roundChecks } from "./round-checks.js";
import { writeCheckIds } from "./write-checks.js";
import { noticeFields, requestWords } from "./words.js";
import { planExecutionTask, type CodingFixedPlan } from "./plans.js";
import { reaskMaterial } from "./interaction-data.js";
import { type CodingRound, lastSuccessfulCheck, readRound, roundTaskText } from "./rounds.js";
import { filled, roundImages, text } from "./run-inputs.js";
import type { CodingSessionRecord } from "./store.js";
import { codingErrors, codingText } from "./words.js";

/** What the model is asked when the page's 「接着做」 starts a round: the page's request, in no words of the person's. */
const BOARD_GO_ON = JSON.stringify({ source: "task-board", written_by: "page", request: "Go on with this conversation's task board: do the steps on it that are still open and yours, in their order." });
/** The same press where the board has nothing for the AI: the person has just said what became of a write, and the Host states that answer itself. */
const ANSWERED_GO_ON = JSON.stringify({ source: "outcome-answer", written_by: "page", request: "The person has said what became of the change whose outcome was unknown. Go on with what is left of their request; do not repeat a change that happened." });

function continuedOriginal(body: Record<string, unknown>, sessionId: string | null) {
  if (body.continued_from === undefined) return undefined;
  const value = body.continued_from;
  if (!isRecord(value)) throw codingErrors.invalid("Session has no run to verify", { key: "coding.server.no-run-record" });
  const ref = value as Record<string, unknown>;
  if (Object.keys(ref).some(key => key !== "session_id" && key !== "run_id") || ref.session_id !== sessionId
    || typeof ref.run_id !== "string" || !ref.run_id || ref.run_id.length > 200) throw codingErrors.invalid("Session has no run to verify", { key: "coding.server.no-run-record" });
  return { session_id: sessionId!, run_id: ref.run_id };
}

/**
 * `resume: "from-stop"`: the round goes on from where `continued_from` stopped. Its task is that round's own; what that round
 * did is the Agent Host's to state, from its own records, when the round starts (agent-host continuation-facts.ts).
 */
function resumesFromStop(body: Record<string, unknown>, continued: boolean): boolean {
  if (body.resume === undefined) return false;
  if (body.resume !== "from-stop" || !continued || body.task !== undefined || body.material_notice_offsets !== undefined
    || body.rerun_check !== undefined || body.project_check !== undefined || body.reask !== undefined) throw codingErrors.invalid("Session has no run to verify", { key: "coding.server.no-run-record" });
  return true;
}

/**
 * The person's original, this round's opening, and the text a person sees can all be different.
 * A skill change repeats the opening before fresh skills and history are attached. It never
 * authorizes repeating a confirmed plan, an assignment, a consumed answer or a separate handover.
 */
export async function roundOpening(context: PluginStartContext, actions: PluginActionClient, record: CodingSessionRecord,
  body: Record<string, unknown>, plan: CodingFixedPlan | null, drafts: Readonly<Record<string, unknown>>) {
  const continued_from = continuedOriginal(body, record.runtime_session_id);
  const check = !!continued_from && (body.rerun_check !== undefined || body.project_check === true);
  const repeat = body.repeat_run_id !== undefined;
  const fromStop = resumesFromStop(body, !!continued_from);
  const prior = continued_from ?? (repeat && record.runtime_session_id
    ? { session_id: record.runtime_session_id, run_id: text(body.repeat_run_id, "coding.field.continued-run") } : undefined);
  const stored = prior && readRound(context.services?.storage, prior);
  const source = prior && (repeat || check || !stored)
    ? await actions.invoke(agent.readRun, [{ runtime_id: record.runtime_id, session_id: prior.session_id }, prior]) : undefined;
  if ((repeat || check) && (!prior || source?.ref.session_id !== prior.session_id || source.ref.run_id !== prior.run_id))
    throw codingErrors.invalid("Original round request is missing", { key: "coding.turn.request-unavailable" });
  // The Host original on a continuation belongs to its parent. Without our receipt it cannot recreate the operation.
  if (repeat && (stored?.replay?.unavailable || !stored && (source?.frozen.continued_from || source?.frozen.execution_plan
    || source?.frozen.image_materials?.length || source?.frozen.text_materials.length)))
    throw codingErrors.invalid("Cannot replay the original round", { key: "coding.turn.redo-unavailable" });
  const previous = stored ? roundTaskText({ round: stored }) : source ? roundTaskText(source) : undefined;
  if (repeat && !previous?.text) throw codingErrors.invalid("Original round request is missing", { key: "coding.turn.request-unavailable" });
  if (fromStop && !previous?.text.trim()) throw codingErrors.invalid("Original task is missing", { key: "coding.server.continue-missing-task" });
  // Repeating a round that went on from a stop goes on from that same stop again: the Host states that round's record afresh.
  const resumedFrom = fromStop ? continued_from : repeat && stored?.replay?.resume_from && record.runtime_session_id
    ? { session_id: record.runtime_session_id, run_id: stored.replay.resume_from } : undefined;

  const planned = plan && planExecutionTask(context, record.runtime_session_id, plan.source);
  // A check and its replays use the same source. Neither a missing call nor a changed receipt can switch its scope.
  const replayedCheck = !planned && (repeat || fromStop) ? stored?.replay?.read_check : undefined;
  const ref = check ? continued_from : replayedCheck && prior && { session_id: prior.session_id, run_id: replayedCheck.run_id };
  const checked = check ? source : ref && await actions.invoke(agent.readRun, [{ runtime_id: record.runtime_id, session_id: ref.session_id }, ref]);
  let readCheck: NonNullable<CodingRound["replay"]>["read_check"], evidence: MaterialText | undefined;
  if (ref) {
    const changed = () => codingErrors.invalid("Check record changed", { key: "coding.round.card.check-changed" });
    if (!checked || checked.ref.session_id !== ref.session_id || checked.ref.run_id !== ref.run_id) throw changed();
    const previousCommand = replayedCheck?.command;
    const call = check ? body.rerun_check : previousCommand?.call_id;
    if (call === undefined) {
      if (writeCheckIds(checked).length || !roundChecks({ ...checked, write_checks: [] }).none) throw changed();
      readCheck = { run_id: ref.run_id };
      evidence = codingData("project_check", { operation: "read_only_check", run: ref });
    } else {
      const item = lastSuccessfulCheck(checked.activity)?.receipt;
      if (!item || item.call_id !== call || previousCommand && (previousCommand.name !== item.name || previousCommand.target !== item.target)) throw changed();
      readCheck = { run_id: ref.run_id, command: { name: item.name, call_id: item.call_id, target: item.target } };
      evidence = codingData("previous_check", {
        operation: "read_only_check", run: ref, call_id: item.call_id, tool: item.name, target_summary: item.target,
      });
    }
  }
  const question = check || planned ? undefined : repeat ? stored?.replay?.reask : body.reask;

  // Session selections are current. A one-time pick cannot be re-granted by a run id, or silently omitted. What the person named with @
  // for the round repeated, or continued from where it stopped, goes again with them, each read as it is now; a check or a reask takes none.
  // Those carried picks are the earlier round's, never required: the start leaves out one that cannot be read now (`carriedMentions`).
  const saved = savedMaterials(context, record.session_id);
  const sent = body.materials === undefined ? saved : materialSelection(body.materials);
  const named = (repeat || continued_from) && !readCheck && question === undefined ? stored?.replay?.mentions ?? [] : [];
  const sentKeys = new Set(sent.map(codingMaterialKey));
  const carriedMentions = materialSelection(named).filter(pick => !sentKeys.has(codingMaterialKey(pick)));
  const selectedMaterials = [...sent, ...carriedMentions];
  const held = new Set(saved.map(codingMaterialKey)), selected = new Set(selectedMaterials.map(codingMaterialKey));
  if (repeat && stored?.replay?.required_materials?.some(key => !selected.has(key))) throw codingErrors.invalid("Cannot replay the original round", { key: "coding.turn.redo-unavailable" });
  const mentions = selectedMaterials.filter(pick => pick.changed === "read-latest");
  const temporary = selectedMaterials.filter(pick => pick.changed !== "read-latest").map(codingMaterialKey).filter(key => !held.has(key));
  const reask = question === undefined ? undefined : await reaskMaterial(drafts, record, question, actions);
  const opening: MaterialText = evidence ?? (planned && body.continue_plan_of === undefined ? planned
    // One that took up a wait or an answer was told only of that: done again, it is told the task with it.
    : repeat ? stored?.replay?.opening ? stored.resumes ? joinMaterialText(previous!, "\n\n", stored.replay.opening) : stored.replay.opening : previous!
    : fromStop ? previous!
    : body.reask !== undefined ? { text: QUESTION_REASK.task }
    : body.board_go_on === true ? { text: BOARD_GO_ON }
    : body.board_go_on === "answered" ? { text: ANSWERED_GO_ON }
    : { text: filled(body.task, "coding.field.task", body.command_prompt === true || body.material_notice_offsets !== undefined), ...noticeFields(body.material_notice_offsets) });
  const origin = readCheck || body.reask !== undefined ? opening : previous ?? planned ?? opening;
  const request = reask ? codingText("coding.turn.ask-again")
    : body.board_go_on === true ? codingText("common.board.go-on-words")
    : body.board_go_on === "answered" ? codingText("common.board.go-on-checked")
    : readCheck ? codingText("coding.round.card.rerun-check") : stored?.origin_task ?? plan?.source.task ?? requestWords(origin);
  const line = check ? undefined : repeat ? stored?.continues?.line : body.continuation_line === undefined || !continued_from
    ? undefined : text(body.continuation_line, "coding.field.task", 500);
  // Only attachment references survive. The Host verifies them under this installation's current authority.
  const image_materials = roundImages(repeat ? stored?.replay?.images : body.images);
  const replay: NonNullable<CodingRound["replay"]> = {
    ...(opening !== origin ? { opening } : {}),
    ...(reask ? { reask: reask.reference } : {}),
    ...(readCheck ? { read_check: readCheck } : {}),
    ...(resumedFrom ? { resume_from: resumedFrom.run_id } : {}),
    ...(image_materials.length ? { images: image_materials } : {}),
    ...(temporary.length ? { required_materials: temporary } : {}),
    ...(mentions.length ? { mentions } : {}),
    ...(planned || body.executor_material !== undefined || body.resume_answer !== undefined ? { unavailable: true } : {}),
  };
  const receipt: CodingRound = { request, origin_task: request,
    ...(origin.material_notice_offsets?.length || origin.text !== request ? { model_origin: origin } : {}),
    ...(Object.keys(replay).length ? { replay } : {}),
    ...(line ? { continues: { line } } : {}),
    ...(repeat && stored?.resumes ? { resumes: stored.resumes } : {}) };
  return { opening, checkSource: checked?.frozen, continued_from: continued_from ?? resumedFrom,
    resume: resumedFrom ? "from-stop" as const : undefined, receipt, reask, image_materials, selectedMaterials, carriedMentions };
}
