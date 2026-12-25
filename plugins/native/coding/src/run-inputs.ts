import { CONVERSATION_ATTACHMENT_IMAGE_TYPES } from "@molis-ai/molis-work-contracts/services/materials";
import { AGENT_REASONING_EFFORTS, type AgentImageMaterial, type AgentReasoningEffort, type AgentRunControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_INPUT_KEY_PATTERN, AGENT_INPUT_SOURCES, AGENT_STEER_MODES, type AgentInputSend, type AgentInputSource, type AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { questionAnswer as cardAnswer } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIAL_NOTICE_OFFSETS_SCHEMA, validMaterialNotices } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { noticeFields } from "./words.js";
import { codingWriterAssignments } from "./writers.js";
import type { CodingExecution, CodingModelChoice } from "./routes.js";
import { codingErrors, codingText } from "./words.js";
import { materialSelection, type CodingMaterial } from "./materials.js";

// A queued start can already create a runtime session. Validate the exact incoming blocks before
// queuing, opening the session, reading named files or paying for a summary. The Host checks delivery.
function checkNotices(text: unknown, offsets: unknown): void {
  if (offsets !== undefined && !validMaterialNotices(text as string, offsets as readonly number[])) {
    throw new ActionError("agent.capability_unavailable", "Material notice offsets do not match the input", { kind: "invalid", text_key: "coding.server.invalid-material-offsets" });
  }
}

export function checkRoundNotices(body: Record<string, unknown>): void {
  checkNotices(body.task, body.material_notice_offsets);
  checkNotices(body.origin_task, body.origin_material_notice_offsets);
  const material = body.executor_material as { text?: unknown; material_notice_offsets?: unknown } | undefined;
  if (material) checkNotices(material.text, material.material_notice_offsets);
}

const identity = {
  session_id: { type: "string", minLength: 1, maxLength: 200 },
  run_id: { type: "string", minLength: 1, maxLength: 200 },
} as const;
/** A string the handler's text() accepts: present, within the cap, and not only spaces. */
const words = (maximum: number) => ({ type: "string", minLength: 1, maxLength: maximum, pattern: "\\S" } as const);
const reference = { type: "string", minLength: 1 } as const;
/** A choice question's picks, or the value of any other question: words, a date or a moment as text, a number, picked objects, or nothing. */
const answerItem = { oneOf: [{
  type: "object", required: ["question", "indexes"],
  properties: {
    question: { type: "integer" },
    indexes: { type: "array", items: { type: "integer" } },
    other: { type: "string" },
  },
}, { type: "object", required: ["question", "value"],
  properties: { question: { type: "integer" }, value: { oneOf: [{ type: "string" }, { type: "number" }, { type: "null" }, { type: "array", items: {
    type: "object", required: ["kind", "id", "label"], properties: { kind: reference, id: reference, label: reference } } }] } } }],
} as const;
function controlBranch<const K extends string, const F extends Record<string, unknown>, const R extends readonly (keyof F & string)[]>(kind: K, extra: F, required: R) {
  return {
    type: "object",
    properties: { ...identity, kind: { const: kind }, ...extra },
    required: ["session_id", "run_id", "kind", ...required],
  } as const;
}

/**
 * The page answers with the question card's fields as they hold them (`values`); they become the run's answer here, on the
 * way to the action, read the same way the Host reads the Assistant's card. Anything else passes as it is.
 */
export function controlInput(input: Record<string, unknown>): Record<string, unknown> {
  if (input.kind !== "answer" || input.values === undefined) return input;
  const { values, ...rest } = input, answer = cardAnswer(values);
  if (!answer) throw codingErrors.invalid("An answer is missing", { key: "coding.server.answer-every" });
  return { ...rest, ...answer };
}

/**
 * The published input of coding.runs.control. Each kind names the fields its handler reads, so a call the schema
 * accepts is not later rejected for a field this schema never asked for.
 */
