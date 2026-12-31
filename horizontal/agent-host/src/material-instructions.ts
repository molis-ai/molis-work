import { MATERIALS_NOTICE, validMaterialNotices, type MaterialNotices, type PromptUse, fencedMaterialText, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS, AGENT_TEXT_MATERIAL_ID_CHARS, AGENT_INLINE_MATERIAL_TITLE_CHARS, agentTextMaterialContent, planTextMaterial, type AgentStartRequest, type AgentTextMaterial, type AgentHostNoteFacts, type AgentRunView, type AgentRuntimeAdapter, type AgentSessionRef, type AgentSessionView, type AgentOriginalInputDraft } from "@molis-ai/molis-work-contracts/services/agent-host";
import { promptErrors } from "@molis-ai/molis-work-contracts/services/prompts";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { AgentPromptResolver, AgentStartAuthority } from "./index.js";
import type { MaterialDispatch, MaterialSpan, SelectPrompt, promptDispatch } from "./model-dispatch.js";
import { agentErrors } from "./errors.js";
import { createHash, randomUUID } from "node:crypto";
import { personalInputText, type AgentInputSend, type AgentInputSendRequest } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AgentExecutionReminderFacts } from "@molis-ai/molis-work-contracts/services/agent-execution-reminders";
import { promptHash, fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { SUPPLEMENT_FILES, SUPPLEMENT_READER } from "./run-prompts.js";
import type { HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { assertMaterialRef } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";

/** A selected prompt is data. Assemble it last to measure its escaped value without searching authored text. */
export function promptBody<T extends object>(header: T, body: string, use: PromptUse) {
  const value = Object.freeze({ ...header, body });
  const text = JSON.stringify(value);
  // The closing quote and brace are not part of the body.
  const span: MaterialSpan = { start: JSON.stringify({ ...header, body: "" }).length - 2, end: text.length - 2, use };
  return { value, text, span };
}

interface PromptRead {
  readonly notice: number;
  readonly span: MaterialSpan;
  assertCurrent(): void;
}

// Only a scoped Host read can mark its own result. A plugin returning identical JSON has no marker.
const reads = new WeakMap<object, PromptRead>();

const noticeWidth = JSON.stringify(MATERIALS_NOTICE.body).length - 2;

export function promptReadResult<T extends object>(header: T, body: string, use: PromptUse, assertCurrent: () => void) {
  const { value, span } = promptBody({ ...header, notice: MATERIALS_NOTICE.body }, body, use);
  reads.set(value, { notice: JSON.stringify({ ...header, notice: "" }).length - 2, span, assertCurrent });
  return value;
}

/** The read result may be delivered whole or page by page. A pointer alone selects nothing. */
export function promptReadDelivery(value: unknown, select?: SelectPrompt, dispatch?: MaterialDispatch) {
  const read = value && typeof value === "object" ? reads.get(value) : undefined;
  if (!read) return;
  const { notice, span, assertCurrent } = read;
  return { assertCurrent, include(start: number, end: number) {
    if (start >= end) return;
    if (start < notice + noticeWidth && end > notice) select?.(MATERIALS_NOTICE);
    dispatch?.replay([span], start, end);
  } };
}

/** Validate a supplied coordinate only. Do not search someone's text for evidence of a platform instruction. */
function verifiedNotices(text: string, offsets: MaterialNotices["material_notice_offsets"]): readonly number[] {
  if (!validMaterialNotices(text, offsets)) throw agentErrors.capability_unavailable("Material notice offsets do not match the submitted text", { key: "common.error.invalid" });
  return offsets ?? [];
}

/** Keep attribution separate from the user channel. Splitting a long block changes coordinates,
 * never the original or the identity of its registered clauses. A null block denotes the task. */
export function materialInstructions(request: AgentStartRequest, authority: AgentStartAuthority, resolver: AgentPromptResolver | undefined,
  dispatch: ReturnType<typeof promptDispatch>): AgentTextMaterial[] {
  let notice: PromptUse | undefined;
  const noticeUse = () => {
    if (!resolver) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
    return notice ??= resolver.inForce(MATERIALS_NOTICE.owner_id, MATERIALS_NOTICE.prompt_id, MATERIALS_NOTICE).use;
  };
  const notices = verifiedNotices(request.task, request.material_notice_offsets);
  const source = authority.executor_task;
  if (source) {
    // Align by an authenticated, complete task, even when the executor prepends its own structured material.
    const starts = request.task === source.text ? [0] : notices.map(at => at - source.offset);
    const base = starts.find(at => at >= 0 && request.task.startsWith(source.text, at));
    if (base !== undefined) {
      for (const { start, end, use } of source.spans) dispatch.tagMaterial(null, base + start, base + end, use);
    }
  }
  for (const at of notices) {
    dispatch.tagMaterial(null, at, at + MATERIALS_NOTICE.body.length, noticeUse());
  }
  const materials = request.text_materials ?? [];
  const reserved = new Set(materials.map(item => item.material_id));
  if (reserved.size !== materials.length) throw agentErrors.capability_unavailable("Duplicate text material selection", { key: "workbench.agent-host.error.materials-duplicate" });
  if (authority.prompt_materials?.length) {
    const supplied = new Map(materials.map(item => [item.material_id, item]));
    for (const { material_id, start, end, use } of authority.prompt_materials) {
      const item = supplied.get(material_id);
      if (!item || item.instruction_prompt_id || start < 0 || start >= end || end > item.text.length) {
        throw agentErrors.capability_unavailable("Character material does not match this run", { key: "common.error.invalid" });
      }
      dispatch.tagMaterial(material_id, start, end, use);
    }
  }
  return materials.flatMap(material => {
    const { instruction_prompt_id, material_notice_offsets, ...plain } = material;
    const offsets = verifiedNotices(plain.text, material_notice_offsets);
    let parts = [plain], prefix = 0;
    if (instruction_prompt_id) {
      if (!resolver) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
      const declared = authority.prompts?.find(prompt => prompt.prompt_id === instruction_prompt_id && prompt.kind === "instruction");
      if (!declared) throw promptErrors.not_found("Material instruction prompt is not registered", { key: "common.error.not-found" }, { key: `${request.plugin_id}/${instruction_prompt_id}` });
      const resolved = resolver.inForce(request.plugin_id, instruction_prompt_id, declared);
      parts = instructionMaterials(plain, resolved.body, reserved);
      let remaining = resolved.body.length;
      for (const part of parts) {
        if (remaining <= 0) break;
        dispatch.tagMaterial(part.material_id, 0, Math.min(remaining, part.text.length), resolved.use);
        remaining -= part.text.length;
      }
      prefix = resolved.body.length + 2;
    }
    // Walk sorted, non-overlapping spans once, including a notice straddling two complete-character parts.
    let index = 0, base = -prefix;
    for (const part of parts) {
      const limit = base + part.text.length;
      while (index < offsets.length && offsets[index]! < limit) {
        const start = offsets[index]!, end = start + MATERIALS_NOTICE.body.length;
        dispatch.tagMaterial(part.material_id, Math.max(0, start - base), Math.min(end, limit) - base, noticeUse());
        if (end > limit) break;
        index++;
      }
      base = limit;
    }
    return parts;
  });
}

/**
 * A material with a registered instruction prompt, as the runtime takes it: the prompt as the person left it (Settings ›
 * prompts) ahead of the material's own text, both whole (decision 91). The material keeps its own title: nothing of the
 * prompt is lifted into it. When they do not fit one material (`AGENT_TEXT_MATERIAL_CHARS`, the header
 * `agentTextMaterialContent` writes included) they go as several, in order, cut only between whole characters, so the
 * model reads them in parts; the parts joined are the text exactly.
 */
function instructionMaterials(material: AgentTextMaterial, body: string, reserved: ReadonlySet<string>): AgentTextMaterial[] {
  const text = material.text || material.read_by_range ? body + "\n\n" + material.text : body;
  const whole = { ...material, text };
  if (material.read_by_range) return [whole];
  // Data may already be at the protocol's title or id limit. A generated label must neither invalidate
  // a legal original nor take another source's identity. The adapter still enforces reader availability.
  if (material.title.length > AGENT_INLINE_MATERIAL_TITLE_CHARS) return [planTextMaterial(whole)];
  const room = (labelled: AgentTextMaterial) => AGENT_TEXT_MATERIAL_CHARS - agentTextMaterialContent({ ...labelled, text: "" }).length;
  if (text.length <= room(material)) return [whole];
  // The header grows with the part count; the last part's label is the longest, so every part fits once it does.
  for (let count = 2; ;) {
    const label = (index: number): AgentTextMaterial => ({ ...material, material_id: `${material.material_id}.${index}`, title: `${material.title} (${index}/${count})` });
    const longest = label(count);
    if (longest.material_id.length > AGENT_TEXT_MATERIAL_ID_CHARS || longest.title.length > AGENT_INLINE_MATERIAL_TITLE_CHARS)
      return [planTextMaterial(whole)];
    const parts = wholeCharacterParts(text, room(longest));
    if (parts.length === count) {
      const labelled = parts.map((part, index) => ({ ...label(index + 1), text: part }));
      return labelled.some(part => reserved.has(part.material_id)) ? [planTextMaterial(whole)] : labelled;
    }
    count = parts.length;
  }
}

/** `text` in parts of at most `size` UTF-16 units (`size` at least 2), a character never split across two; joined in order they are `text`. */
function wholeCharacterParts(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    const part = cutHead(text.slice(at, at + size + 1), size);
    parts.push(part);
    at += part.length;
  }
  return parts;
}

export type SupplementClause = Pick<OwnedPrompt, "owner_id" | "prompt_id"> & { readonly class: "internal"; readonly hash: string };

const mark = Symbol("Host supplement");

/** Only the Host holds this mark. JSON sent through actions cannot name instructions or authorize manual Skills. */
export interface SupplementContext {
  readonly clauses: readonly SupplementClause[];
  /** Selected, editable role bodies frozen with this complete supplement, independent of later edits. */
  readonly roles?: readonly PromptUse[];
  readonly named: readonly SkillSelection[];
  readonly categories: readonly string[];
  /** A platform reminder (62-4B-1f): which one and the facts it was given on, so a page says so without reading the model's wording. */
  readonly reminder?: AgentExecutionReminderFacts;
  /** Which note of the Host's this is and its facts: what the run's record says instead of the model's wording. */
  readonly note?: AgentHostNoteFacts;
  /** Words a page wrote for the person, as written: the record shows these, without the instructions and materials the model got with them. */
  readonly relayed?: string;
  /**
   * The Host sent it to that round and no other (`AgentInputSend.require_running`): one that ended without reading it leaves it to nobody. What a person
   * sent themselves is theirs, and waits where they see it.
   */
  readonly this_round?: true;
}

/** What the record keeps of a note the Host sends the model. Every sender names one, so no note reaches the model without it. With `this_round`, one no
 * reply has read is not carried into the next round, where it may be true no more. */
export type NoteFacts = Required<Pick<SupplementContext, "reminder">> | Required<Pick<SupplementContext, "note">> & Pick<SupplementContext, "this_round">;

type Marked = AgentInputSend & { [mark]?: SupplementContext };

export function hostSupplement(input: AgentInputSend, prompts: readonly OwnedPrompt[], named: readonly SkillSelection[] = [],
  categories?: ReadonlySet<string>, roles?: readonly PromptUse[], relayed?: string): AgentInputSend {
  if (!prompts.length && !named.length && !categories?.size && !roles?.length && relayed === undefined) return input;
  const clauses = prompts.map(({ owner_id, prompt_id, body, class: kind }): SupplementClause => {
    if (kind !== "internal") throw agentErrors.capability_unavailable("Supplements may reference only registered internal directives", { key: "common.error.invalid" });
    return { owner_id, prompt_id, class: kind, hash: promptHash(body) };
  });
  const marked: Marked = { ...input, key: input.key ?? `host.${randomUUID()}`, source: "host",
    [mark]: { clauses, ...(roles?.length ? { roles: structuredClone(roles) } : {}), named: structuredClone(named), categories: [...(categories ?? [])],
      ...(relayed === undefined ? {} : { relayed }), ...(input.require_running && !input.original ? { this_round: true as const } : {}) } };
  return marked;
}

export const supplementContext = (input: Marked): SupplementContext | undefined => input[mark];

/** Join the Host's snapshot to the SDK input by its original key and exact payload, never by the wording of a message. */
export function supplementIdentity(key: string, text: string): string {
  return createHash("sha256").update(key).update("\0").update(text).digest("hex");
}

/** The SDK compares the exact text on a retry, including the fence. Bind a keyed fence to the
 * complete material, so its author cannot insert the closing marker by knowing the input id. */
export function supplementMaterial(data: unknown, key?: string) {
  return fencedMaterialText(data, key ? "MATERIALS_" + supplementIdentity(key, JSON.stringify(data)) : undefined);
}

/** `unrecorded`: a round's task whose start kept no original (one the Host or a plugin opened, queued or handed on), or a supplement without a source. */
export type ConversationLine = { readonly from: "person" | "agent" | "host" | "unrecorded"; readonly text: string }
  | { readonly from: "tool"; readonly tool: string; readonly target: string; readonly state: string };
/** A session's place among its conversation's: its own rounds, and where the earlier ones are. */
type ConversationPart = Pick<AgentSessionView, "continues" | "forked_from" | "runs">;

/** One line per thing said or done, oldest first: the person's words and the Agent's replies whole, a tool call by its target and outcome. */
function runLines(run: AgentRunView): ConversationLine[] {
  const said = run.turns.flatMap((turn, at) => {
    // One that goes on from another opens with nobody's words: those it goes by are said where that one opened.
    if (at === 0 && run.frozen.continued_from) return [];
    const { kind, steer } = turn, original = at === 0 ? run.original_input : undefined;
    // A supplement the person sent with a file or a selection is carried by a note; the words in it are still theirs.
    const personal = steer && personalInputText(turn.text, steer), text = original?.text ?? personal ?? turn.text;
    if (!text.trim() || steer?.state === "withdrawn" || kind !== "user" && kind !== "assistant" && personal === undefined) return [];
    const from = kind === "assistant" ? "agent" as const : personal !== undefined ? "person" as const : steer?.source !== undefined ? "host" as const
      : steer || at === 0 ? original?.written_by ?? "unrecorded" as const : "person" as const;
    return [{ at: turn.sequence ?? 0, line: { from, text } }];
  });
  const done = run.activity.map(call => ({ at: call.sequence ?? 0, line: { from: "tool" as const, tool: call.name, target: call.target, state: call.state } }));
  return [...said, ...done].sort((a, b) => a.at - b.at).map(({ line }) => line);
}

/**
 * What a conversation holds in the rounds `part` names (or up to round `through`): first the session it took over from, or the
 * conversation it branched off up to the last round it carried over. A round further back than this session's own is looked for there.
 */
export async function conversationLines(adapter: AgentRuntimeAdapter, { continues, forked_from, runs }: ConversationPart, through?: string): Promise<ConversationLine[]> {
  const lines: ConversationLine[] = [];
  const upto = through === undefined ? runs.length : runs.findIndex(run => run.run_id === through) + 1, further = upto ? undefined : through;
  for (const run of runs.slice(0, upto)) lines.push(...runLines(await adapter.read(run)));
  const earlier = continues ? await conversationLines(adapter, await adapter.readSession(continues), further)
    : forked_from?.run ? await conversationLines(adapter, await adapter.readSession(forked_from.session), further ?? forked_from.run.run_id) : [];
  return [...earlier, ...lines];
}

/**
 * The whole conversation up to now, its running round included, as one line of JSON per thing said or done. For a model going on with it: a
 * task with no recorded writer reads as the person's request there, as it did in the conversation itself.
 */
export async function conversationText(adapter: AgentRuntimeAdapter, session: AgentSessionRef): Promise<string> {
  return (await conversationLines(adapter, await adapter.readSession(session)))
    .map(line => JSON.stringify(line.from === "unrecorded" ? { ...line, from: "person" } : line)).join("\n");
}

/** Provenance is checked independently of permissions; a plugin cannot manufacture personal authorship in its start DTO. */
export function trustedOriginalInput(request: Pick<AgentStartRequest, "original_input" | "install_id">, offered: Omit<HostOfferedOriginalInput, "action"> | undefined): AgentOriginalInputDraft | undefined {
  const original = request.original_input;
  if (!original) return undefined;
  if (original.written_by === "person" && (!offered || offered.use !== undefined || offered.install_id !== request.install_id
    || offered.written_by !== "person" || offered.input_id !== original.input_id || offered.text !== original.text
    || offered.occurred_at !== original.occurred_at)) throw agentErrors.capability_unavailable("Missing proof of original input", { key: "common.error.invalid" });
  return structuredClone(original);
}

/** What the person typed for a round they queue, by the Host's own stamp on that call: theirs from then on, whoever starts the round once its turn comes. */
export function typedFor(task: string, install_id: string, offered: Omit<HostOfferedOriginalInput, "action"> | undefined): AgentOriginalInputDraft | undefined {
  if (offered?.written_by !== "person" || offered.use !== undefined || offered.install_id !== install_id || offered.text !== task) return undefined;
  const { input_id, text, written_by, occurred_at } = offered;
  return { input_id, text, written_by, occurred_at };
}

/** Source selected on the Host side of the exact run.control operation, outside the submitted action arguments. */
export type SupplementAuthority = HostOfferedOriginalInput & {
  readonly delivery?: { readonly text: string; readonly roles: readonly PromptUse[] };
};

/** Words a page wrote for the person, on their way through a plugin that carries the work: from the Host's own stamp on that call, for that one input. */
export interface RelayedWords { readonly key: string; readonly text: string }

/** A supplement's author comes from its protected operation, never the plugin's source field. */
export function trustedSupplementInput(input: Omit<AgentInputSendRequest, "runtime_id" | "session_id" | "run_id">,
  offered: SupplementAuthority | undefined, installId: string, canReadOriginal = false, relayed?: RelayedWords): AgentInputSend {
  const { source: _source, materials, material_notice_offsets, ...send } = input;
  const prompts: OwnedPrompt[] = [];
  const marked = verifiedNotices(input.text, material_notice_offsets).length > 0;
  if (marked) prompts.push(MATERIALS_NOTICE);
  let materialNote = "";
  if (materials?.length) {
    const references = materials.map(({ via, ref, read_revision }) => {
      assertMaterialRef(ref);
      return via === "materials.read" ? { tool: via, input: { ref, mode: "text" } }
        : { tool: via, input: { subject: ref.subject, expected_revision: read_revision } };
    });
    prompts.push(SUPPLEMENT_FILES);
    if (!marked) prompts.push(MATERIALS_NOTICE);
    materialNote = `\n\n${SUPPLEMENT_FILES.body}\n${supplementMaterial({ source: "attachments", references }, input.key).text}`;
  }
  if (offered?.use !== "supplement") return hostSupplement({ ...send, text: input.text + materialNote, source: "host" }, prompts,
    [], undefined, undefined, relayed && relayed.key === input.key ? relayed.text : undefined);
  if (offered.install_id !== installId || offered.written_by !== "person" || input.key !== `send.${offered.input_id}`) {
    throw agentErrors.capability_unavailable("Missing proof of original supplement", { key: "common.error.invalid" });
  }
  const roles = offered.delivery?.text === input.text ? offered.delivery.roles : undefined;
  const ownText = input.text === offered.text || input.text === offered.text.trim();
  if (marked && ownText) throw agentErrors.capability_unavailable("Original input cannot be a platform material notice", { key: "common.error.invalid" });
  const useReader = canReadOriginal && ownText && input.text.length > AGENT_TEXT_MATERIAL_CHARS;
  if (useReader) prompts.push(SUPPLEMENT_READER);
  const text = useReader ? fillPrompt(SUPPLEMENT_READER.body, { id: JSON.stringify(input.key) }) : input.text;
  return text + materialNote === offered.text ? { ...send, source: "person" }
    : hostSupplement({ ...send, text: text + materialNote, source: "host", original: { text: offered.text, source: "person" } }, prompts, [], undefined, roles);
}

/**
 * The pictures a round brings, read for the caller from its own conversation attachments (platform capability audit §6): only
 * references come in the request, and the bytes are the platform's, so a picture attached before a restart still goes. A reference
 * that is not an attachment, one the caller does not own, or one that is not a picture the model can be shown refuses the round.
 */
export async function attachedImages(request: Pick<AgentStartRequest, "image_materials">, authority: Pick<AgentStartAuthority, "attachmentImage">): Promise<Array<{ material_id: string; bytes: Uint8Array }>> {
  const wanted = request.image_materials ?? [];
  if (!wanted.length) return [];
  if (new Set(wanted.map(item => item.material_id)).size !== wanted.length) throw agentErrors.capability_unavailable("Duplicate image in this run", { key: "workbench.agent-host.error.images-duplicate" });
  const read = authority.attachmentImage;
  if (!read) throw agentErrors.capability_unavailable("Caller cannot send images to the model", { key: "workbench.agent-host.error.images-unsupported" });
  return Promise.all(wanted.map(async item => {
    if (item.attachment?.subject?.kind !== CONVERSATION_ATTACHMENT_SUBJECT_KIND) throw agentErrors.capability_unavailable("Image is not a conversation attachment", { key: "workbench.agent-host.error.image-source", args: { title: item.title } });
    const image = await read(item.attachment);
    if (!(CONVERSATION_ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(image.media_type) || image.media_type !== item.media_type) throw agentErrors.capability_unavailable("Attachment is not a supported model image", { key: "workbench.agent-host.error.image-type", args: { title: item.title } });
    return { material_id: item.material_id, bytes: image.bytes };
  }));
}
