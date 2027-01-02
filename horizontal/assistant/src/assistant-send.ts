import { CHARACTER_UNAVAILABLE_KEYS, characterIdOf, parseCharacterChoiceRef } from "@molis-ai/molis-work-contracts/modules/characters";
import { ACTION_ERROR_TEXT_KEYS, ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AssistantCharacterRef, AssistantContextSnapshot, AssistantSendInput, AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { actionErrorKind, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { describeManagedBillingTask, isDispatchRefusal } from "@molis-ai/molis-work-service-agent-host";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import { readComposerMaterials } from "./assistant-attachments.js";
import type { AssistantContinuations } from "./assistant-continuations.js";
import { assistantErrors, assistantFailure } from "./assistant-errors.js";
import { checkLanding, stripExternalSessionPersistence } from "./assistant-external-sessions.js";
import { assertRoundToAddress, checkDelivery, checkNamed } from "./assistant-inputs.js";
import { assertSameWorkItem, eventServes, verifyWorkItem, workItemIdOf } from "./assistant-line-actions.js";
import { ownMatter, type OpenMatter, type OwnMatter } from "./assistant-own-matter.js";
import { linkSentMaterials, linkWorkOrigin } from "./assistant-relations.js";
import { assertRoleMaterials, reaskMaterial, type AssistantRoundMaterials } from "./assistant-round-materials.js";
import type { AssistantService } from "./assistant-service.js";
import { assertSendCurrent, assertStoredCharacter, catalogChoice, checkText, roleKey, RUNTIME, sentOriginal, storedCharacter, workPartition, workReference, type AssistantRoundControl, type AssistantSendCaller, type AssistantServicePorts } from "./assistant-service-shared.js";
import type { AssistantStore, StoredRound, StoredWork } from "./assistant-store.js";
import { assertSubtaskWork } from "./assistant-work-control.js";
import { assistantEndControl, assistantWorkEnding, holdAssistantWorkLifetime } from "./assistant-work-lifetimes.js";
import type { AssistantWorkSubtasks } from "./assistant-work-subtasks.js";

export type CreateWorkFn = (
  text: string,
  context: AssistantContextSnapshot | null,
  caller: AssistantRoundControl,
  partition: LocalHostProjectReference,
  serves?: StoredWork["serves"],
  workItemId?: string,
) => Promise<StoredWork>;

export interface SendDeps {
  service: AssistantService;
  store: AssistantStore;
  ports: AssistantServicePorts;
  actorId: string;
  background: AbortController;
  materials: AssistantRoundMaterials;
  createWork: CreateWorkFn;
  goesOnByAct: (existing: StoredWork) => Promise<boolean>;
}

function checkContext(value: unknown): AssistantContextSnapshot | null {
  if (value === undefined || value === null) return null;
  const context = value as AssistantContextSnapshot;
  if (!context || typeof context !== "object" || !context.source || typeof context.source.surface !== "string") throw assistantErrors.invalid("Invalid page context", { key: "common.error.invalid" });
  // Identifiers are lookup keys. A truncated prefix can name a different object or surface.
  const { object, source } = context;
  if (!source.surface || (source.plugin_id !== undefined && typeof source.plugin_id !== "string")
    || (object !== undefined && (!object || typeof object.kind !== "string" || !object.kind || typeof object.id !== "string" || !object.id
      || (object.version !== undefined && typeof object.version !== "string" && typeof object.version !== "number")))) {
    throw assistantErrors.invalid("Invalid page context", { key: "common.error.invalid" });
  }
  // The person's selection and the names of what they look at go whole (decision 91); `truncated` is only the page's own word that it could read part of it.
  const selection = context.selection && typeof context.selection.text === "string" ? { text: context.selection.text, ...(context.selection.truncated ? { truncated: true } : {}) } : undefined;
  return { source: { surface: source.surface, ...(source.plugin_id ? { plugin_id: source.plugin_id } : {}), ...(context.source.title ? { title: String(context.source.title) } : {}) },
    ...(context.object ? { object: { kind: context.object.kind, id: context.object.id, ...(context.object.version !== undefined ? { version: context.object.version } : {}), ...(context.object.title ? { title: String(context.object.title) } : {}) } } : {}),
    ...(selection ? { selection } : {}), ...(context.unsaved ? { unsaved: true } : {}), ...checkLanding(context), captured_at: typeof context.captured_at === "string" ? context.captured_at : new Date().toISOString() };
}

async function holdExistingWorkLifetime(ports: Pick<AssistantServicePorts, "host">, existing: StoredWork) {
  const host = await ports.host().catch(() => null);
  return host ? holdAssistantWorkLifetime(host, existing) : undefined;
}

function validateSendInput(deps: SendDeps, input: AssistantSendInput, caller: AssistantSendCaller, writtenBy?: StoredRound["written_by"]) {
  const author = writtenBy ?? input?.written_by ?? (input?.reask !== undefined ? "host" : undefined);
  const text = input?.reask !== undefined ? readWorkbenchText("workbench.agent-question-card.ask-again", caller.reply_locale ?? deps.ports.lastLocale?.()) : checkText(input?.text, "message");
  checkDelivery(input);
  if (input?.work_id && input.work_item_id !== undefined) assertSameWorkItem(deps.store.get(deps.actorId, input.work_id), workItemIdOf(input.work_item_id));
  const original_input = sentOriginal(input, caller.original_input, writtenBy);
  const materials = deps.service.materialAccess.checkSend(input.materials);
  const context = checkContext(input.context);
  if (input.submission_id !== undefined && (typeof input.submission_id !== "string" || !/^[A-Za-z0-9-]{8,}$/.test(input.submission_id))) throw assistantErrors.invalid("Invalid submission ID", { key: "common.error.invalid" });
  if (input.draft_revision !== undefined && (!input.work_id || !Number.isSafeInteger(input.draft_revision) || input.draft_revision < 1)) throw assistantErrors.invalid("Invalid draft revision", { key: "common.error.invalid" });
  if (input.done_when !== undefined && (typeof input.done_when !== "string" || input.work_id !== undefined)) throw assistantErrors.invalid("Only a new work takes its completion criteria with a message", { key: "common.error.invalid" });
  if (input.subtask) {
    if (input.work_id !== input.subtask.binding?.work_id || !["send", "continue"].includes(input.subtask.operation)
      || input.character !== undefined || input.delivery !== undefined) throw assistantErrors.invalid("Invalid subtask input target", { key: "common.error.invalid" });
    deps.store.get(deps.actorId, input.work_id);
  }
  return { author, text, original_input, materials, context, hand_to: checkNamed(input) };
}

type ReadyGate = { readonly promise: Promise<boolean>; resolve(ready: boolean): void };
function readyGate(): ReadyGate {
  let resolve!: (ready: boolean) => void;
  const promise = new Promise<boolean>(done => { resolve = done; });
  return { promise, resolve };
}

async function handleSendFailure(
  deps: SendDeps,
  error: unknown,
  state: { input: AssistantSendInput; text: string; work?: StoredWork; delivered?: Pick<AssistantSendResult, "outcome" | "run_id">; inputHold?: ReturnType<AssistantContinuations["begin"]>; handed: boolean; accepted: boolean; stillCurrent?: () => boolean; draftCurrent: () => boolean; assertInput?: () => void; stopAgain?: () => Promise<void>; placementAbort?: AbortController; namingReady?: ReadyGate },
): Promise<never> {
  const { input, text, work, delivered, inputHold, handed, accepted, stillCurrent, draftCurrent, assertInput, stopAgain, placementAbort, namingReady } = state;
  // A closed page cannot undo receipt by an existing round. Store the current local
  // snapshot without another executor call. An explicitly cancelled assignment stays
  // claimed for reconciliation, since its authority to continue was withdrawn.
  if (work && delivered && !(error instanceof ActionError && error.code === "assistant.cancelled")) {
    namingReady?.resolve(true);
    try { inputHold?.accept(); }
    finally {
      deps.store.requests.finishRequest(deps.actorId, input.request_id, {
        ...delivered, work: deps.service.reads.publicWork(deps.store.get(deps.actorId, work.work_id), "unreadable"),
        ...(input.submission_id !== undefined ? { submission_id: input.submission_id } : {}),
      });
    }
    assertSendCurrent(stillCurrent);
    const failure = assistantErrors.pending_request("Accepted input could not be presented", { key: "workbench.assistant.error.pending-request" });
    failure.cause = error;
    throw failure;
  }
  inputHold?.release();
  // Unknown only once the input left this Host (the runtime took the round, or a running round was sent the words): a refusal
  // before that, a missing model included, is a known no and frees the request; after it, nothing is replayed.
  const stagingRefused = work?.executor.kind === "assistant" && !accepted && isDispatchRefusal(error)
    && ["agent.material_too_large", "agent.material_batch_too_large", "agent.material_capacity_full", "prompts.not_found", "CONTEXT_BUDGET_EXCEEDED"].includes(String(errorCode(error)));
  const uncertain = handed && !stagingRefused;
  if (!uncertain) {
    placementAbort?.abort();
    namingReady?.resolve(false);
    deps.store.requests.releaseRequest(deps.actorId, input.request_id);
  } else {
    const hasRound = Boolean(work && deps.store.rounds(work.work_id, 1).length > 0);
    if (!hasRound) placementAbort?.abort();
    namingReady?.resolve(hasRound);
  }
  // Begun before anything here is waited for: this Send lets go of the work's input then, and nothing could tell any more whether it is still the latest.
  const stopping = uncertain ? undefined : stopAgain?.();
  if (stillCurrent && !stillCurrent()) { await stopping; throw error; }
  // Nothing the person typed is lost: an unsent message stays as the work's draft (a re-ask's words are the Host's: the draft stays).
  if (work && !work.reply_target) {
    const canKeep = () => { try { assertInput?.(); return true; } catch { return false; } };
    const kept = draftCurrent() && canKeep() ? deps.store.update(deps.actorId, work.work_id, null, { draft: text }, false) : deps.store.get(deps.actorId, work.work_id);
    if (stopping) await stopping;
    const cause = assistantFailure(error);
    const failure = uncertain ? assistantErrors.pending_request("Request acceptance unconfirmed, no replay", { key: "workbench.assistant.error.pending-request" }, { source_code: cause.code }) : cause;
    throw new ActionError(failure.code, "Assistant send failed", { kind: failure.kind, cause, recovery: failure.recovery,
      text_key: failure.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(failure)], text_args: failure.text_args,
      details: { ...failure.details, work: await deps.service.reads.summary(kept) } });
  }
  throw assistantFailure(error);
}

export async function executeAssistantSend(deps: SendDeps, input: AssistantSendInput, caller: AssistantSendCaller, writtenBy?: StoredRound["written_by"], stillCurrent?: () => boolean): Promise<AssistantSendResult> {
  const { service, store, ports, actorId } = deps;
  const validated = validateSendInput(deps, input, caller, writtenBy);
  const { author, text, original_input, context } = validated;
  let materials = validated.materials;
  const claim = store.requests.claimRequest(actorId, String(input.request_id ?? ""), input.work_id);
  if (!claim.claimed) { if (input.work_id) service.subtaskReports.kick(input.work_id); return claim.result; }
  let handed = false, accepted = false;
  let delivered: Pick<AssistantSendResult, "outcome" | "run_id"> | undefined;
  let assignment: Awaited<ReturnType<AssistantWorkSubtasks["observe"]>> | undefined;
  let work: StoredWork | undefined, inputHold: ReturnType<AssistantContinuations["begin"]> | undefined, draftCurrent = () => false;
  let originalInput: ReturnType<AssistantStore["permissionTransitions"]["holdWorkInput"]> | undefined, assertInput: (() => void) | undefined, stopAgain: (() => Promise<void>) | undefined;
  let placementAbort: AbortController | undefined, namingReady: ReadyGate | undefined;
  try {
    const created = !input.work_id;
    const existing = input.work_id ? store.get(actorId, input.work_id) : undefined;
    if (existing && await service.delegations.waitsForTurn(existing)) throw assistantErrors.state("Assignment awaiting execution", { key: "workbench.assistant-line.state-queued" });
    if (existing) originalInput = store.permissionTransitions.holdWorkInput(existing.work_id);
    if (input.subtask) assignment = await service.workSubtasks.observe(input.subtask.binding);
    const lives = existing?.executor.kind === "assistant" && !existing.reply_target && input.delivery !== "after-run";
    const goesOn = lives && caller.own_act === true && await deps.goesOnByAct(existing);
    let assertLifetime = lives && !goesOn ? await holdExistingWorkLifetime(ports, existing) : undefined;
    const partition = existing ? workReference(existing) : await service.partitionOf(caller.project_ref, input.scope);
    const own = caller.holdFolder && original_input && !author && !caller.thread_context && !input.subtask
      && !input.delivery && !input.steer_run_id && !input.about && !existing?.reply_target && !existing?.delegated_by
      && existing?.executor.kind !== "plugin";
    if (input.workspace_id !== undefined && !(own && caller.project_ref?.project_id === partition.project_id))
      throw assistantErrors.scope("A project folder requires a personal Assistant send in this project", { key: "common.error.forbidden" });
    const folder = input.workspace_id !== undefined ? caller.holdFolder!(partition.project_id, input.workspace_id) : undefined;
    materials = await service.materialAccess.documentInputs(materials);
    materials = await readComposerMaterials(materials, { project_ref: partition }, ports);
    if (caller.thread_context) materials = [...materials, caller.thread_context];
    if (caller.session_handoff) materials = [...materials, ...caller.session_handoff];
    if (caller.terminal_reading) materials = [...materials, caller.terminal_reading.material];
    await caller.beforeStart?.();
    assertSendCurrent(stillCurrent);
    const assertOrigin = () => {
      originalInput?.assertCurrent(); assertLifetime?.(); assignment?.assertCurrent();
      requireSynchronous(caller.assertBeforeStart?.(), "Final authority check must be synchronous");
    };
    assertOrigin();
    const scopeActions = ports.scopeActions && (() => ports.scopeActions!({ project_ref: partition }));
    const serves = existing ? undefined : await eventServes(input, scopeActions);
    const workItemId = existing ? existing.work_item_id : await verifyWorkItem(input.work_item_id, scopeActions);
    assertOrigin();
    // One begun from a suggestion is named by the suggestion, not by the notice the page shows over it.
    const named = caller.page_event?.source === "suggestion" ? caller.page_event.words : text;
    work = existing ? store.get(actorId, existing.work_id) : await deps.createWork(named, context, caller, partition, serves, workItemId);
    // The person goes on where the Assistant had looked by itself: from here on it is a conversation of theirs.
    if (work.look && !author) { service.looks.over(work, "stopped"); work = store.update(actorId, work.work_id, null, { look: undefined }); }
    // Before anything is started: its first message is already said in 无痕.
    if (!existing && input.remembering?.incognito) { service.memory.setRemembering(work.work_id, input.remembering); work = store.get(actorId, work.work_id); }
    if (!existing && input.done_when !== undefined) { await service.dispatcher.setDoneWhen(work.work_id, input.done_when); work = store.get(actorId, work.work_id); }
    const billingType = work.executor.kind === "plugin" || work.work_item_id || input.subtask || caller.schedule_label || work.delegated_by || serves
      ? "TASK" : materials.length ? "DOCUMENT" : "CHAT";
    const privateSend = input.remembering?.incognito || service.memory.rememberingState(work)?.incognito;
    const describe = (title?: string) => describeManagedBillingTask(billingType,
      !privateSend && title?.trim() !== text.trim() ? title : undefined);
    describe(!work.title_is_words && !work.title_kept ? work.title : undefined);
    // A new work can be archived and restored while the first executor is still replying.
    originalInput ??= store.permissionTransitions.holdWorkInput(work.work_id);
    if (!existing && ports.workTitle) {
      placementAbort = new AbortController();
      namingReady = readyGate();
      const placementSignal = AbortSignal.any([placementAbort.signal, deps.background.signal]);
      const naming = titleWork(store, actorId, work, named, ports.workTitle, { locale: caller.reply_locale ?? ports.lastLocale?.(), signal: deps.background.signal,
        asked: !caller.schedule_label && !work.delegated_by && !work.reply_target && !work.serves?.length, ready: namingReady.promise, placementSignal }, error => hostLog.warn("assistant", "work_title_failed", error), describe,
        ports.scopeActions && ports.refusedAction && ownMatter(work.work_id, { store, actorId, now: () => new Date(), refused: ports.refusedAction, runsUnasked: (one, view) => store.policies.runsUnasked(view, { kind: "assistant" }, workPartition(one)),
          person: signal => ports.scopeActions!({ project_ref: partition }, undefined, signal ? AbortSignal.any([signal, placementSignal]) : placementSignal),
          remembering: one => service.memory.rememberingState(one), keptFromAi: subject => ports.keptFromAi?.(partition.project_id, subject) ?? false }));
      caller.onNaming?.(naming);
    }
    store.permissionTransitions.assertWorkPermissionTransitionFree(work.work_id);
    if (work.archived || work.delegated_by?.taken_back_at) throw assistantErrors.state("Work archived or taken back", { key: "workbench.assistant.error.work-closed" });
    const workId = work.work_id, original = work;
    assertInput = () => {
      assertOrigin();
      const current = store.get(actorId, workId);
      if (current.archived || current.delegated_by?.taken_back_at || current.executor.kind !== original.executor.kind)
        throw assistantErrors.state("Original work ended or transferred", { key: "workbench.agent-host.error.handout-ended" });
    };
    assertInput();
    store.requests.bindWork(actorId, input.request_id, work.work_id);
    if (created) {
      assertSendCurrent(stillCurrent);
      const delegated = input.origin_material_id ? materials.find(item => item.material_id === input.origin_material_id) : undefined;
      linkWorkOrigin(store.relations, work, context, delegated);
    }
    if (input.subtask) await service.workSubtasks.assert(input.subtask.binding, input.subtask.operation);
    const draftWorkId = work.work_id;
    const ownsDraft = !author && input.about === undefined && (input.draft_revision === undefined
      ? !work.draft || input.work_id === work.work_id : input.draft_revision === work.draft_revision);
    let savedDraft = work.draft_revision; draftCurrent = () => ownsDraft && (!inputHold || inputHold.current())
      && store.get(actorId, draftWorkId).draft_revision === savedDraft;
    if (!created) assertRoundToAddress(Boolean(work.executor.kind === "plugin" ? work.executor.session_id : work.session_id), input);
    if (work.reply_target && caller.thread_request !== work.thread_round?.attempt_id) throw assistantErrors.scope("Reply must continue in the original thread", { key: "workbench.assistant.error.original-comment" });
    if (input.only_if_last && (work.executor.kind !== "assistant" || !work.session_id))
      throw assistantErrors.stale("The original conversation is unavailable", { key: "workbench.assistant-send.run-changed" });
    if ((!author || input.reask !== undefined || input.board_go_on || input.only_if_last) && work.executor.kind === "assistant") {
      inputHold = service.continuations.begin(work, author ? undefined : text, { writeDraft: draftCurrent() });
      // A setup finishing later must not release a pause left by the person's Send.
      if (input.only_if_last && work.continuation_hold)
        throw assistantErrors.stale("The conversation is on hold", { key: "workbench.assistant-send.run-changed" });
      work = inputHold.work; savedDraft = work.draft_revision;
      const previous = stillCurrent;
      stillCurrent = () => (accepted || inputHold!.current()) && (!previous || previous());
    }
    work = await chooseCharacter(store, actorId, ports.characters, work, input.character, assertInput);
    if (created && input.character === undefined && !work.delegated_by && ports.resolveRole) work = await defaultCharacter(store, actorId, ports.resolveRole, work, assertInput);
    if (materials.some(item => item.reference)) materials = await deps.materials.readReferences(work, materials);
    if (validated.hand_to && work.executor.kind === "plugin") throw assistantErrors.invalid("A plugin's conversation hands nothing on", { key: "common.error.invalid" });
    const methods = await deps.materials.chosenMethods(work, materials);
    if (input.reask !== undefined) methods.chosen.push(await reaskMaterial(work, input.reask, store.rounds(work.work_id), (await ports.host()).adapter(RUNTIME)));
    assertRoleMaterials(methods.chosen, store.preferences.budgets(actorId).untrustedChars);
    await caller.beforeStart?.();
    assertSendCurrent(stillCurrent);
    assertInput();
    if (goesOn) {
      // Only now, with all this Send needs at hand: open again as it was before the stop, and held from here on like any other.
      const ending = assistantWorkEnding(await ports.host(), work), last = () => store.rounds(workId, 1).at(-1)?.run_id, before = last();
      await ending?.resume({ beforeEffect: async () => { await caller.beforeStart?.(); assertInput!(); }, assertCurrent: assertInput });
      // It is open for the round that starts now. When none does it is stopped as before, so nothing else goes on in it, unless they said something newer meanwhile.
      stopAgain = async () => { if (inputHold?.current() && last() === before) await (await ending?.begin("stopped", assistantEndControl(store, store.get(actorId, workId))))?.finish(); };
      assertLifetime = await holdExistingWorkLifetime(ports, work);
      assertInput();
    }
    const beforeStart = async () => { await caller.beforeStart?.(); if (input.subtask && !accepted) await service.workSubtasks.assert(input.subtask.binding, input.subtask.operation); };
    const assertBeforeStart = () => { assertInput!(); if (input.subtask) assertSubtaskWork(store, actorId, input.subtask.binding); };
    const result = await service.dispatcher.dispatch(work, text, methods.chosen, context, author, stillCurrent, beforeStart, assertBeforeStart, { id: input.request_id, event: caller.page_event, folder, ...(validated.hand_to ? { hand_to: validated.hand_to } : {}), ...(own && !folder ? { default_folder: true as const } : {}), ...(caller.holdFolder && (input.reask || input.goes_on_run) ? { goes_on_run: input.reask?.run_id ?? input.goes_on_run } : {}), submission_id: input.submission_id, ...(writtenBy === "host" && caller.schedule_label ? { schedule_label: caller.schedule_label } : {}), ...(input.reask !== undefined ? { reask: true as const } : {}), subtask: input.subtask, handed: () => { handed = true; },
      delivered: (run_id, outcome) => {
        delivered = { run_id, outcome };
        if (!author && outcome === "steered") store.personSaid(draftWorkId, run_id);
        // A round already running keeps what it started with; what its next message brings of the terminal is kept with it here.
        if (methods.chosen.length || validated.hand_to) store.addToRound(draftWorkId, run_id, { key: `send.${input.request_id}`, materials: stripExternalSessionPersistence(methods.chosen, context).materials, ...(validated.hand_to ? { hand_to: validated.hand_to } : {}) });
        const reading = caller.terminal_reading;
        if (reading) { reading.taken(); store.joinRound(draftWorkId, run_id, { ...reading.material, terminal: { ...reading.material.terminal!, input: `send.${input.request_id}` } }); }
      }, only_after: input.only_if_last ? input.goes_on_run : undefined, ...(input.gives_up_wait === undefined ? {} : { gives_up_wait: input.gives_up_wait }), steer_run_id: input.steer_run_id, delivery: input.delivery, byHost: Boolean(author) || !original_input, about: input.about, original_input, reply_locale: caller.reply_locale, draftCurrent, connector_categories: methods.categories, bindings: methods.bindings, roles: methods.roles, ...(input.auto_skills === false ? { auto_skills: false as const } : {}) }, { assertCurrent: methods.handoff.assertCurrent, accepted: runId => { accepted = true; methods.handoff.accepted(runId); } });
    delivered = undefined;
    namingReady?.resolve(true);
    if (input.submission_id !== undefined) result.submission_id = input.submission_id;
    try {
      inputHold?.accept();
      if (result.outcome === "started") caller.terminal_reading?.taken();
      assertInput();
      linkSentMaterials(store.relations, work, methods.chosen);
      if (inputHold) result.work = await service.reads.summary(store.get(actorId, work.work_id));
      return result;
    } finally {
      store.requests.finishRequest(actorId, input.request_id, result);
    }
  } catch (error) {
    return handleSendFailure(deps, error, { input, text, work, delivered, inputHold, handed, accepted, stillCurrent, draftCurrent, assertInput, stopAgain, placementAbort, namingReady });
  } finally { namingReady?.resolve(false); assignment?.dispose(); inputHold?.end(); originalInput?.release(); if (work?.delegated_by) service.subtaskReports.kick(work.work_id); }
}

/** The effective role for a new work, kept as its stable choice; the Assistant itself keeps none. */
export async function defaultCharacter(store: AssistantStore, actorId: string, resolveRole: NonNullable<AssistantServicePorts["resolveRole"]>, work: StoredWork,
  assertCurrent?: () => void): Promise<StoredWork> {
  const resolved = await resolveRole(workReference(work));
  if (!resolved) return work;
  const ref = resolved.selection.kind === "assistant" ? null : resolved.selection;
  if (!ref || !resolved.title || resolved.effective.kind !== "role") return work;
  const character_id = characterIdOf(resolved.effective.role);
  assertCurrent?.();
  return store.update(actorId, work.work_id, null, { character: { ref, title: resolved.title, character_id } }, false);
}

/** A choice of role checked against the roles the person may choose for this work now; a role that cannot run is refused, never swapped. */
export async function chooseCharacter(store: AssistantStore, actorId: string, characters: AssistantServicePorts["characters"], work: StoredWork,
  choice: AssistantCharacterRef | null | undefined, assertCurrent?: () => void): Promise<StoredWork> {
  if (choice === undefined) {
    if (work.executor.kind === "assistant") assertStoredCharacter(work.character);
    return work;
  }
  if (choice === null) {
    assertCurrent?.();
    return work.character !== undefined ? store.update(actorId, work.work_id, null, { character: undefined }, false) : work;
  }
  const ref = parseCharacterChoiceRef(choice);
  if (!ref) throw assistantErrors.invalid("Invalid character reference", { key: "common.error.invalid" });
  if (work.executor.kind === "plugin") throw assistantErrors.invalid("Plugin work chooses roles in the plugin", { key: "workbench.assistant.error.plugin-role" });
  if (!characters) throw assistantErrors.invalid("Character service missing", { key: "common.error.invalid" });
  const catalog = await characters(workReference(work)), found = catalog ? catalogChoice(catalog, ref) : null;
  if (!found) throw assistantErrors.invalid("Selected role is no longer available", { key: "common.error.character-removed" });
  if (!found.available) {
    throw assistantErrors.character_unavailable("Selected role disabled", { key: CHARACTER_UNAVAILABLE_KEYS[found.reason] }, { ...(work.delegated_by || work.reply_target ? {} : { action: readWorkbenchText("workbench.assistant.error.turn-role-off") }), reason: found.reason });
  }
  const held = storedCharacter(work.character);
  if (held && roleKey(held.ref) === roleKey(ref) && held.title === found.character.title && held.character_id === found.character.character_id) return work;
  assertCurrent?.();
  return store.update(actorId, work.work_id, null, { character: found.character }, false);
}

/**
 * A title the text model wrote. `kept` marks an answer that is not all it was asked to be (decision 70: the prompt's `title` field did not
 * come back as asked, or the reply was cut off): it is still the work's title, as the model wrote it, and the mark is stored beside it.
 */
export interface DraftedWorkTitle { readonly title: string; readonly kept?: StoredWork["title_kept"]; /** The person will go on with it once it is answered. */ readonly goes_on?: boolean; /** The ID of the open work item it belongs to, of those that were given. */ readonly matter?: string }

/** Asks the text model for a work's title; null when there is no model or the model wrote nothing. */
export type AssistantWorkTitler = (request: string, control: { locale?: UiLanguageTag; signal: AbortSignal; actorId?: string; projectId?: string | null; /** The work the title is for. */ workId?: string; /** The person's open work items, for it to say which one this belongs to. */ matters?: readonly OpenMatter[] }) => Promise<DraftedWorkTitle | null>;

/**
 * Writes an automatic title on a work in the background once it is created, never holding up the Send. It writes only while the work
 * still has the title it started with, the person has not renamed it and it is not put away; a cancel (`signal`) or a failure writes nothing.
 * Whether they will go on with it is kept by the same rule, whatever it is called by then, unless somebody said so before.
 * Placement and continuing the conversation are separate decisions. A failed placement cannot erase a successful naming answer.
 */
export function titleWork(store: Pick<AssistantStore, "get" | "update"> & Partial<Pick<AssistantStore, "rounds">>, actorId: string, work: StoredWork, request: string, titler: AssistantWorkTitler,
  control: { locale?: UiLanguageTag; signal: AbortSignal; /** The person asked for it themselves, not a time they set or a part of other work. */ asked?: boolean; /** Resolves whether the first send delivered a round; omitted when called directly outside send. */ ready?: Promise<boolean>; /** Aborted when automatic placement is cancelled while keeping draft naming intact. */ placementSignal?: AbortSignal }, failed: (error: unknown) => void, onTitle?: (title: string) => void, matter?: OwnMatter): Promise<{ goes_on: boolean | undefined; placement_known: boolean } | undefined> {
  const { ready, placementSignal, ...titleControl } = control;
  const kept = () => {
    let now: StoredWork;
    try { now = store.get(actorId, work.work_id); } catch (error) { if (error instanceof ActionError && error.code === "assistant.not_found") return null; throw error; }
    return now.archived ? null : now;
  };
  return (async () => {
    // Without them it is still named, and stays on the line by itself.
    let placementKnown = true;
    const unavailable = (error: unknown) => {
      placementKnown = false;
      if (!control.signal.aborted) failed(error);
    };
    const matters = control.asked && matter && !placementSignal?.aborted
      ? await matter.open().catch((error: unknown) => {
        if (!placementSignal?.aborted) unavailable(error);
        return [];
      })
      : [];
    control.signal.throwIfAborted();
    const drafted = await titler(request, { ...titleControl, actorId, projectId: workPartition(work), workId: work.work_id, ...(matters.length ? { matters } : {}) });
    control.signal.throwIfAborted();
    const sent = ready ? await ready : true;
    control.signal.throwIfAborted();
    const now = drafted ? kept() : null;
    if (!drafted || !now) return;
    const hasRound = sent && (!ready || !store.rounds || store.rounds(work.work_id, 1).length > 0);
    const own = hasRound ? matters.find(one => one.item_id === drafted.matter) : undefined;
    const untouched = now.title === work.title && !now.renamed, goesOn = hasRound && control.asked && drafted.goes_on && now.goes_on === undefined;
    if (untouched || goesOn) store.update(actorId, work.work_id, now.revision, { ...(untouched ? { title: drafted.title, title_kept: drafted.kept, title_is_words: undefined } : {}), ...(goesOn ? { goes_on: true } : {}) }, false);
    if (untouched && !drafted.kept) onTitle?.(drafted.title);
    if (own && matter && !placementSignal?.aborted) await matter.put(own).catch(error => { if (!placementSignal?.aborted) unavailable(error); });
    control.signal.throwIfAborted();
    return { goes_on: hasRound ? drafted.goes_on : undefined, placement_known: placementKnown };
  })().catch(error => { if (!control.signal.aborted) failed(error); return undefined; });
}