export const codingRunControlInput = {
  oneOf: [
    controlBranch("answer", { pending_id: words(200), pending_revision: { type: "integer", minimum: 1 }, text: { type: "string", pattern: "\\S" } }, ["pending_id", "pending_revision", "text"]),
    controlBranch("answer", {
      pending_id: words(200), pending_revision: { type: "integer", minimum: 1 },
      answers: { type: "array", minItems: 1, items: answerItem },
    }, ["pending_id", "pending_revision", "answers"]),
    controlBranch("steer", { material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA, text: { type: "string", pattern: "\\S" }, source: { enum: [...AGENT_INPUT_SOURCES] }, key: { type: "string", pattern: AGENT_INPUT_KEY_PATTERN },
      mode: { enum: [...AGENT_STEER_MODES] }, require_running: { const: true }, about: words(200), command_prompt: { const: true },
      materials: { type: "array", items: { type: "object" } } }, ["text"]),
    controlBranch("withdraw", { input_id: words(200) }, ["input_id"]),
    controlBranch("stop", {}, []),
    controlBranch("pause", {}, []),
    controlBranch("resume", {}, []),
    controlBranch("switch-model", {
      provider_id: { type: "string", minLength: 1, maxLength: 200 },
      model_id: { type: "string", minLength: 1, maxLength: 200 },
    }, ["provider_id", "model_id"]),
  ],
} as const;

/** What the page sends to start, steer or answer a round, checked before it reaches the Host. */

export function text(value: unknown, label: string, maximum = 200, keepWhitespace = false): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum) throw codingErrors.invalid("Required field is empty or too long", { key: "coding.server.field-invalid", args: { label: codingText(label), maximum } });
  return keepWhitespace ? value : value.trim();
}

/** Keep the whole nonblank field. Command prompts also keep the whitespace the command supplied. */
export function filled(value: unknown, label: string, keepWhitespace = false): string {
  if (typeof value !== "string" || !value.trim()) throw codingErrors.invalid("Required field is empty", { key: "coding.server.field-empty", args: { label: codingText(label) } });
  return keepWhitespace ? value : value.trim();
}

/**
 * The separate worktree the session's rounds run in, when the person chose one (「用这个」): named by the Host's worktree id, the one
 * thing a round is started with. Its path is kept only to show where; a round looks the worktree up again by id.
 */
export interface CodingWorktreeChoice { readonly worktree_id: string; readonly canonical_path: string }

function worktreeChoice(value: unknown): CodingWorktreeChoice {
  const tree = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  if (Object.keys(tree).some(key => key !== "worktree_id" && key !== "canonical_path")
    || typeof tree.worktree_id !== "string" || !tree.worktree_id || tree.worktree_id.length > 200
    || typeof tree.canonical_path !== "string" || !tree.canonical_path.startsWith("/") || tree.canonical_path.length > 4096) throw codingErrors.invalid("Invalid next round configuration", { key: "common.error.invalid" });
  return { worktree_id: tree.worktree_id, canonical_path: tree.canonical_path };
}

const INTENTS: readonly unknown[] = ["discuss", "plan", "parallel", "edit", "execute", "review"];

/** What counts as done, in the words of whoever handed the session its work: kept with it, and told to each of its rounds. */
export const doneWhenKey = (sessionId: string) => `done-when:${sessionId}`;

/** What was saved for the next round, read back. A way of working there is none of any more is nothing chosen. */
export function savedConfiguration(saved: string | null) {
  const value = saved === null ? null : JSON.parse(saved) as { intent?: unknown };
  return INTENTS.includes(value?.intent) ? nextConfiguration(value) : null;
}

/** The next round's saved choices, an empty model being nobody's choice; an effort that is not quick, balanced or deep is dropped, not guessed. */
export function nextConfiguration(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw codingErrors.invalid("Invalid next round configuration", { key: "common.error.invalid" });
  const config = value as Record<string, unknown>;
  if (!INTENTS.includes(config.intent)) throw codingErrors.invalid("Unknown round intent", { key: "common.error.invalid" });
  for (const key of ["provider_id", "model_id", "workspace_id"]) {
    if (typeof config[key] !== "string" || (config[key] as string).length > 1000) throw codingErrors.invalid("Invalid model or workspace selection", { key: "common.error.invalid" });
  }
  // The effort the person chose for the next round; one that is not quick, balanced or deep is dropped, not guessed.
  const effort = (AGENT_REASONING_EFFORTS as readonly unknown[]).includes(config.reasoning_effort) ? { reasoning_effort: config.reasoning_effort as AgentReasoningEffort } : {};
  return { intent: config.intent as string, provider_id: config.provider_id as string,
    model_id: config.model_id as string, workspace_id: config.workspace_id as string, ...effort,
    ...(config.writer_assignments === undefined ? {} : { writer_assignments: codingWriterAssignments(config.writer_assignments) }),
    ...(config.worktree === undefined || config.worktree === null ? {} : { worktree: worktreeChoice(config.worktree) }) };
}

