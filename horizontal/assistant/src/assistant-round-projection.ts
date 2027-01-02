import { ActionError, actionSubjectKey, type ActionChangeText, type ActionView, type WorkExecutorSession } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { finishCursorPage, pageSize, type Page, type PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, type AgentMaterialUse, type AgentMemoryRecallFact, type AgentReviewRequest, type AgentRunView, type AgentSessionView, type CapabilityStepReader } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantActivity, AssistantChanges, AssistantMethod, AssistantPendingReview, AssistantRound, AssistantRoundResult, AssistantUnsettledChange, AssistantWork, AssistantWorkObject, AssistantWorkState, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { SkillPick } from "@molis-ai/molis-work-contracts/services/skills";
import { readWorkbenchRef, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { materialUse, mayHaveRead, mayHaveReadLater } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { t as uiText, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { TO_CONTROL } from "./work-executor.js";
import { assistantErrors, assistantWords, reportedTask, scheduledMessage } from "./assistant-errors.js";
import type { PersonActions } from "./assistant-executor.js";
import { isMaterialExcerpt, methodKey, roundMaterialId, type ReadMaterial } from "./assistant-external-sessions.js";
import { queuedInputs, readAssistantInputs } from "./assistant-inputs.js";
import { describeReview, presentActivity, presentChecks, projectAssistantReview, projectUnsettledWrite, spokenTurns, stopInWords } from "./assistant-present.js";
import { identity } from "./assistant-relations.js";
import { carriedBy, keptFromAi, ownerOf, pageEventText, pendingAssistantControl, readWorkSubject, RUNTIME, sessionProblem, sessionRef, storedCharacter, whereNow, workPartition, type AssistantServicePorts } from "./assistant-service-shared.js";
import type { AssistantStore, StoredRound, StoredRoundResult, StoredWork } from "./assistant-store.js";
import type { AssistantRunSource, AssistantWorkReadsLinks } from "./assistant-work-reads.js";

/** R8, §7 C2: initial display size only. Earlier rounds and the remaining objects have continuation cursors. */
export const WORK_VIEW_PAGE = 30;

export type WorkReadsStore = Pick<AssistantStore, "get" | "objectTitle" | "approvalTitle" | "rememberObjectTitle" | "relations" | "rounds" | "actedIn" | "roundsSince" | "unsettled">;

/** What a round was given of memories, without those an earlier one opened: it did not look at them again. */
function lookedAt(fact: AgentMemoryRecallFact, carried: readonly string[] | undefined): AgentMemoryRecallFact {
  if (!carried?.length) return fact;
  const own = <Item extends { memory_id: string }>(items: readonly Item[]) => items.filter(one => !carried.includes(one.memory_id));
  return { ...fact, injected: own(fact.injected), omitted: own(fact.omitted), selected: own(fact.selected), contexts: fact.contexts.map(one => ({ ...one, references: own(one.references) })) };
}

/** Literal search over the person's transcript only. Do not match a prompt, file body, tool trace or draft. */
export async function matchesWorkConversation(
  store: WorkReadsStore,
  ports: AssistantServicePorts,
  work: StoredWork,
  query: string,
  readExecutor: (work: StoredWork, carried: { plugin_id: string; session_id: string }) => Promise<{ rounds: AssistantRound[] }>,
  check: () => void,
): Promise<boolean> {
  const matches = (text: string) => text.toLocaleLowerCase().includes(query);
  const spoken = (turns: AssistantRound["turns"]) =>
    turns.some(turn => (turn.kind === "user" || turn.kind === "assistant") && matches(turn.text));
  if (matches(work.title)) return true;
  if (work.session_id) {
    const stored = store.rounds(work.work_id).filter(round => round.executor !== "plugin");
    if (stored.some(round => matches(openingText(round)))) return true;
    const adapter = (await ports.host()).adapter(RUNTIME);
    for (let end = stored.length; end > 0; end -= WORK_VIEW_PAGE) {
      check();
      const page = stored.slice(Math.max(0, end - WORK_VIEW_PAGE), end);
      const { views } = await readAssistantInputs(adapter, sessionRef(work), page.map(round => round.run_id));
      if (page.some(round => spoken(spokenTurns(views.get(round.run_id)?.turns ?? [], openingText(round))))) return true;
    }
  }
  check();
  const carried = carriedBy(work);
  if (!carried) return false;
  return (await readExecutor(work, carried)).rounds.some(round => matches(round.text) || spoken(round.turns));
}

/** The rounds run in the executor's session the work carries, read through the executor's own actions. */
export async function readExecutorPart(
  store: WorkReadsStore,
  ports: AssistantServicePorts,
  actorId: string,
  link: AssistantWorkReadsLinks,
  work: StoredWork,
  carried: { plugin_id: string; session_id: string },
): Promise<{ rounds: AssistantRound[]; reviews: AssistantPendingReview[]; unsettled_writes?: AssistantWorkView["unsettled_writes"]; recovery: boolean; starting: boolean; unreadable?: boolean;
  queued_inputs?: AssistantWorkView["queued_inputs"]; problem?: { message: string; action?: string } }> {
  let read: WorkExecutorSession;
  try { read = await (await link.executorOf(work, undefined, TO_CONTROL)).read(carried.session_id, 6); }
  catch { return { rounds: [], reviews: [], recovery: false, starting: false, unreadable: true, problem: { message: readWorkbenchText("workbench.assistant.error.executor-session") } }; }
  const stored = new Map(store.rounds(work.work_id).map(round => [round.run_id, round]));
  const boundary = link.startingAt(work.work_id, carried.session_id, read.runs);
  const visible = read.runs.filter((run, index) => index < boundary || stored.has(run.ref.run_id));
  const rounds = unreadStill(visible.map((run): AssistantRound => {
    const own = stored.get(run.ref.run_id);
    // A round opened elsewhere, or a start whose reply was lost, can still have
    // an original in the executor's session. An unbound task is no such receipt.
    // One that goes on by itself has those of the round it goes on from, which are shown there. A plugin need not say how a round was started.
    const { frozen }: Partial<Pick<AgentRunView, "frozen">> = run, original = frozen?.continued_from ? undefined : run.original_input;
    const view = projectRoundView(link, {
      ...(own ?? { run_id: run.ref.run_id, executor: "plugin", text: original?.text ?? "", materials: [], context: null, started_at: run.started_at }),
      // A brief another AI handed over is none of the person's words, whoever keeps the round.
      ...(original?.written_by === "host" ? { written_by: "host" } : {}),
    }, run, undefined);
    // Only the executor can re-ask its own question. Keep it in the step history after the run ends.
    return { ...view, executor: "plugin" as const, ...(frozen?.continued_from ? { goes_on: true as const } : {}), awaiting_input: isTerminalAgentPhase(run.phase) ? [] : view.awaiting_input };
  }), new Map(visible.map(run => [run.ref.run_id, run])));
  const host = await ports.host();
  const waiting = new Set(rounds.filter(round => round.phase === "awaiting-review").map(round => round.run_id));
  const reviews = read.runtime_session_id ? (await readPendingReviews(store, actorId, host, { ...work, session_id: read.runtime_session_id })).filter(review => review.run_id !== null && waiting.has(review.run_id)) : [];
  const session = read.runtime_session_id ? await host.adapter(RUNTIME).readSession({ runtime_id: RUNTIME, session_id: read.runtime_session_id }).catch(() => null) : null, unsettled = await readUnsettledWrites(host, work, session);
  return { rounds, reviews, ...(unsettled.length ? { unsettled_writes: unsettled } : {}), starting: visible.length !== read.runs.length, recovery: Boolean(read.recovery) || waitsForWord(session, session?.latest_run?.phase), ...queuedInputs(read),
    ...(read.recovery ? { problem: { message: readWorkbenchText("workbench.assistant.error.executor-check"), action: uiText.text("workbench.assistant-work-reads.check-executor-s-page") } } : {}) };
}

export async function readAssistantPart(
  store: WorkReadsStore,
  ports: AssistantServicePorts,
  actorId: string,
  link: AssistantWorkReadsLinks,
  work: StoredWork,
  readMethods: (project: LocalHostProjectReference) => Promise<AssistantMethod[]>,
  before?: string,
  capture?: (source: AssistantRunSource) => void,
): Promise<{ sourceViews: AgentRunView[]; rounds: AssistantRound[]; earlier_rounds?: string; withdrawn_reviews?: AssistantWorkView["withdrawn_reviews"]; unsettled_writes?: AssistantWorkView["unsettled_writes"]; reviews: AssistantPendingReview[]; recovery: boolean; problem?: { message: string; action?: string };
  memory: Map<string, AgentMemoryRecallFact>;
  /** Host-only. The current work's undo rows use the same project release and language as its steps. */
  undoTitles?: CapabilityStepReader["titles"];
  queued_inputs?: AssistantWorkView["queued_inputs"] }> {
  const host = await ports.host();
  const adapter = host.adapter(RUNTIME);
  const stored = store.rounds(work.work_id).filter(round => round.executor !== "plugin");
  const end = before === undefined ? stored.length : stored.findIndex(round => round.run_id === before);
  if (end < 0) throw assistantErrors.not_found("Turn not found in work", { key: "workbench.assistant.error.round-missing" });
  const start = Math.max(0, end - WORK_VIEW_PAGE);
  const page = stored.slice(start, end);
  const { session, views } = await readAssistantInputs(adapter, sessionRef(work), page.map(round => round.run_id));
  const recovery = session?.recovery;
  const hasMethods = page.some(round => round.materials.some(item => item.method) || views.get(round.run_id)?.skill_reads?.length);
  const [stepWords, methods] = await Promise.all([ports.stepWords?.(work),
    hasMethods ? readMethods(work.project_ref).catch(() => [] as AssistantMethod[]) : []]);
  const labels = new Map<string, string | undefined>();
  for (const method of methods) {
    const key = methodKey(method);
    labels.set(key, labels.has(key) ? undefined : method.kind === "skill" ? method.skill.name : method.name);
  }
  const late = store.unsettled(actorId, work.work_id);
  const rounds = unreadStill(page.map((round): AssistantRound => ({ ...projectRoundView(link, round, views.get(round.run_id), stepWords, labels, late), executor: "assistant" as const })), views, end < stored.length);
  const last = page.at(-1), current = last && views.get(last.run_id);
  if (last && current) capture?.({ run: current, project: view => projectRoundView(link, last, view, stepWords, labels, late) });
  const earlier = start > 0 ? { earlier_rounds: stored[start]!.run_id } : {};
  const waiting = new Set(rounds.filter(round => round.phase === "awaiting-review").map(round => round.run_id));
  const memory = new Map([...views].filter(([, view]) => view.memory_recalled).map(([runId, view]) => [runId, lookedAt(view.memory_recalled!, view.memory_carried)]));
  const withdrawn: NonNullable<AssistantWorkView["withdrawn_reviews"]> = work.archived || rounds.at(-1)?.phase === "stopped" ? host.reviews.list(ownerOf(work), "rejected").flatMap(request => {
    if (request.run?.session_id !== work.session_id) return [];
    const receipt = host.reviews.receipt(request.review_id);
    return receipt?.source?.kind === "person" && receipt.source.handoff && !receipt.delivery_error
      ? [{ review_id: request.review_id, version: request.reference.version, run_id: request.run?.run_id ?? null,
        summary: describeReview(request.document).summary }] : [];
  }) : [];
  const unsettled = await readUnsettledWrites(host, work, session);
  return { rounds, ...earlier, ...(withdrawn.length ? { withdrawn_reviews: withdrawn } : {}), ...(unsettled.length ? { unsettled_writes: unsettled } : {}), sourceViews: [...views.values()], reviews: [...(await readPendingReviews(store, actorId, host, work)).filter(review => review.run_id !== null && waiting.has(review.run_id))], recovery: Boolean(recovery) || waitsForWord(session, session?.latest_run?.phase), memory,
    undoTitles: stepWords?.titles,
    ...queuedInputs(session),
    ...sessionProblem(recovery, rounds, session) };
}

export async function readWorkObjectPage(
  store: WorkReadsStore,
  ports: AssistantServicePorts,
  actorId: string,
  work: StoredWork,
  request?: PageRequest,
): Promise<Page<AssistantWorkObject>> {
  const relations = store.relations.forWork(identity(work));
  const cursor = pageCursor(["text", "text", "text"], actorId, ["assistant.objects", work.work_id]);
  const after = cursor.decode(request?.cursor);
  const start = after ? relations.findIndex(row => row.relation === after[0] && row.object.kind === after[1] && row.object.id === after[2]) + 1 : 0;
  if (after && !start) throw new ActionError("actions.input_invalid", "Invalid work page cursor", { text_key: "common.error.invalid" });
  const size = pageSize(request?.page_size, request ? WORK_VIEW_PAGE : Math.max(1, relations.length));
  const page = finishCursorPage(relations.slice(start, start + size + 1), size, row => cursor.encode(row.relation, row.object.kind, row.object.id));
  return page.items.length ? { items: await readObjects(store, ports, actorId, work, page.items), next_cursor: page.next_cursor } : { items: [], next_cursor: null };
}

type WorkRelations = readonly ReturnType<AssistantStore["relations"]["forWork"]>[number][];

/** What the rounds in view made or were given, beyond the page of objects already read: a row under an answer opens its object however many the work has. */
export async function readRoundObjects(store: WorkReadsStore, ports: AssistantServicePorts, actorId: string, work: StoredWork, rounds: readonly AssistantRound[], read: readonly AssistantWorkObject[]): Promise<AssistantWorkObject[]> {
  const key = (relation: string, { kind, id }: { kind: string; id: string }) => JSON.stringify([relation, kind, id]);
  const wanted = new Set(rounds.flatMap(round => [...(round.made ?? []).map(item => key("result", item.subject)), ...round.materials.flatMap(item => item.object ? [key("material", item.object)] : [])]));
  for (const object of read) wanted.delete(key(object.relation, object.subject));
  const missing = wanted.size ? store.relations.forWork(identity(work)).filter(row => wanted.has(key(row.relation, row.object))) : [];
  return missing.length ? readObjects(store, ports, actorId, work, missing) : [];
}

/** Each relation read again from its owner, as the person. */
async function readObjects(store: WorkReadsStore, ports: AssistantServicePorts, actorId: string, work: StoredWork, relations: WorkRelations): Promise<AssistantWorkObject[]> {
  const named = new Map<string, string>();
  for (const round of store.rounds(work.work_id)) {
    const object = round.context?.object;
    if (object?.title) named.set(actionSubjectKey(object), object.title);
  }
  const nameOf = (object: { kind: string; id: string }) => named.get(actionSubjectKey(object)) || store.objectTitle(actorId, workPartition(work), object) || object.id;
  let actions: PersonActions | null = null;
  let views: readonly ActionView[] = [];
  try {
    actions = await ports.scopeActions?.(work) ?? null;
    views = actions ? await actions.discover() : [];
  } catch {
    actions = null;
  }
  return Promise.all(relations.map(async (relation): Promise<AssistantWorkObject> => {
    const base = { relation: relation.relation, subject: { kind: relation.object.kind, id: relation.object.id }, recorded_revision: relation.object.revision, recorded_at: relation.recorded_at };
    const result = actions && await readWorkSubject(workPartition(work), actions, views, relation.object.kind, relation.object.id, "person")
      .catch((error: unknown) => { if (keptFromAi(error)) return null; throw error; });
    if (result && typeof result !== "string") {
      const { context } = result;
      const changed = relation.object.revision !== null && context.revision !== relation.object.revision;
      if (context.title) store.rememberObjectTitle(actorId, workPartition(work), relation.object, context.title);
      const item: AssistantWorkObject = { ...base, title: context.title || nameOf(relation.object), current_revision: context.revision, state: changed ? "changed" as const : "current" as const,
        ...(context.open ? { open: context.open } : {}) };
      return item;
    }
    if (result === "missing" || result === "moved") {
      const moved = await whereNow(work, actions, relation.object);
      if (moved) return { ...base, title: moved.title, current_revision: null, state: "moved" as const, moved_to: moved.to };
      return { ...base, title: nameOf(relation.object), current_revision: null, state: result };
    }
    return { ...base, title: nameOf(relation.object), current_revision: null, state: "unavailable" as const };
  }));
}

/** No round runs, and a write nobody knows the outcome of still waits for the person's word on it. */
export const waitsForWord = (read: Pick<AgentSessionView, "unsettled_write"> | null | undefined, latest: string | null | undefined): boolean => Boolean(read?.unsettled_write && latest && isTerminalAgentPhase(latest));

/** The writes nobody knows the outcome of that hold this conversation, its tree's own and of what works for it (`AssistantWorkView.unsettled_writes`), as their cards had them. */
async function readUnsettledWrites(host: AgentHost, work: StoredWork, session: AgentSessionView | null | undefined): Promise<NonNullable<AssistantWorkView["unsettled_writes"]>> {
  const holding = session ? [...session.unsettled_write ? [session.session.session_id] : [], ...session.unsettled_below ? await host.unsettledBelow(session.session.session_id) : []] : [];
  if (!holding.length) return [];
  await host.reviews.refresh(ownerOf(work)).catch(() => undefined);
  return host.reviews.list(ownerOf(work), "approved").flatMap(request => {
    const receipt = host.reviews.receipt(request.review_id);
    return receipt?.effect_uncertain && receipt.holds_session && holding.includes(receipt.holds_session)
      ? [projectUnsettledWrite(request)] : [];
  });
}

export async function readPendingReviews(store: WorkReadsStore, actorId: string, host: AgentHost, work: StoredWork, own: (review: AgentReviewRequest) => boolean = review => review.run?.session_id === work.session_id): Promise<AssistantPendingReview[]> {
  const pending = host.reviews.list(ownerOf(work), "pending").filter(own);
  if (!pending.length) return [];
  const titles = new Map<string, { kind: string; title?: string } | null>();
  const remember = (object: { id: string; kind: string }, title?: string | null) => {
    const previous = titles.get(object.id);
    if (previous === null || previous && previous.kind !== object.kind) titles.set(object.id, null);
    else titles.set(object.id, { kind: object.kind, title: title || previous?.title });
  };
  const partition = workPartition(work);
  for (const { object } of store.relations.forWork(identity(work))) {
    remember(object, store.objectTitle(actorId, partition, object));
  }
  for (const round of store.rounds(work.work_id)) {
    const object = round.context?.object;
    if (object) remember(object, object.title);
  }
  const titleOf = (value: string) => {
    const local = titles.get(value);
    if (local === null) return null;
    if (!local && !(/^[\w.:-]{8,200}$/.test(value) && /\d/.test(value))) return null;
    return store.approvalTitle(actorId, partition, value, local);
  };
  const rows = await host.reviews.readMany(pending.map(review => review.review_id));
  return rows.flatMap(row => {
    if (row.receipt?.status !== "pending") return [];
    const { keep: _keep, ...once } = row.decisions, lasts = !work.reply_target && !work.archived;
    return [projectAssistantReview(row.request, titleOf, lasts ? row.decisions : once)];
  });
}

/** An entry without the Host's own references: only that its edits can be read back, and in how many places they were. */
function madeView({ maybe_new: _kept, views, ...item }: StoredRoundResult): AssistantRoundResult {
  if (item.change !== "updated" || !views?.length) return item;
  const told = views.length === item.call_ids.length && views.every(view => view.places !== undefined);
  return { ...item, changed: told ? { places: views.reduce((sum, view) => sum + view.places!, 0) } : {} };
}

/** What a round's edits did to one object: each read from its owner as the person, and edits that follow on from one another shown as one. */
export async function readRoundChanges(actions: PersonActions, made: Pick<StoredRoundResult, "views">): Promise<AssistantChanges> {
  const changes: AssistantChanges["changes"] = [];
  let gone: unknown;
  for (const { reference, input } of made.views ?? []) {
    let read: ActionChangeText;
    // One taken back, or too old to be kept, is not there any more. The round's other edits are still shown.
    try { read = await actions.invoke(reference, input) as ActionChangeText; } catch (error) { if ((error as { kind?: unknown } | null)?.kind !== "not_found") throw error; gone = error; continue; }
    for (const change of read.changes) {
      const last = changes.at(-1);
      if (last && last.after === change.before) Object.assign(last, { name: change.name, after: change.after }); else changes.push({ ...change });
    }
  }
  if (gone && !changes.length) throw gone;
  return { changes: changes.filter(change => change.before !== change.after) };
}

/** What a round did to each file it wrote, from the Host's own record of every write that was made: edits of one file that follow on from one another shown as one. */
export async function readRoundFiles(host: AgentHost, work: StoredWork, run_id: string): Promise<AssistantChanges> {
  await host.reviews.refresh(ownerOf(work));
  const files = new Map<string, AssistantChanges["changes"]>();
  for (const { review_id, run, document } of host.reviews.list(ownerOf(work), "approved")) {
    if (document.kind !== "text-edit" || run?.run_id !== run_id || run.session_id !== work.session_id || !host.reviews.receipt(review_id)?.effect_settled) continue;
    const { target_path: name, before_text, after_text: after } = document;
    const before = before_text ?? "", edits = files.get(name) ?? [], last = edits.at(-1);
    if (last && last.after === before) last.after = after; else files.set(name, [...edits, { name, before, after }]);
  }
  return { changes: [...files.values()].flat().filter(change => change.before !== change.after) };
}

/** What an owner answered after the round had stopped waiting stands on the step that asked. A call id the round used twice names neither. */
function withLateAnswers(activity: AssistantActivity[], run_id: string, late: readonly Pick<AssistantUnsettledChange, "step" | "state">[]): AssistantActivity[] {
  const mine = late.filter(change => change.step?.run_id === run_id);
  return mine.length ? activity.map(item => {
    const change = mine.find(one => one.step!.call_id === item.call_id);
    return change && item.state === "unknown" && !item.said_at && activity.filter(other => other.call_id === item.call_id).length === 1 ? { ...item, settled: change.state } : item;
  }) : activity;
}

/**
 * What became of each material of a round that is over, by its frozen start (how each was given), its steps (which were opened) and its replies
 * (which are cited). One the start does not list came with a later message, or is a role or a method: nothing follows it, so nothing is said.
 */
function materialUses(link: Pick<AssistantWorkReadsLinks, "citedMaterials">, round: StoredRound, view: AgentRunView | undefined): (material: ReadMaterial, index: number) => AgentMaterialUse | undefined {
  const frozen = view?.frozen;
  if (!frozen || !isTerminalAgentPhase(view.phase) || !round.materials.length) return () => undefined;
  const texts = new Map(frozen.text_materials.map(item => [item.material_id, item])), images = new Set(frozen.image_materials?.map(item => item.material_id));
  const opened = new Set(view.activity.flatMap(item => item.state === "completed" && item.read_material_id ? [item.read_material_id] : []));
  const cited = link.citedMaterials(view.turns.flatMap(turn => turn.kind === "assistant" ? [turn.text] : []), round.materials.map(item => item.citation));
  return (material, index) => {
    if (material.method) return undefined;
    if (images.has(material.material_id)) return "given";
    const id = roundMaterialId("material", material.material_id), given = texts.get(id), { object } = material;
    // A thing named with nothing of it read for the round gave the AI its name alone.
    if (!given || object && !material.text) return undefined;
    // The reader itself took only the beginning of the file: all the AI was given is that beginning.
    const delivery = given.delivery ?? "full";
    return materialUse({ delivery: delivery === "full" && isMaterialExcerpt(material) ? "clipped" : delivery, cited: cited.has(index), opened: opened.has(id),
      unsure: mayHaveRead({ ...(object ? { subject: object } : {}), file: Boolean(material.file_attachment) }, view.activity) });
  };
}

/**
 * "Never opened" and "only its beginning" stand for the conversation, not for the one round a material came with: a later round reads an
 * attachment again (`earlierAttachments`), is given the same thing once more, or reads it through its owner. Where one may have, the earlier
 * place says nothing. `more`: there are later rounds that were not read here, so nothing is known of them.
 */
function unreadStill(rounds: readonly AssistantRound[], views: ReadonlyMap<string, Pick<AgentRunView, "activity">>, more = false): AssistantRound[] {
  type Given = AssistantRound["materials"][number];
  const same = (one: Given, other: Given) => one.file_attachment ? one.file_attachment.subject.id === other.file_attachment?.subject.id
    : one.object !== undefined && one.object.kind === other.object?.kind && one.object.id === other.object.id;
  const readLater = (material: Given, later: readonly AssistantRound[]) => mayHaveReadLater({ ...(material.object ? { subject: material.object } : {}), file: Boolean(material.file_attachment) },
    later.map(({ run_id, materials }) => ({ again: materials.some(other => same(material, other)), steps: views.get(run_id)?.activity ?? [] })));
  return rounds.map((round, at) => ({ ...round, materials: round.materials.map(material => {
    if (material.use !== "unopened" && material.use !== "clipped" || !more && !readLater(material, rounds.slice(at + 1))) return material;
    const { use: _use, ...rest } = material;
    return rest;
  }) }));
}

function projectRoundView(
  link: Pick<AssistantWorkReadsLinks, "holdsImage" | "citedMaterials" | "arrivals">,
  round: StoredRound,
  view: AgentRunView | undefined,
  stepWords: CapabilityStepReader | undefined,
  labels?: ReadonlyMap<string, string | undefined>,
  late: readonly Pick<AssistantUnsettledChange, "step" | "state">[] = [],
): AssistantRound {
  const character = storedCharacter(round.character);
  const text = openingText(round);
  const turns = spokenTurns(view?.turns ?? [], text), activity = view?.activity ?? [];
  const useOf = materialUses(link, round, view);
  return { run_id: round.run_id, ...(round.submission_id ? { submission_id: round.submission_id } : {}), ...(round.folder ? { folder: round.folder } : {}), text, context: round.context, started_at: round.started_at, ...(character ? { character } : {}), ...(round.written_by === "host" || round.written_by === "assistant" ? { written_by: "host" as const } : {}),
    ...(round.arrived?.length ? { arrived: link.arrivals(round.arrived) } : {}),
    ...(round.opening?.kind === "subtask-update" || round.opening?.kind === "arrived" ? { trigger: round.opening.kind } : round.opening?.kind === "delegation" ? { person_said: round.opening.person_said } : {}),
    materials: round.materials.map((material: ReadMaterial, index) => {
      const { text: _text, reading: _reading, ...rest } = material;
      const use = useOf(material, index);
      if (use) rest.use = use;
      if (isMaterialExcerpt(material)) rest.truncated = true;
      if (rest.kind === "image" && rest.image && !link.holdsImage(rest.image)) return { ...rest, expired: true };
      const name = rest.method && labels?.get(methodKey(rest.method));
      return rest.method && name ? { ...rest, title: name, method: { ...rest.method, name } } : rest;
    }),
    phase: view?.phase ?? "unknown", turns, activity: withLateAnswers(presentActivity(stepWords?.(activity) ?? activity, view ? isTerminalOrReconcilingAgentPhase(view.phase) : false, round.materials, view?.checks), round.run_id, late),
    ...(presentChecks(view?.checks) ?? {}),
    ...(view?.pictures ? { pictures: view.pictures } : {}), ...(view?.surface_wait ? { surface_wait: view.surface_wait } : {}), ...(round.made?.length ? { made: round.made.map(madeView) } : {}), ...(round.relations?.some(one => !one.answered) ? { relations: round.relations.flatMap(({ relation_id, answered }) => answered ? [] : [relation_id]) } : {}), awaiting_input: view?.awaiting_input ?? [],
    ...(view?.usage ? { usage: view.usage } : {}), ...roundModel(view), ...(view?.stop_reason ? { stop_reason: stopInWords(view, view.frozen?.budget?.max_turns) } : {}),
    ...(view?.stop_reason_code ? { stop_reason_code: view.stop_reason_code } : {}), ...(view?.stop_category === "no-progress" ? { stuck: true as const } : {}),
    ...(view?.retry_wait ? { retry_wait: { ...view.retry_wait } } : {}), ended_at: view?.ended_at ?? null,
    ...(view && round.executor !== "plugin" ? { skills: roundSkillPicks(round, view).map(item => ({
      ...item, name: labels?.get(methodKey({ kind: "skill", ref: item.ref })) ?? item.name,
    })) } : {}) };
}

/**
 * The Skills one round used (SKL-11): those the person named for it (its materials, as stored), then those the round read of its own
 * choice. A method that was only offered is not a pick. A named one is listed once, as named.
 */
export function roundSkillPicks(round: Pick<StoredRound, "materials">, view: Pick<AgentRunView, "skill_reads">): SkillPick[] {
  const picks = new Map<string, SkillPick>(round.materials.flatMap(item => item.kind === "method" && item.method?.kind === "skill"
    ? [[skillSelectionKey(item.method.ref), { ref: item.method.ref, name: (item.method as { name?: string }).name ?? item.title, picked: "named" as const }] as const] : []));
  for (const read of view.skill_reads ?? []) {
    const key = skillSelectionKey(read.ref);
    if (!picks.has(key)) picks.set(key, { ...read, picked: "auto" });
  }
  return [...picks.values()];
}

/** Render a historical opening in the viewer's locale without changing the stored task or re-reading a caption. */
function openingText(round: StoredRound): string {
  const event = round.opening;
  switch (event?.kind) {
    case "page": return pageEventText(event.event);
    case "scheduled": return readWorkbenchRef(scheduledMessage({ label: event.label, text: round.text }));
    case "report": return event.tasks.map(task => [readWorkbenchRef(reportedTask(task)), task.detail].filter(Boolean).join("\n")).join("\n");
    case "handback": return event.results.map(from => readWorkbenchRef(assistantWords("workbench.assistant-notice.result", { from, title: event.title }))).join("\n");
    case "folder-answer": return "";
    case "parked-answer": return readWorkbenchText("workbench.assistant-parked-answer.resume");
    case "subtask-update": return readWorkbenchText("workbench.assistant-notice.subtask-update");
    case "reask": return readWorkbenchText("workbench.agent-question-card.ask-again");
    default: return round.text;
  }
}

/** The fields `T` may leave out. */
type OptionalOf<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? K : never }[keyof T];

/**
 * A work as the person sees it: the `AssistantWork` contract's fields, each taken by name from what is stored. Whatever
 * else a stored body holds (the host's own bookkeeping, or a key an older version wrote) never reaches the view.
 * Both halves name every field the contract has, so a field the contract gains and this leaves out does not compile.
 */
export function workView(work: StoredWork, state: AssistantWorkState, delegated_by: AssistantWork["delegated_by"]): AssistantWork {
  let origin = work.origin;
  if (origin && work.report) origin = { ...origin, title: readWorkbenchText("workbench.assistant-notice.report-origin") };
  else if (origin && work.delegated_by) {
    const { origin_character, title } = work.delegated_by;
    const source = readWorkbenchText("workbench.assistant.delegation-origin", undefined, textArgs({ title }));
    origin = { ...origin, title: origin_character ? `${origin_character.title} · ${source}` : source };
  }
  const view: AssistantWork = {
    work_id: work.work_id, executor: work.executor, revision: work.revision, title: work.title, scope: work.scope, origin, state,
    session_id: work.session_id, draft: work.draft, draft_revision: work.draft_revision, created_at: work.created_at, updated_at: work.updated_at, archived: work.archived,
  };
  const optional: { [K in OptionalOf<AssistantWork>]-?: AssistantWork[K] | undefined } = {
    pending_control: pendingAssistantControl(work, state),
    held_drafts: work.held_drafts, reply_target: work.reply_target, scope_title: work.scope_title, delegated_by, terminal_hidden: work.terminal_hidden,
    character: storedCharacter(work.character),
    work_item_id: work.work_item_id, serves: work.serves, line_event: work.line_event, unlisted: work.look && true,
  };
  // An optional field is in the view only when the work has it.
  for (const key of Object.keys(optional) as Array<keyof typeof optional>) if (optional[key] !== undefined) Object.assign(view, { [key]: optional[key] });
  return view;
}

/** The model a round really ran on, from the run's own frozen start and switch (specs/visual-ui-experience VUX-11); none without a run. */
export function roundModel(run: AgentRunView | undefined): Pick<AssistantRound, "model"> {
  if (!run?.frozen?.model_id) return {};
  const { model_id, model_context } = run.frozen, now = run.model_switch?.now;
  return { model: { model_id, ...(now && now !== model_id ? { now } : {}), ...(model_context ? { window_tokens: model_context.window_tokens } : {}) } };
}
