import { randomUUID } from "node:crypto";
import { parseExactActionReferences, askingNobody, setOffByItself, type ActionSkillRound, type ActionSubject, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { joinMaterialText, type MaterialText, type OwnedPrompt, type PromptDefinition, type PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { SUBMIT_RESULT_TOOL, type AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentGoalCheckInput, AgentGoalCheckResult, AgentRoundMaterialsInput, AgentRoundMaterialsResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import {
  onDemandTextMaterial,
  parseAgentRunBudget,
  planTextMaterial,
  unreadMaterial,
  type AgentRunHandle,
  type AgentRunRef,
  type AgentRunView,
  type AgentSessionOwner,
  type AgentSessionRef,
  type AgentStartExecution,
  type AgentStartInput,
  type AgentStartRequest,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentReviewResult } from "@molis-ai/molis-work-contracts/services/agent-second-look";
import { promptErrors } from "@molis-ai/molis-work-contracts/services/prompts";
import { eachListener } from "@molis-ai/molis-work-host-base";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { sameActionReference } from "@molis-ai/molis-work-plugin-sdk";
import { PROJECT_GUIDANCE, REPLY_LANGUAGE, promptHash, promptKey } from "@molis-ai/molis-work-service-prompts";
import { withRoundSkillHandles } from "./adapters/prologue-action-gateway.js";
import { memoryDirectoryText } from "./adapters/prologue-memory-values.js";
import { childInformation, type ChildInformation } from "./delegation-facts.js";
import { keptFor, type PartKeeper } from "./dispatch/kept.js";
import { byPerson, roundOfPart, workOfRounds } from "./dispatch/parts.js";
import { askedNow } from "./dispatch/port.js";
import { agentErrors } from "./errors.js";
import type { AgentHost, AgentPromptResolver, AgentStartAuthority } from "./index.js";
import { attachedImages, conversationText, materialInstructions, trustedOriginalInput } from "./material-instructions.js";
import { modelDispatch, promptDispatch } from "./model-dispatch.js";
import type { AgentReviewQueue } from "./reviews.js";
import { ROUND_CATALOGUE, roundCatalogue } from "./rounds/catalogue.js";
import { HOST_MATERIALS, completed, picksOf, roundLookups, roundMemory, type AgentDeclaration, type Completed } from "./rounds/going-on.js";
import {
  ASSIGNMENT,
  CHARACTER_IMPORT,
  CONTINUATION_RESUME,
  MEMORY_DIRECTORY,
  PARKED_ANSWER,
  REASK_QUESTION,
  ROLE_SKILLS_PROMPT,
  SKILL_BINDINGS,
  STOPPED_ROUND,
  ROUND_CUT_OFF,
  SUBTASK_STOPPED,
  WORK_POLICIES,
  assembledSkills,
  importedCharacterInstructions,
  REVIEWS,
  roleSkillsMaterial,
} from "./run-prompts.js";
import {
  assertMaySuggest,
  backgroundReturnGuard,
  checkStartRole,
  checkStartSession,
  composeRolePrompts,
  frozenActions,
  frozenCompaction,
  frozenGateway,
  frozenMcp,
  frozenSubagents,
  lookUpAlone,
  projectLayer,
  runDirectoriesOf,
  selectStartCharacter,
  sessionBinding,
  startGuards,
  subagentExecution,
  waitedWith,
  widensFrozen,
  worktreesFor,
  type ActionSource,
  type AgentProjectGuidance,
} from "./run-start.js";
import { freezeRoundSkills, goneSources, skillSource, stoppedRoundMaterial, withPickedMaterials } from "./start-materials.js";
import { lookRole, secondLooker } from "./second-look-round.js";
import { changesFiles, freezeExecutionPlan, handsOut, STEP_TOOLS } from "./tool-catalog.js";
import { turnContext } from "./turn-context.js";
import { within } from "./within.js";

/** How long a plugin has to say what a round is given to read, and an owner to say that a source stands. */
const MATERIALS_MS = 30_000;
/** How long a request of a round that works waits for an owner to say so: a plugin that restarts is back by then. */
const REQUEST_MS = 15_000;

export const goneFor = (authority: Parameters<typeof goneSources>[0], runtimeId: string): AgentStartExecution["goneSources"] =>
  (quotes, during) => goneSources(authority, quotes, during ? REQUEST_MS : MATERIALS_MS, runtimeId, during);

/** A query of the plugin's own that its declaration names, read as the round reads any action of the plugin's: under the round's grant, for the work it is for, as it is when asked. */
function ownAction<Input, Result>({ authority: { actions }, runtimeId, round: { session, pieces_of_work } }: ActionSource, { plugin_id }: AgentStartRequest, capability_id: string | undefined): ((input: Input, signal?: AbortSignal) => Promise<Result>) | undefined {
  if (!capability_id || !actions) return undefined;
  return async (input, signal) => await (await actions(runtimeId, { session, pieces_of_work })).invoke({ capability_id, provider_id: plugin_id }, input, signal) as Result;
}

export interface RunLaunchHost {
  readonly host: AgentHost;
  readonly reviews: AgentReviewQueue;
  readonly prompts: AgentPromptResolver | undefined;
  readonly projectGuidance: AgentProjectGuidance | undefined;
  readonly parts: PartKeeper | undefined;
  readonly keptFromAi: ((projectId: string, subject: ActionSubject) => boolean) | undefined;
  /** Whoever hears of each round a runtime took. */
  readonly hearing: ReadonlySet<(run: AgentRunRef) => void>;
  roundOf(runtimeId: string, session: AgentSessionRef, run: AgentRunRef): Promise<AgentRunView>;
  standingRole(runtimeId: string, session: AgentSessionRef, declared: AgentDeclaration): Promise<string>;
}

async function prepareStartInput(
  ctx: RunLaunchHost,
  runtimeId: string,
  asked: AgentStartInput & AgentSessionOwner,
  authority: Completed<AgentStartAuthority>,
) {
  // Whose words they are is settled before any Runtime is asked for anything (S-18); those of a round the person queued are read with it, below.
  if (!asked.queued_wait_id) trustedOriginalInput(asked, authority.original_input);
  const saw_pick = authority.saw_pick === undefined ? (await picksOf(ctx.host.adapter(runtimeId), asked.session.session_id))?.picked?.id : authority.saw_pick;
  const role_id = asked.role_id ?? await ctx.standingRole(runtimeId, asked.session, authority.manifest);
  let request: AgentStartRequest = { ...asked, role_id };
  // Words the person queued were theirs when they typed them, whoever starts the round once its turn comes.
  const queued = request.queued_wait_id ? await ctx.host.adapter(runtimeId).projectBoard?.queuedWords(request.session.session_id) : undefined;
  request = { ...request, original_input: queued ?? trustedOriginalInput(request, authority.original_input), continued_from: request.continued_from && structuredClone(request.continued_from), budget: parseAgentRunBudget(request.budget), execution_plan: freezeExecutionPlan(request) };
  // The person's picks are read now, under the caller's own authority, and join its materials where it put them.
  const picked = await withPickedMaterials(request, authority.materialReaders, authority.revocationSignal);
  request = picked.request;
  // What runs is the registered prompt as the person left it: their version when they edited it, otherwise the
  // default. Same id either way — the frozen record says which, and no text widens what the role may do.
  const resolve = ctx.prompts, dispatch = promptDispatch(resolve, request.plugin_id, authority.call_id);
  const uses = new Map<string, PromptUse>();
  // What the round is asked, before any words of the Host's own on it.
  const { task } = request, lead = authority.task_instruction ?? (authority.goes_on === "wait" ? CONTINUATION_RESUME : undefined);
  const led = (prompt: OwnedPrompt, given: MaterialText, material_id: string | null): MaterialText => {
    if (!resolve) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
    const { body, use } = resolve.inForce(prompt.owner_id, prompt.prompt_id, prompt);
    dispatch.tagMaterial(material_id, 0, body.length, use);
    return joinMaterialText(body, "\n\n", given);
  };
  const state = { request };
  const leadWith = (prompt: OwnedPrompt) => {
    const { text, material_notice_offsets } = led(prompt, { text: state.request.task, material_notice_offsets: state.request.material_notice_offsets }, null);
    state.request = { ...state.request, task: text, material_notice_offsets };
  };
  if (state.request.resume_answer && lead !== PARKED_ANSWER) leadWith(PARKED_ANSWER);
  if (state.request.reask) leadWith(REASK_QUESTION);
  if (lead) leadWith(lead);
  // What the starter gives of how things are now is marked, so that a round the platform starts after it goes by it still.
  const resolvedTextMaterials = materialInstructions(state.request, authority, resolve, dispatch)
    .map(item => item.told_once || item.this_round_only || item.unread !== undefined ? item : { ...item, stands: true as const });
  const settings = authority.base_settings;
  if (settings && (!authority.prompts?.includes(settings.declaration) || settings.declaration.kind !== "agent"
    || settings.declaration.class !== "internal" || settings.declaration.layer !== "base" || !settings.body.trim())) {
    throw promptErrors.invalid("Settings must belong to a declared internal Agent base", { key: "common.error.invalid" });
  }
  const resolvePart = (prompt: PromptDefinition, owner_id?: string): AgentPromptText => {
    const layer = prompt.layer ? { layer: prompt.layer } : {};
    const origin = owner_id ? { owner_id } : {};
    if (!resolve) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
    const { body, use } = resolve.inForce(owner_id ?? state.request.plugin_id, prompt.prompt_id, prompt);
    uses.set(use.key, use);
    // As with confirmed project guidance, charge the registered default and freeze the actual settings text for this round.
    if (owner_id === undefined && settings?.declaration === prompt) {
      return { prompt_id: prompt.prompt_id, body: settings.body, hash: promptHash(settings.body), ...layer };
    }
    return { ...origin, prompt_id: prompt.prompt_id, body, hash: use.hash, ...layer, ...(use.user_revision === null ? {} : { user_revision: use.user_revision }) };
  };
  const declared = authority.prompts?.filter(prompt => prompt.kind === "agent") ?? [];
  const guidance = ctx.projectGuidance ? await ctx.projectGuidance(state.request.project_id) : [];
  // The project's rules could not be read: the round says it lacks them instead of working as if there were none.
  if (!guidance) resolvedTextMaterials.push(unreadMaterial("project-guidance", "Project guidance"));
  const promptAuthority = { manifest: authority.manifest, project_prompts: projectLayer(guidance ?? []), reply_language: authority.reply_language,
    follows: new Set(declared.filter(p => p.reply_language === "follow").map(p => p.prompt_id)),
    policies: authority.manifest.work_policies ? WORK_POLICIES.map(p => resolvePart(p, p.owner_id)) : [],
    prompts: declared.map(prompt => resolvePart(prompt)), ...(resolve ? { assignment: resolvePart(ASSIGNMENT, ASSIGNMENT.owner_id) } : {}) };
  return { state, queued: queued !== undefined, saw_pick, picked, dispatch, uses, task, lead, led, leadWith, resolvedTextMaterials, resolvePart, promptAuthority };
}

type PreparedInput = Awaited<ReturnType<typeof prepareStartInput>>;

async function bindStartSession(
  ctx: RunLaunchHost,
  runtimeId: string,
  prep: PreparedInput,
  authority: Completed<AgentStartAuthority>,
  questionsRef: { current: ChildInformation | undefined },
) {
  const { state, queued, lead, led, leadWith, resolvedTextMaterials } = prep;
  const adapter = ctx.host.adapter(runtimeId);
  if (authority.work && !ctx.host.workLifetimes(runtimeId)) throw agentErrors.capability_unavailable("Runtime keeps no work lifetimes", { key: "common.error.invalid" });
  const worktrees = await worktreesFor(authority, state.request.directory);
  const { role, place } = checkStartRole(adapter, runtimeId, state.request, authority, worktrees);
  const session = await adapter.readSession(state.request.session);
  checkStartSession(session, state.request, runtimeId);
  // A session that took a conversation over starts without its history: the round may read what was said and done before it.
  const { continues } = session;
  if (continues) resolvedTextMaterials.push(onDemandTextMaterial({ material_id: `conversation-${continues.session_id}`,
    title: "Earlier in this conversation", text: await conversationText(adapter, continues) }));
  const { work, childSlot } = sessionBinding(ctx.host, authority, session, role.role_id);
  const { character, execution, hostTools: heldTools } = selectStartCharacter(role, state.request, authority);
  // One of a single call of the plugin's ends with its answer: it leaves nothing waiting, and nobody opens it to answer a question there.
  const characterTools = authority.one_call ? heldTools.filter(tool => tool !== "board-wait" && tool !== "ask-user") : heldTools;
  if (state.request.background_wait_id && (state.request.queued !== "leave" || state.request.queued_wait_id || state.request.resume_answer || state.request.original_input || state.request.continued_from))
    throw agentErrors.capability_unavailable("A background return cannot take personal input", { key: "common.error.invalid" });
  const checkReturn = state.request.background_wait_id ? await backgroundReturnGuard(adapter, session, state.request.background_wait_id, childSlot) : undefined;
  if (checkReturn?.origin) state.request = { ...state.request, continued_from: checkReturn.origin };
  // A round of a plugin's conversation hands work to roles and is told what came back, whichever plugin it is (dispatch/plugin-scene.ts). One that
  // belongs to a single call has nobody to tell later.
  const { session_id } = session.session, handouts = adapter.collaboration?.boards?.handouts, asked_in = state.request.resume_answer?.run_id;
  const handed_from = handouts?.session(session_id)?.handed_from, stamped = authority.original_input;
  // What the Host itself had begin there is that, whatever the plugin says it goes on from: it cannot borrow a round of the person's for it.
  if (handed_from?.taken_as && stamped?.written_by === "host" && !state.request.original_input) {
    const { input_id, text, written_by, occurred_at } = stamped;
    state.request = { ...state.request, original_input: { input_id, text, written_by, occurred_at }, continued_from: undefined };
  }
  // In a conversation that was handed work, whose a round is goes by whose words are on record for it: one that takes up an answer goes on from the round that asked.
  if (handed_from && !state.request.original_input && !state.request.continued_from && session.runs.some(({ run_id }) => run_id === asked_in)) state.request = { ...state.request, continued_from: { session_id, run_id: asked_in! } };
  const opens = { original: state.request.original_input, from: state.request.continued_from?.run_id }, part = handouts !== undefined && roundOfPart(handouts, session_id, opens);
  // What another plugin's conversation handed over opens like what a role is handed (dispatch/plugin-scene.ts), whichever plugin starts it.
  if (part && !lead && state.request.original_input?.written_by === "host") leadWith(ASSIGNMENT);
  const handing = state.request.action_gateway ? await ctx.host.dispatches(session.owner)?.round(session.session, part, characterTools.some(handsOut) && !authority.one_call, () => questionsRef.current) : undefined;
  if (handing) resolvedTextMaterials.push(...handing.materials);
  const sessions = [session_id, ...session.continues ? [session.continues.session_id] : []], undone = authority.undone?.(sessions);
  if (undone) resolvedTextMaterials.push(planTextMaterial({ told_once: true, material_id: HOST_MATERIALS.undone, title: undone.title, text: undone.text }));
  const stopped = await adapter.subagents?.stoppedByPerson?.(sessions);
  if (stopped) resolvedTextMaterials.push(planTextMaterial({ told_once: true, material_id: HOST_MATERIALS.stopped, title: "Sub-tasks the person stopped",
    ...led(SUBTASK_STOPPED, { text: JSON.stringify({ source: "subtasks-stopped", subtasks: stopped.subtasks }) }, HOST_MATERIALS.stopped) }));
  if (session.latest_run?.model_failure === "output_truncated") resolvedTextMaterials.push(planTextMaterial({ told_once: true, material_id: HOST_MATERIALS.cut_off, title: "The turn before was cut off",
    ...led(ROUND_CUT_OFF, { text: JSON.stringify({ source: "round-cut-off", ended_at: session.latest_run.ended_at }) }, HOST_MATERIALS.cut_off) }));
  const done_when = handouts?.session(session_id)?.done_when;
  if (done_when !== undefined && !byPerson(handouts!, session_id, opens)) resolvedTextMaterials.push(planTextMaterial({ material_id: "done-when", title: "What counts as done", text: done_when }));
  // What whoever started it tells the person of what goes on from it stays theirs to tell: as a wait of it is over, also where the person did not let
  // it wait, or as it takes up an answer. One that the person has go on after it was over is theirs, and nobody follows it for whoever handed over the work before it.
  const caller_tells = authority.caller_tells ?? ((authority.goes_on || state.request.resume_answer) && state.request.continued_from && (await ctx.roundOf(runtimeId, state.request.session, state.request.continued_from)).frozen.caller_tells);
  // So is whose work it is: what it changes was changed for that, however many rounds it takes (S-partition-wake-scope).
  const goes_with = authority.pieces_of_work?.length ? authority.pieces_of_work : handouts ? workOfRounds(handouts, session_id, authority.goes_on === "wait" ? await waitedWith(adapter, session, opens.from) : [opens.from ?? asked_in]) : [];
  // Whatever the plugin says such a round goes on from, or answers. One the person queued is theirs whenever its turn comes.
  const pieces_of_work = authority.nobody_there && authority.goes_on !== "wait" && !queued ? setOffByItself(goes_with) : goes_with;
  const { validateCharacter, assertBeforeStart: checkStart, beforeStart, beforeDispatch, assertBeforeDispatch } = startGuards(authority, character, state.request);
  const assertBeforeStart = () => { checkStart(); checkReturn?.check(); handing?.check(); };
  if (state.request.execution_plan && STEP_TOOLS.some(tool => !characterTools.includes(tool))) {
    throw agentErrors.role_execution_exceeded("Character does not allow plan reporting", { key: "workbench.agent-host.error.plan-tools" });
  }
  // A round going on from where an earlier one stopped is given the Host's own record of that round (continuation-facts.ts).
  if (state.request.resume === "from-stop") {
    const record = await stoppedRoundMaterial({ adapter, reviews: ctx.reviews }, state.request, session, characterTools.includes(SUBMIT_RESULT_TOOL) && Boolean(role.result_schema));
    resolvedTextMaterials.push(planTextMaterial({ ...record, ...led(STOPPED_ROUND, { text: record.text }, record.material_id) }));
  }
  return { adapter, role, place, session, handouts, work, childSlot, character, execution, characterTools, checkReturn, opens, part, handing, undone, stopped, caller_tells, pieces_of_work, validateCharacter, assertBeforeStart, beforeStart, beforeDispatch, assertBeforeDispatch };
}

type BoundSession = Awaited<ReturnType<typeof bindStartSession>>;

async function freezeStartCapabilities(
  ctx: RunLaunchHost,
  runtimeId: string,
  prep: PreparedInput,
  bound: BoundSession,
  authority: Completed<AgentStartAuthority>,
) {
  const { state: { request }, picked, dispatch, task, led, resolvedTextMaterials, promptAuthority } = prep;
  const { adapter, role, session, character, execution, characterTools, handing, pieces_of_work, validateCharacter } = bound;
  const resolve = ctx.prompts;
  // Freeze the role here, from the Plugin's own declarations, so the adapter
  // receives exactly what it is allowed to run instead of resolving it itself.
  // The round's Skills, in one catalog read (§3.4); who reads them is the round's consumer, the starting plugin's scene (§2.3).
  const skillConsumer = authority.skillCatalog?.consumer ?? "agent";
  const resolvedSkills = await freezeRoundSkills({ selected: request.skills ?? [], catalog: authority.skillCatalog, consumer: skillConsumer,
    unsupported: adapter.descriptor.capabilities.skills === "unsupported" });
  const skills = resolvedSkills.map(({ connections: _connections, resources: _resources, ...skill }) => skill);
  const bindings = resolvedSkills.flatMap(({ ref, connections, resources }) => connections || resources ? [{ ref, connections, resources }] : []);
  if (bindings.length) resolvedTextMaterials.push(planTextMaterial({
    material_id: HOST_MATERIALS.bindings, title: "Skill connections and resources",
    ...led(SKILL_BINDINGS, { text: JSON.stringify({ source: "skill-bindings", bindings }) }, HOST_MATERIALS.bindings), quotes: bindings.map(({ ref }) => skillSource(ref)),
  }));
  const actionRefs = parseExactActionReferences(request.action_tools ?? []);
  if (request.action_gateway && actionRefs.length) throw agentErrors.capability_unavailable("Action gateway and individual actions are mutually exclusive", { key: "common.error.invalid" });
  // The Skills the round's role works with (its declaration's, then its Character's): listed for the round to read when its task
  // needs one, under the same catalog rules as its own picks. A round the person asked to run without automatic Skills lists none.
  const assembled = assembledSkills(role.skills, character?.skills, request.auto_skills === false ? undefined : authority.sceneSkills);
  const roleSkills = assembled.length && request.auto_skills !== false && authority.roleSkills
    ? (await authority.roleSkills(skillConsumer, assembled)).filter(entry => entry.assembled && entry.availability.available) : [];
  // The catalog reads the Host adds for them are not a Character's tool picks, so its tool list does not refuse them; the catalog decides each read.
  const roleSkillReads: ExactActionReference[] = [];
  if (roleSkills.length) {
    if (!resolve) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
    const listed = roleSkillsMaterial(roleSkills, resolve.inForce(ROLE_SKILLS_PROMPT.owner_id, ROLE_SKILLS_PROMPT.prompt_id, ROLE_SKILLS_PROMPT), dispatch.tagMaterial);
    resolvedTextMaterials.push(listed.material);
    if (!request.action_gateway) for (const ref of listed.actions) {
      if (!actionRefs.some(item => sameActionReference(item, ref))) { actionRefs.push(ref); roleSkillReads.push(ref); }
    }
  }
  assertMaySuggest(characterTools, execution);
  // What of the person's memory this run may read, and the cards it may open. One that cannot be read runs without memory, never stops the run.
  const memory = authority.memory ? await authority.memory({ session_id: session.session.session_id, ...(character ? { character: { character_id: character.character_id, title: character.title } } : {}) })
    .catch(() => { resolvedTextMaterials.push(unreadMaterial(HOST_MATERIALS.memory, "Memory cards")); return null; }) : null;
  // What the round's own tool calls to `system.skills` read as: the frozen consumer and named list (§2.3). Only the Host's calls carry it,
  // and only where the composition asks for `system.skills`; a tool call into any other plugin's action never does (§2.6, S-skill-delegation).
  const skillRound: ActionSkillRound = { consumer: skillConsumer, named: structuredClone(authority.skillCatalog?.named ?? []),
    ...(assembled.length ? { assembled } : {}),
    // This round's number for the catalog's count of its own picks (SKL-02), and the person's 「这次不用技能」 when they asked for it.
    round: randomUUID(), ...(request.auto_skills === false ? { auto: false as const } : {}) };
  const context = turnContext({ adapter, request, session, character, picks: picked.picks, skillRound, replyLanguage: authority.reply_language?.locale, starter: authority.turn_context });
  const source: ActionSource = { adapter, runtimeId, authority, execution, validateCharacter, round: { session: session.session, skillRound, memory: memory && { ...memory, ...(character ? { character: { id: character.character_id, title: character.title } } : {}) }, context, pieces_of_work } };
  const actions = await frozenActions(source, actionRefs, character, roleSkillReads);
  let gateway = request.action_gateway ? await frozenGateway(source, character, characterTools.some(handsOut), role) : undefined;
  if (gateway && handing?.delegate) gateway = { ...gateway, client: { ...gateway.client, delegate: handing.delegate } };
  // What a plugin's round may use, told by the platform: the caller declares nothing and lists nothing (decision 118).
  const catalogue = gateway && authority.space && resolve ? await roundCatalogue(gateway.client, { space: authority.space, connectedServices: () => authority.connectedServices?.() ?? new Set(), autoSkills: request.auto_skills !== false, operate: gateway.operate, roles: async () => handing?.roles?.(),
    known: [...authority.skillCatalog?.named ?? [], ...request.skills ?? []], instruction: resolve.inForce(ROUND_CATALOGUE.owner_id, ROUND_CATALOGUE.prompt_id, ROUND_CATALOGUE), tag: dispatch.tagMaterial }) : undefined;
  if (gateway && catalogue) {
    const kept = memory ? gateway.client.memory ?? await roundMemory(gateway.client, session.owner.project_id || null) : undefined;
    gateway = { ...gateway, client: { ...withRoundSkillHandles(gateway.client, catalogue.handles), ...(kept ? { memory: kept } : {}) } };
    resolvedTextMaterials.unshift(...catalogue.materials);
  }
  const lookups = roundLookups(memory ? ids => authority.assertMemories?.({ session_id: session.session.session_id, spaces: memory.spaces, ...(memory.for_plugin ? { for_plugin: memory.for_plugin } : {}), ...(character ? { character: { id: character.character_id, title: character.title } } : {}) }, ids) : undefined,
    ids => authority.openedMemories?.({ session_id: session.session.session_id }, ids));
  if (gateway?.client.memory) gateway = { ...gateway, client: { ...gateway.client, memory: lookups.through(gateway.client.memory) } };
  // A round opens the cards itself, so one without the gateway (an Agent whose tools are fixed) is given the look-up alone.
  if (memory?.unread) resolvedTextMaterials.push(unreadMaterial(HOST_MATERIALS.memory, "Memory cards"));
  const alone = !gateway && (memory?.directory || memory?.unread) ? await lookUpAlone(source, character, session.owner.project_id || null) : undefined, memoryLookup = alone && lookups.through(alone);
  if (memory?.directory && (gateway ? gateway.client.memory : memoryLookup)) resolvedTextMaterials.push(planTextMaterial({ material_id: HOST_MATERIALS.memory, title: "Memory cards", ...led(MEMORY_DIRECTORY, { text: memoryDirectoryText(memory.directory) }, HOST_MATERIALS.memory) }));
  const { mcp, sources } = await frozenMcp(request, execution, character, characterTools, () => ctx.host.mcpLibrary(runtimeId, authority));
  // What the plugin gives each round to read, asked under the round's own grant. A failure costs the round that and says so, as with its catalogue; it stops nothing.
  const { conversation: rules } = authority.manifest;
  const materialsOf = ownAction<AgentRoundMaterialsInput, AgentRoundMaterialsResult>(source, request, rules.materials_action);
  // What the round it goes on from was for may be renewed where the person changed it themself since; else that round's own stands (S-continuation-start).
  const from = authority.goes_on && request.continued_from, held = materialsOf && from ? (await ctx.roundOf(runtimeId, request.session, from)).frozen.text_materials
    .flatMap(({ must_hold, material_id: id, source_version_uuid: version_uuid }) => must_hold ? [{ id, ...(version_uuid ? { version_uuid } : {}) }] : []) : [];
  if (materialsOf) resolvedTextMaterials.push(...await within(MATERIALS_MS, signal => materialsOf({ session: session.session, role_id: role.role_id, task, ...(from ? { goes_on: { from, held } } : {}) }, signal))
    .then(({ materials }) => materials.map(({ id, title, text, material_notice_offsets, quotes, renews }, at) => renews && held.some(one => one.id === id)
      ? { ...planTextMaterial({ material_id: id, title, text, ...(material_notice_offsets ? { material_notice_offsets } : {}), source_version_uuid: renews.version_uuid, must_hold: true, ...(quotes ? { quotes } : {}) }), stands: true as const }
      : planTextMaterial({ material_id: `${HOST_MATERIALS.plugin}${id}${materials.findIndex(other => other.id === id) < at ? `.${at}` : ""}`, title, text, ...(quotes ? { quotes } : {}) })))
    .catch(() => [unreadMaterial(HOST_MATERIALS.plugin, "Materials from the plugin")]));
  const compaction = frozenCompaction(adapter, promptAuthority);
  const { subagents, hostTools } = frozenSubagents(adapter, role, execution, request, { ...promptAuthority, folder_for_round_only: authority.folder_for_round_only }, characterTools);
  return { skills, actionRefs, roleSkills, memory, context, source, actions, gateway, memoryLookup, catalogue, lookups, mcp, sources, compaction, subagents, hostTools };
}

type FrozenCapabilities = Awaited<ReturnType<typeof freezeStartCapabilities>>;

function composeRoundPrompts(
  resolve: AgentPromptResolver | undefined,
  request: AgentStartRequest,
  role: BoundSession["role"],
  character: BoundSession["character"],
  authority: Completed<AgentStartAuthority>,
  prep: PreparedInput,
  caps: FrozenCapabilities,
): AgentPromptText[] {
  const { dispatch, uses, resolvePart, promptAuthority } = prep;
  const { catalogue, roleSkills, actions, compaction } = caps;
  const roundPrompts = new Set<string>();
  const prompts = composeRolePrompts(role, promptAuthority);
  // Compaction has its own dispatch. A retry never spends a prompt twice.
  for (const prompt of prompts) {
    if (prompt.position === "round_tail") dispatch.select(REPLY_LANGUAGE);
    else if (prompt.layer === "project" && prompt.owner_id) {
      if (!resolve) throw agentErrors.capability_unavailable("Runtime has no prompt registry", { key: "common.error.invalid" });
      dispatch.add(resolve.inForce(prompt.owner_id, prompt.prompt_id, PROJECT_GUIDANCE).use);
    } else roundPrompts.add(promptKey(prompt.owner_id ?? request.plugin_id, prompt.prompt_id));
  }
  const tailAt = prompts.at(-1)?.position === "round_tail" ? prompts.length - 1 : prompts.length;
  const instructions = [...authority.round_instructions ?? []];
  if (character?.import_snapshot && !instructions.includes(CHARACTER_IMPORT)) instructions.push(CHARACTER_IMPORT);
  // What holds for every round of the role. What the Skills chosen for this one need is said with them.
  if (!instructions.includes(SKILL_BINDINGS) && (catalogue?.bindings
    || roleSkills.some(entry => entry.resources.length > 0 || entry.connector_categories.length > 0)
    || actions?.tools.some(view =>
      view.provider.provider_id === SKILLS_PROVIDER_ID && view.capability_id === skillCatalogActions.readBodies.capability_id))) {
    instructions.push(SKILL_BINDINGS);
  }
  if (role.reviews) instructions.push(REVIEWS);
  const directives = instructions.map(part => {
    if (part.class !== "internal") throw promptErrors.invalid("A round directive must be internal", { key: "common.error.invalid" });
    const text = resolvePart(part, part.owner_id);
    roundPrompts.add(promptKey(part.owner_id, part.prompt_id));
    return { ...text, layer: "task" as const, position: "round_tail" as const };
  });
  prompts.splice(tailAt, 0, ...directives);
  for (const key of roundPrompts) {
    const use = uses.get(key);
    if (use) dispatch.add(use);
  }
  const compactionUse = compaction && uses.get(promptKey(compaction.prompt.owner_id ?? request.plugin_id, compaction.prompt.prompt_id));
  if (compactionUse) dispatch.add(compactionUse, compaction.prompt.prompt_id);
  return prompts;
}

/**
 * Check the Host's own preconditions, freeze the round's authority, then hand the request to the Runtime.
 * Nothing reaches an adapter until the role, capability and directory all pass.
 */
export async function launchAgentRun(
  ctx: RunLaunchHost,
  runtimeId: string,
  asked: AgentStartInput & AgentSessionOwner,
  given: AgentStartAuthority,
): Promise<AgentRunHandle> {
  const authority = completed(given);
  const originalDispose = authority.disposeDispatch;
  let disposed = false;
  // The authority object stays the caller's own (its checks read live state, such as a Character switched off mid-start);
  // only this once-only release is wrapped, and it is handed to the Runtime on its own.
  let kept: Awaited<ReturnType<typeof keptFor>> | undefined;
  const disposeDispatch = () => { if (!disposed) { disposed = true; originalDispose?.(); } };
  try {
    const prep = await prepareStartInput(ctx, runtimeId, asked, authority);
    const questionsRef: { current: ChildInformation | undefined } = { current: undefined };
    const bound = await bindStartSession(ctx, runtimeId, prep, authority, questionsRef);
    const caps = await freezeStartCapabilities(ctx, runtimeId, prep, bound, authority);
    const { state: { request }, dispatch, resolvedTextMaterials, saw_pick } = prep;
    const { adapter, role, place, session, handouts, work, childSlot, character, execution, checkReturn, opens, part, handing, undone, stopped, caller_tells, pieces_of_work, assertBeforeStart, beforeStart, beforeDispatch, assertBeforeDispatch } = bound;
    const { skills, actionRefs, memory, context, source, actions, gateway, memoryLookup, lookups, mcp, sources, compaction, subagents, hostTools } = caps;
    const { session_id } = session.session, { conversation: rules } = authority.manifest;
    const back = new Map([...checkReturn?.parts ?? [], ...handing?.returned ?? []].map(item => [item.child_run.run_id, item]));
    const questions: ChildInformation | undefined = back.size && subagents?.length && hostTools.includes("dispatch-subagent")
      ? await childInformation(ctx.host, authority, session, [...back.values()], handing?.delegate?.decides) : undefined;
    questionsRef.current = questions;
    // Each question wakes the conversation once, so a round it goes on with by itself has heard all of them. One the person starts has heard what it is told: in a mode that uses no helpers, the question is still to come.
    const heard = [...authority.delivered_questions ?? [], ...(handing ? askedNow(handing) : []).filter(id => authority.startedBy !== "person" || questions?.works.some(({ information }) => information.pending_id === id))];
    if (questions) resolvedTextMaterials.push(planTextMaterial({
      material_id: HOST_MATERIALS.questions, title: "Subtask information requests",
      text: JSON.stringify({ source: "subtask-questions", works: questions.works }),
    }));
    const directories = runDirectoriesOf(authority, place);
    const characterSkillIds = request.character_skill_ids === undefined ? undefined : [...request.character_skill_ids];
    if (characterSkillIds && !character?.import_snapshot && characterSkillIds.length) throw agentErrors.capability_unavailable("Imported skill selection requires a character with imported skills", { key: "workbench.agent-host.error.import-required" });
    const prompts = composeRoundPrompts(ctx.prompts, request, role, character, authority, prep, caps);
    const images = await attachedImages(request, authority);
    // Each conversation's own work, a part it was handed included: whoever handed it out does not see what it changed. A round of one call is no conversation's.
    const looks = !authority.one_call && hostTools.some(changesFiles) ? lookRole(authority.manifest, { host_tools: hostTools, execution }) : undefined;
    const secondLook = looks && secondLooker(ctx.host, runtimeId, session.owner, session.session, given, authority.manifest, looks, askingNobody(setOffByItself(pieces_of_work)));
    const checkGoal = ownAction<AgentGoalCheckInput, AgentGoalCheckResult>(source, request, rules.done.done_action);
    // Whoever the round needs is up until it is over, and one that is off lets no round of its part begin (C-09).
    if (ctx.parts) kept = await keptFor(adapter.collaboration?.boards, ctx.parts.keepUp, session_id, { space: request.project_id, plugin_id: request.plugin_id, part });
    await beforeStart();
    // Everything was checked: a default location not made yet is made now, before the Runtime is asked to run in it.
    if (place?.kind === "folder" && request.directory) await authority.prepareFolder?.(request.directory.canonical_path);
    assertBeforeStart();
    const callId = authority.call_id;
    const starting: Promise<AgentRunHandle> = adapter.start({
      ...request,
      ...(resolvedTextMaterials.length ? { text_materials: resolvedTextMaterials } : {}),
      ...(actionRefs.length || request.action_tools !== undefined || character?.action_tools ? { action_tools: actionRefs } : {}),
      mcp_tools: mcp,
      mcp_sources: sources,
      role: {
        role_id: role.role_id,
        ...(hostTools.includes(SUBMIT_RESULT_TOOL) && role.result_schema ? { result_schema: structuredClone(role.result_schema) } : {}),
        execution,
        ...(actions ? { actions } : {}),
        ...(gateway ? { action_gateway: gateway } : {}), ...(memoryLookup ? { memory_lookup: memoryLookup } : {}),
        ...(subagents ? { subagents } : {}),
        ...(directories ? { directories } : {}),
        // The person confirmed the default directory's instruction files (batch12-design §3.3): a round there, or in one of the Host's
        // worktrees of it, reads them as the project's; a round in another read-write folder does not (batch 113 D-10).
        ...(directories && authority.directories?.instructions_trusted === true
          && (directories.execution.kind === "worktree" || directories.execution.workspace_id === directories.default) ? { instructions_trusted: true as const } : {}),
        ...(character ? { character, character_instructions: importedCharacterInstructions(character, request.directory?.canonical_path, characterSkillIds) } : {}),
        ...(characterSkillIds === undefined ? {} : { character_skill_ids: characterSkillIds }),
        // A round for what another plugin handed over, its AI or a call of its own, has no side panel, like a role's (S-surface-round).
        ...(part || ctx.parts?.sentFor?.(session_id) && !(handouts && byPerson(handouts, session_id, opens)) ? {}
          : authority.sidePanel ? { side_panel: authority.sidePanel } : authority.sidePanelOff ? { side_panel_off: true as const } : {}), ...(authority.startedBy ? { started_by: authority.startedBy } : {}), ...(authority.one_call ? { one_call: true as const } : {}),
        ...(caller_tells ? { caller_tells: [...caller_tells] } : {}),
        prompts: prompts.map(prompt => ({ ...prompt })),
        ...(memory ? { memory: structuredClone(memory) } : {}),
        skills,
        ...(authority.reply_language ? { reply_locale: authority.reply_language.locale } : {}),
        ...(compaction ? { compaction } : {}),
        preferred: { reasoning_effort: rules.effort, max_output_tokens: rules.max_output_tokens, max_total_tokens: rules.max_total_tokens },
        stuck_after: rules.done.stuck_after,
        host_tools: hostTools,
      },
    }, { beforeStart, assertBeforeStart, childSlot, ...(questions && !handing?.delegate && { informChild: questions.inform }), beforeDispatch: modelDispatch(beforeDispatch, dispatch.sent, dispatch.select, {
      select: dispatch.selectMaterial, deferInstructions: dispatch.deferInstructions, taskSpans: dispatch.taskSpans, replay: dispatch.replay,
      inline() {
        dispatch.selectMaterial(null);
        for (const item of resolvedTextMaterials) if (!item.read_by_range) dispatch.selectMaterial(item.material_id);
      },
    }), assertBeforeDispatch: purpose => { assertBeforeDispatch(purpose); if (purpose !== "stop-record") lookups.assertCurrent(); }, disposeDispatch, ...(pieces_of_work.length ? { pieces_of_work } : {}), ...(authority.revocationSignal ? { revocationSignal: authority.revocationSignal } : {}), ...(authority.handing ? { handing: authority.handing } : {}),
      ...(authority.readHeldText ? { readHeldText: authority.readHeldText } : {}),
      goneSources: goneFor(authority, runtimeId), keptFromAi: subject => ctx.keptFromAi?.(session.owner.project_id, subject) ?? false, ...(authority.goes_on ? { goes_on: authority.goes_on } : {}), ...(saw_pick ? { saw_pick } : {}),
      ...(heard.length ? { delivered_questions: heard } : {}),
      ...(gateway && subagents?.length ? { subagentGateway: subagentExecution(authority, runtimeId,
        { role_id: role.role_id, execution, host_tools: hostTools, character, pieces_of_work, session_id: session.session.session_id }, request, context, source.round.memory, lookups).subagentGateway } : {}),
      ...(work ? { work: structuredClone(work) } : {}),
      ...(checkGoal ? { checkGoal } : {}), ...(secondLook ? { secondLook } : {}), ...(authority.refuseResult ? { refuseResult: authority.refuseResult } : role.reviews ? { refuseResult: async (result, run) => { await starting; return adapter.reviewed?.(run, result as unknown as AgentReviewResult); } } : {}),
      ...(callId ? { call_id: callId } : {}), ...(images.length ? { images } : {}) }), handle = await starting;
    if (widensFrozen(handle, { request, role, execution, actionRefs, gateway, character, characterSkillIds, hostTools, mcp, sources, compaction, skills, replyLocale: authority.reply_language?.locale })) {
      await adapter.control(handle.ref, { kind: "cancel" });
      throw agentErrors.role_execution_exceeded("Runtime widened the frozen role, run cancelled", { key: "common.error.invalid" });
    }
    kept?.follow(adapter, handle.ref, error => { ctx.parts!.failed(handle.ref.session_id, error); });
    // Not kept, it is told once more: nothing is lost by it.
    await handing?.started().catch(() => undefined);
    ctx.host.dispatches(session.owner)?.began(handle);
    // It runs by now: whoever cannot take that in changes nothing about it.
    eachListener("agent-host", "round_begun", ctx.hearing, hear => hear(handle.ref));
    // Not kept, it is told once more.
    eachListener("agent-host", "undone_told", undone ? [undone] : [], one => { one.told(); });
    await stopped?.told().catch(() => undefined);
    return handle;
  } catch (error) { kept?.release(); disposeDispatch(); throw error; }
}