/** A saved budget is informational; validate it before any session fields are committed. */
export function codingBudgetSelection(value: unknown): {tokens:number}|null {
  const tokens = (value as {tokens?:unknown}|null)?.tokens;
  if(value===null||tokens===null)return null;
  if(typeof tokens!=="number"||!Number.isSafeInteger(tokens)||tokens<1)
    throw codingErrors.invalid("Invalid token budget", { key: "coding.server.budget-range" });
  return {tokens};
}

/** Picked objects as a reference question's answer: each a kind, an id and a label as text. */
function pickedObjects(given: unknown[]): Array<{ kind: string; id: string; label: string }> {
  return given.map(item => {
    const { kind, id, label } = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    if (![kind, id, label].every(field => typeof field === "string" && field.length > 0)) throw codingErrors.invalid("Invalid selected reference", { key: "coding.server.pick-shape" });
    return { kind: kind as string, id: id as string, label: label as string };
  });
}

export function questionAnswer(body: Record<string, unknown>): Extract<AgentRunControl, { kind: "answer" }> {
  const pending_id = text(body.pending_id, "coding.field.question");
  const pending_revision = body.pending_revision;
  if (typeof pending_revision !== "number" || !Number.isInteger(pending_revision) || pending_revision < 1) throw codingErrors.invalid("Invalid pending question revision", { key: "coding.server.question-version" });
  if (body.answers === undefined) {
    if (typeof body.text !== "string" || !body.text.trim()) throw codingErrors.invalid("An answer is missing", { key: "coding.server.answer-every" });
    return { kind: "answer", pending_id, pending_revision, text: body.text };
  }
  if (body.text !== undefined || !Array.isArray(body.answers) || body.answers.length < 1) throw codingErrors.invalid("Invalid answer list", { key: "common.error.invalid" });
  const answers = body.answers.map(value => {
    if (!value || typeof value !== "object") throw codingErrors.invalid("Invalid answer list", { key: "common.error.invalid" });
    const { question, indexes, other, value: given } = value as Record<string, unknown>;
    // A question that is not a choice is answered with a value: words, a date or a moment as text, a number, picked objects,
    // or nothing. Only the shape is read here; whether it fits its question (one or several, which kinds) is the Runtime's
    // to judge, and whether the person may hand the objects over is the Host's (S-26).
    if (indexes === undefined && typeof question === "number" && Number.isInteger(question)) {
      if (Array.isArray(given) && other === undefined) return { question, value: pickedObjects(given) };
      if (!(given === null || typeof given === "string" || typeof given === "number" && Number.isFinite(given)) || other !== undefined) throw codingErrors.invalid("Answer does not match the question", { key: "coding.server.answer-shape" });
      return { question, value: given as string | number | null };
    }
    if (typeof question !== "number" || !Number.isInteger(question) || !Array.isArray(indexes)
      || !indexes.every(index => typeof index === "number" && Number.isInteger(index))
      || other !== undefined && typeof other !== "string") throw codingErrors.invalid("Invalid question or choice index", { key: "common.error.invalid" });
    return { question, indexes: indexes as number[], ...(other === undefined ? {} : { other: other as string }) };
  });
  return { kind: "answer", pending_id, pending_revision, answers };
}

/** The model chosen for a round, which must be able to run now; none when nobody chose one, and the Host goes by the person's default. */
export function chosenModel(models: CodingExecution["models"], body: Record<string, unknown>): CodingModelChoice | null {
  if (body.provider_id !== "" || body.model_id !== "") return models.requireChoice(body.provider_id, body.model_id);
  models.requireDefault();
  return null;
}

/** The reasoning effort a round is started with: one of the three, and only for a model marked as taking one. */
export function chosenEffort(body: Record<string, unknown>, model: CodingModelChoice | null): AgentReasoningEffort | undefined {
  const effort = body.reasoning_effort === undefined || body.reasoning_effort === "" ? undefined : String(body.reasoning_effort);
  if (effort !== undefined && (!(AGENT_REASONING_EFFORTS as readonly string[]).includes(effort) || model && !model.reasoning_effort)) throw codingErrors.invalid("Unsupported reasoning effort", { key: "coding.server.effort" });
  return effort as AgentReasoningEffort | undefined;
}

/** A supplement goes to the Agent Host's `agent.inputs.send`, taking one back to `agent.inputs.withdraw`; every other control to the round's own control. */
export type CodingRunControl = AgentRunControl | { kind: "steer"; send: AgentInputSend; materials: CodingMaterial[] } | { kind: "withdraw"; input_id: string };

/**
 * A control the person sends to the round. A switch names only a model the Host offers this plugin; whether the round
 * can carry it is the Host's check. A supplement's source, key, mode and `about` were checked against the action's schema; its
 * key is the page's, so one sent again after a lost answer is the same supplement to the runtime. A correction names the
 * input it is about; what changes is in its words (specs/ai-input-receipts D34). `host`: the Host relaying words the
 * person did not write (a page's own wording), which the round keeps as a note, never as theirs (BL-144).
 */
export async function runControl(body: Record<string, unknown>, models: () => Promise<readonly CodingModelChoice[]>): Promise<CodingRunControl> {
  if (body.kind === "answer") return questionAnswer(body);
  if (body.kind === "steer") {
    checkNotices(body.text, body.material_notice_offsets);
    return { kind: "steer", materials: materialSelection(body.materials ?? []), send: { text: filled(body.text, "coding.field.supplement", body.command_prompt === true || body.material_notice_offsets !== undefined),
    ...noticeFields(body.material_notice_offsets),
    ...(typeof body.source === "string" ? { source: body.source as AgentInputSource } : {}),
    ...(typeof body.key === "string" ? { key: body.key } : {}), ...(typeof body.mode === "string" ? { mode: body.mode as AgentSteerMode } : {}),
    ...(body.require_running === true ? { require_running: true as const } : {}),
    ...(typeof body.about === "string" ? { about: body.about } : {}) } };
  }
  if (body.kind === "withdraw") return { kind: "withdraw", input_id: text(body.input_id, "coding.field.supplement-ref") };
  // The person stops this reply. Sub-tasks it left in the background go on, and each can be stopped on its own (the user, 2026-12-22).
  if (body.kind === "stop") return { kind: "stop", reply_only: true };
  if (body.kind === "pause" || body.kind === "resume") return { kind: body.kind };
  if (body.kind === "switch-model") {
    const model = (await models()).find(entry => entry.provider_id === body.provider_id && entry.model_id === body.model_id);
    if (!model) throw new ActionError("actions.model_required", "Switch target is not an available model", { text_key: "common.error.model-required" });
    return { kind: "switch-model", provider_id: model.provider_id, model_id: model.model_id };
  }
  throw codingErrors.invalid("Unknown round control", { key: "common.error.invalid" });
}

/** A round's pictures as the page sends them: references the upload gave, checked again by the Agent Host as this installation's own. */
export function roundImages(value: unknown): AgentImageMaterial[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw codingErrors.invalid("Invalid image reference", { key: "coding.server.image-reference" });
  return value.map(item => {
    const one = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const attachment = one.attachment as AgentImageMaterial["attachment"] | undefined;
    if (!attachment || typeof attachment !== "object" || typeof attachment.subject?.kind !== "string" || typeof attachment.subject?.id !== "string" || attachment.pin?.mode !== "current")
      throw codingErrors.invalid("Invalid image reference", { key: "coding.server.image-reference" });
    const media_type = text(one.media_type, "coding.field.image", 100);
    if (!(CONVERSATION_ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(media_type)) throw codingErrors.invalid("Unsupported image type", { key: "coding.server.image-only" });
    return { material_id: text(one.material_id, "coding.field.image", 200), title: filled(one.title, "coding.field.image"), media_type,
      attachment: { subject: { kind: attachment.subject.kind, id: attachment.subject.id }, pin: { mode: "current", read_revision: String(attachment.pin.read_revision) } } };
  });
}
