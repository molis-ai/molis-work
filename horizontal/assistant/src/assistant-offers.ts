import { assistantErrors } from "./assistant-errors.js";
import { belongsElsewhere, RUNTIME, workPartition } from "./assistant-service-shared.js";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { randomUUID } from "node:crypto";
import { exactBoundActionView, findSubjectReaders, type ActionReference, type ActionSubjectContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentActionOffer, AgentOfferCard } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import type { AssistantCard, AssistantContextSnapshot, AssistantPageCardInput, AssistantPreparedCard, AssistantWorkCard, AssistantWorkCardItem } from "@molis-ai/molis-work-contracts/services/assistant";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { actionReferenceOf, cardInputValues, dismissActionCard, draftActionCard, runActionCard, sweepActionCard, type ActionCardPorts, type ActionCardRefusal } from "@molis-ai/molis-work-plugin-sdk";
import { cardView } from "./assistant-present.js";
import { isExternalSessionObject, isExternalSessionSurface } from "./assistant-external-sessions.js";
import { identity } from "./assistant-relations.js";
import type { AssistantJobs } from "./assistant-jobs.js";
import { assertPersonDecisionProject, type AssistantPersonDecision, type PersonActions } from "./assistant-executor.js";
import { AUTOMATION_ADOPTION_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import type { AssistantStore, StoredCard, StoredWork } from "./assistant-store.js";
import type { SentWithTurn } from "./assistant-turn-context.js";
import { SURFACES_PROVIDER_ID, surfaceCompositionActions, type HomeCardItem, type HomePieceContent, type SurfaceBlockOffer, type SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The Assistant's codes for the shared card rules' refusals. */
const REFUSALS = {
  revoked: () => assistantErrors.action_revoked("Card action revoked", { key: "workbench.assistant.error.card-unavailable" }),
  invalid: () => assistantErrors.invalid("Invalid card input", { key: "common.error.invalid" }),
  conflict: () => assistantErrors.conflict("Card state changed", { key: "workbench.assistant.error.card-refresh" }),
} satisfies Record<ActionCardRefusal, () => Error>;

/** The entry partition for this card, including the personal space for a Home entry. */
interface OfferCaller {
  project_ref: LocalHostProjectReference;
  assertBeforeStart?(): void;
}

/**
 * What the action cards need from the Assistant: its store, its clock, reading the object a card acts on, the authority a
 * work runs with, watching a job a card started, and starting a work for a page's card. Nothing else of the service.
 */
interface OfferPorts {
  readonly store: AssistantStore;
  readonly actorId: string;
  now(): Date;
  /** IANA zone the person works in, so a card's "today" is theirs. */
  readonly timeZone?: string;
  readSubject(work: StoredWork, subject: { kind: string; id: string }): Promise<ActionSubjectContext | "missing" | null>;
  /** Whether the person keeps this subject from AI in the work's space (C-11 / kept_from_ai). */
  keptFromAi?(work: StoredWork, subject: { kind: string; id: string }): boolean;
  /** `round`: the turn a pressed card was suggested in, whose page and materials its action may still read. */
  authority(work: StoredWork, round?: SentWithTurn): Promise<AgentStartAuthority>;
  /** The background jobs works follow: a card that starts one shows it running until it ends. */
  readonly jobs: Pick<AssistantJobs, "follow" | "claimForCard" | "settleLinkedCard">;
  createWork(title: string, scope: PartitionId | undefined, context: AssistantContextSnapshot, caller: OfferCaller): Promise<StoredWork>;
  /** The person's own actions in a work's scope: the only way a card the Host placed for the person runs. */
  personActions?(work: StoredWork, decision?: AssistantPersonDecision): Promise<PersonActions>;
  /** Record the undo of an effect already made, even if a following effect cannot complete. */
  personUndo?(work: StoredWork, view: ActionView, output: unknown): void;
  /** Such a card ran: kept as the work's result, with the undo its action declares. */
  personRan?(work: StoredWork, view: ActionView, input: unknown, output: unknown): void;
}

/** A card the Host prepares for the person and places in a work it keeps for that purpose (`placeForPerson`). */
export interface HostCardInput {
  /** What the work is kept for (one work per key and project): a later card with the same key goes in the same work. */
  key: string;
  work_title: string;
  scope: PartitionId;
  source: { surface: string; title?: string };
  card: AssistantPreparedCard;
}

/** A page's prepared card, shaped as the contract says; anything else is refused before any check runs. */
function checkPreparedCard(card: AssistantPreparedCard | undefined, most: number): AssistantPreparedCard {
  const text = (value: unknown) => {
    if (typeof value !== "string" || !value.trim()) throw assistantErrors.invalid("Required card field is empty", { key: "common.error.invalid" });
    return value.trim();
  };
  if (!card || typeof card !== "object") throw assistantErrors.invalid("Missing action card", { key: "common.error.invalid" });
  const ref = card.reference;
  if (!ref || typeof ref.capability_id !== "string" || !ref.capability_id || typeof ref.provider_id !== "string" || !ref.provider_id) {
    throw assistantErrors.invalid("Missing exact card action reference", { key: "common.error.invalid" });
  }
  const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === "string");
  if (card.editable !== undefined && !strings(card.editable)) throw assistantErrors.invalid("Invalid editable fields", { key: "common.error.invalid" });
  const missing = card.missing === undefined ? undefined : Array.isArray(card.missing)
    ? card.missing.map(item => ({ field: text(item?.field), question: text(item?.question) })) : null;
  if (missing === null) throw assistantErrors.invalid("Invalid missing fields", { key: "common.error.invalid" });
  // What the card brings along: as many as one Send carries, said and not dropped; the person's selected text goes whole (decision 91)
  // and the round can read long originals by reference.
  const materials = card.materials === undefined ? undefined : Array.isArray(card.materials) && card.materials.length <= most
    ? card.materials.map(item => {
      if (typeof item?.text !== "string" || !item.text.trim()) throw assistantErrors.invalid("Empty selection", { key: "workbench.assistant.error.card-selection" });
      return { title: text(item.title), text: item.text };
    }) : null;
  if (materials === null) throw assistantErrors.invalid("Too many selected passages", { key: "workbench.assistant.error.card-limit", args: { limit: most } });
  const object = card.source_object;
  if (object !== undefined && (!object || typeof object.kind !== "string" || !object.kind || typeof object.id !== "string" || !object.id)) {
    throw assistantErrors.invalid("Invalid card source object", { key: "common.error.invalid" });
  }
  return { ...(card.choices ? { choices: card.choices } : {}), title: text(card.title), summary: text(card.summary),
    reference: { capability_id: ref.capability_id, provider_id: ref.provider_id }, input: card.input,
    ...(card.editable ? { editable: [...card.editable] } : {}), ...(missing ? { missing } : {}), ...(materials ? { materials } : {}),
    ...(object ? { source_object: { kind: object.kind, id: object.id, ...(object.version !== undefined ? { version: object.version } : {}),
      ...(typeof object.title === "string" && object.title.trim() ? { title: object.title.trim() } : {}) } } : {}) };
}

/**
 * The Assistant's action cards (specs/ai-interaction-experience H2, the W5-10 collaborator shape): a round's suggestion or a
 * page's prepared card is checked against what the work may use and kept as a card; the person runs it, as shown, or
 * dismisses it. It depends on the Assistant only through its ports.
 */
export class AssistantOffers {
  constructor(private readonly ports: OfferPorts) {}
  private readonly placing = new Map<string, Promise<{ work_id: string; card: AssistantCard }>>();

  async recordOffer(work: StoredWork, offer: AgentActionOffer & Pick<AssistantPreparedCard, "choices">, views: readonly ActionView[],
    page?: Pick<StoredCard, "from" | "source_object" | "materials" | "runs_as">, beforeSave?: () => void): Promise<{ offer_id: string }> {
    const drafted = await draftActionCard(`card-${randomUUID()}`, offer, views, { ...this.rules(work), check: (view, input) => assertActionInput(view.action.input_schema, input) });
    // A round's suggestion belongs to that round; a card a page placed belongs to no round (it shows as coming from that page).
    const card: StoredCard = { ...drafted, work_id: work.work_id, run_id: page ? null : this.ports.store.rounds(work.work_id).at(-1)?.run_id ?? null, ...(page ?? {}) };
    beforeSave?.();
    this.ports.store.addCard(card);
    return { offer_id: card.card_id };
  }

  /**
   * Several things a round puts on one card (decision 132). Each is checked by itself: an action exactly as a single suggestion is, an object and
   * figure under the Assistant's own UPS authority and model-side `kept_from_ai` rules (never the person's authority). What does not hold is left
   * out and said; with fewer than two left there is no card, for one thing needs none. Everything is kept in one step, so a card never stands there
   * with half of its actions.
   */
  async recordWorkCard(work: StoredWork, card: AgentOfferCard, find: (reference: ActionReference) => Promise<ActionView | undefined>,
    beforeSave?: () => void): Promise<{ offer_id?: string; left_out: number[] }> {
    const card_id = `card-${randomUUID()}`, rules = { ...this.rules(work), check: (view: ActionView, input: unknown) => assertActionInput(view.action.input_schema, input) };
    const run_id = this.ports.store.rounds(work.work_id).at(-1)?.run_id ?? null, left_out: number[] = [], actions: StoredCard[] = [];
    const needsAssistantRead = card.items.some(item => item.kind === "object" || item.kind === "figure");
    const assistantActions = needsAssistantRead ? await (await this.ports.authority(work)).actions?.(RUNTIME) : undefined;
    const blocks = card.items.some(item => item.kind === "figure") && assistantActions
      ? await assistantActions.invoke({ ...surfaceCompositionActions.blocks, provider_id: SURFACES_PROVIDER_ID }, {}).catch(() => null) as { blocks: SurfaceBlockOffer[] } | null : undefined;
    let viewsPromise: Promise<readonly ActionView[]> | undefined;
    const views = () => (viewsPromise ??= assistantActions ? assistantActions.discover().catch(() => []) : Promise.resolve([]));
    const modelReadableSubject = async (subject: { kind: string; id: string }): Promise<boolean | "no_reader"> => {
      if (!assistantActions || this.ports.keptFromAi?.(work, subject)) return false;
      const readers = findSubjectReaders(await views(), subject.kind).filter(view => view.availability.available);
      if (readers.length === 0) return "no_reader";
      if (readers.length !== 1) return false;
      try {
        const context = await assistantActions.invoke(actionReferenceOf(readers[0]!), { subject_id: subject.id, page_size: 1 }) as ActionSubjectContext;
        return context.subject.kind === subject.kind && context.subject.id === subject.id && !belongsElsewhere(workPartition(work), context);
      } catch {
        return false;
      }
    };
    const items = await Promise.all(card.items.map(async (item): Promise<AssistantWorkCardItem | null> => {
      if (item.kind === "object") {
        return (await modelReadableSubject(item.subject)) === true ? { kind: "object", subject: { kind: item.subject.kind, id: item.subject.id } } : null;
      }
      if (item.kind === "figure") {
        if (!blocks?.blocks.some(block => block.plugin_id === item.plugin_id && block.block_id === item.block_id && block.of === item.subject?.kind)) return null;
        if (item.subject) {
          if (this.ports.keptFromAi?.(work, item.subject)) return null;
          const readable = await modelReadableSubject(item.subject);
          if (readable === false) return null;
          if (readable === "no_reader") {
            const read = await assistantActions?.invoke({ ...surfaceCompositionActions.readBlocks, provider_id: SURFACES_PROVIDER_ID }, {
              blocks: [{ plugin_id: item.plugin_id, block_id: item.block_id, subject: item.subject }],
            }).catch(() => null) as { results?: SurfaceBlockResult[] } | null;
            if (read?.results?.[0]?.state !== "ok") return null;
          }
        }
        return { ...item };
      }
      const view = await find(item.offer.reference);
      // An action's own refusal is the round's to read and correct, as it is for a single suggestion; one that is not offered here is left out.
      if (!view?.availability.available) return null;
      const drafted: StoredCard = { ...await draftActionCard(`card-${randomUUID()}`, item.offer, [view], rules), work_id: work.work_id, run_id, on_card: card_id };
      actions.push(drafted);
      return { kind: "action", card_id: drafted.card_id };
    }));
    items.forEach((item, place) => { if (!item) left_out.push(place); });
    const kept = items.filter(item => item !== null);
    if (kept.length < 2) return { left_out };
    beforeSave?.();
    this.ports.store.addWorkCard(work.work_id, { card_id, revision: 1, run_id, title: card.title, summary: card.summary, items: kept, created_at: this.ports.now().toISOString() }, actions);
    return { offer_id: card_id, left_out };
  }

  /** The person takes something off the card, puts it back or changes the order. Only what is on it can be named: nothing is added this way. */
  arrangeWorkCard(workId: string, cardId: string, input: { revision: number; items: unknown }): AssistantWorkCard {
    const work = this.ports.store.get(this.ports.actorId, workId), card = this.workCard(work.work_id, cardId);
    const places = Array.isArray(input.items) ? input.items as { place?: unknown; off?: unknown }[] : [];
    if (places.length !== card.items.length || new Set(places.map(one => one?.place)).size !== places.length || !places.every(one => typeof one?.place === "number" && card.items[one.place]))
      throw assistantErrors.invalid("Invalid card arrangement", { key: "common.error.invalid" });
    return this.ports.store.updateWorkCard(work.work_id, cardId, input.revision, { items: places.map(({ place, off }) => { const { off: _off, ...item } = card.items[place as number]!; return { ...item, ...(off === true ? { off: true as const } : {}) }; }) });
  }

  /** Whether the card still stands on the home it was kept on. One the person took off there can be kept again. */
  findWorkCard(workId: string, cardId: string, stands: (block: string) => boolean): AssistantWorkCard {
    const work = this.ports.store.get(this.ports.actorId, workId), card = this.workCard(work.work_id, cardId);
    return !card.kept || stands(card.kept) ? card : this.ports.store.updateWorkCard(work.work_id, cardId, card.revision, { kept: undefined });
  }

  private workCard(workId: string, cardId: string): AssistantWorkCard {
    const card = this.ports.store.workCards(workId).find(one => one.card_id === cardId);
    if (!card) throw assistantErrors.not_found("Card no longer available", { key: "workbench.assistant.error.suggestion-gone" });
    return card;
  }

  /** The card as the home keeps it, without the sentence said about it that day, which would go stale beside what is read each time: the same references, and each action by what it names and would send, checked again whenever it is pressed there. */
  homeCard(workId: string, cardId: string): { title: string; content: Extract<HomePieceContent, { kind: "card" }>; kept(block: string): AssistantWorkCard } {
    const work = this.ports.store.get(this.ports.actorId, workId), card = this.workCard(work.work_id, cardId);
    const items = card.items.flatMap((item): HomeCardItem[] => {
      if (item.off) return [];
      if (item.kind === "object") return [{ kind: "object", subject: item.subject }];
      if (item.kind === "figure") return [{ kind: "figure", plugin_id: item.plugin_id, block_id: item.block_id, ...(item.subject ? { subject: item.subject } : {}) }];
      const { title, summary, reference, input, status, updated_at } = this.ports.store.card(work.work_id, item.card_id);
      // What the person put away, or was made for a state that has passed, is not brought back as something new to do.
      if (status === "dismissed" || status === "stale") return [];
      return [{ kind: "action", title, summary, reference, input: input as Record<string, unknown>, ...(status === "done" && updated_at ? { done_at: updated_at } : {}), ...(status === "running" || status === "unknown" ? { unsure: true as const } : {}) }];
    });
    if (!items.length) throw assistantErrors.invalid("Nothing left on the card", { key: "common.error.invalid" });
    return { title: card.title, content: { kind: "card", items }, // It is on the home by now, whatever was moved on the card meanwhile.
      kept: block => this.ports.store.updateWorkCard(work.work_id, cardId, this.workCard(work.work_id, cardId).revision, { kept: block }) };
  }

  /**
   * A card a page prepared from what the person selected (a contextual action they clicked): checked exactly as a round's
   * own suggestion is, against what the Assistant may use in that work now, and shown as coming from that page. It is
   * placed once per page message; nothing runs until the person clicks it, and no model round starts.
   */
  async offerFromPage(input: AssistantPageCardInput, caller: OfferCaller): Promise<{ work_id: string; card: AssistantCard }> {
    const key = JSON.stringify([this.ports.actorId, caller.project_ref.project_id, input?.message_id]);
    const pending = this.placing.get(key);
    if (pending) return pending;
    const placement = this.placeFromPage(input, caller, key);
    this.placing.set(key, placement);
    try { return await placement; }
    finally { this.placing.delete(key); }
  }

  private async placeFromPage(input: AssistantPageCardInput, caller: OfferCaller, key: string): Promise<{ work_id: string; card: AssistantCard }> {
    const messageId = String(input?.message_id ?? "");
    if (!/^[A-Za-z0-9-]{8,}$/.test(messageId)) throw assistantErrors.invalid("Invalid page message ID", { key: "common.error.invalid" });
    const card = checkPreparedCard(input.card, this.ports.store.preferences.budgets(this.ports.actorId).materialsPerSend);
    const source = input.source && typeof input.source.surface === "string" && input.source.surface.trim()
      ? { surface: input.source.surface.trim(), ...(typeof input.source.title === "string" && input.source.title.trim() ? { title: input.source.title.trim() } : {}) }
      : null;
    if (!source) throw assistantErrors.invalid("Missing source page", { key: "common.error.invalid" });
    if (isExternalSessionSurface(source) || isExternalSessionObject(card.source_object)) {
      throw assistantErrors.unsupported("External session cannot be saved on a card", { key: "workbench.assistant.error.card-private" });
    }
    // The same message places its card once: a second delivery shows the first.
    const placed = this.ports.store.setting(this.ports.actorId, `page-card:${key}`);
    if (placed) {
      const { work_id, card_id } = JSON.parse(placed) as { work_id: string; card_id: string };
      return { work_id, card: cardView(this.ports.store.card(work_id, card_id)) };
    }
    const context: AssistantContextSnapshot = { source, captured_at: this.ports.now().toISOString(),
      ...(card.source_object ? { object: { kind: card.source_object.kind, id: card.source_object.id, ...(card.source_object.version !== undefined && card.source_object.version !== null ? { version: card.source_object.version } : {}),
        ...(card.source_object.title ? { title: card.source_object.title } : {}) } } : {}) };
    let work: StoredWork;
    if (input.work_id) {
      work = this.ports.store.get(this.ports.actorId, input.work_id);
      if (work.archived) throw assistantErrors.state("Cannot add a card to archived work", { key: "workbench.assistant.error.card-archived" });
      // A card placed from Home belongs to the personal-space panel.
      if (work.scope.project_id !== caller.project_ref.project_id) throw assistantErrors.scope("Card project mismatch", { key: "workbench.assistant.error.card-project" });
    } else work = await this.ports.createWork(card.title, input.scope, context, caller);
    if (work.executor.kind === "plugin") throw assistantErrors.unsupported("Cannot add cards to plugin work", { key: "workbench.assistant.error.card-plugin" });
    const client = await (await this.ports.authority(work)).actions?.(RUNTIME);
    if (!client) throw assistantErrors.unsupported("No assistant actions available", { key: "common.error.invalid" });
    const targetView = await exactBoundActionView(client, card.reference);
    const { offer_id } = await this.recordOffer(work, { title: card.title, summary: card.summary, reference: card.reference, input: card.input,
      ...(card.editable ? { editable: card.editable } : {}), ...(card.missing ? { missing: card.missing } : {}), ...(card.choices ? { choices: card.choices } : {}) }, targetView ? [targetView] : [],
      { from: source, ...(card.source_object ? { source_object: card.source_object } : {}), ...(card.materials ? { materials: card.materials } : {}) });
    if (card.source_object) {
      const version = card.source_object.version;
      this.ports.store.relations.link(identity(work), input.work_id ? "material" : "origin", { kind: card.source_object.kind, id: card.source_object.id,
        revision: version === undefined || version === null ? null : String(version) }, `assistant.page_card:${source.surface}`);
    }
    this.ports.store.setSetting(this.ports.actorId, `page-card:${key}`, JSON.stringify({ work_id: work.work_id, card_id: offer_id }));
    return { work_id: work.work_id, card: cardView(this.ports.store.card(work.work_id, offer_id)) };
  }

  /**
   * A card the Host prepared for the person (the project's automation suggestions, specs/automation-recommender §7): checked against
   * the person's own actions in the work's scope, placed in the work kept for its key (made the first time), and run, when they click
   * it, as them. An earlier card of the same key still open there is set aside: the newest says what is on offer now. No model round starts.
   */
  async placeForPerson(input: HostCardInput, caller: OfferCaller): Promise<{ work_id: string; card: AssistantCard }> {
    if (!this.ports.personActions) throw assistantErrors.unsupported("Personal action client missing", { key: "common.error.invalid" });
    const card = checkPreparedCard(input.card, this.ports.store.preferences.budgets(this.ports.actorId).materialsPerSend);
    const setting = `host-card-work:${input.key}`;
    const kept = this.ports.store.setting(this.ports.actorId, setting);
    let work: StoredWork | undefined;
    if (kept) {
      try { work = this.ports.store.get(this.ports.actorId, kept); } catch { work = undefined; }
      if (work && (work.archived || work.executor.kind === "plugin" || work.scope.project_id !== input.scope)) work = undefined;
    }
    if (!work) {
      work = await this.ports.createWork(input.work_title, input.scope, { source: input.source, captured_at: this.ports.now().toISOString() }, caller);
      caller.assertBeforeStart?.();
      this.ports.store.setSetting(this.ports.actorId, setting, work.work_id);
    }
    const actions = await this.ports.personActions(work);
    const targetView = await exactBoundActionView(actions, card.reference);
    const { offer_id } = await this.recordOffer(work, { title: card.title, summary: card.summary, reference: card.reference, input: card.input,
      ...(card.editable ? { editable: card.editable } : {}), ...(card.missing ? { missing: card.missing } : {}), ...(card.choices ? { choices: card.choices } : {}) },
      targetView ? [targetView] : [], { from: input.source, runs_as: "person" }, () => {
        caller.assertBeforeStart?.();
        for (const old of this.ports.store.cards(work.work_id)) {
          if (old.runs_as === "person" && old.from?.surface === input.source.surface) dismissActionCard(old, this.store);
        }
      });
    return { work_id: work.work_id, card: cardView(this.ports.store.card(work.work_id, offer_id)) };
  }

  /** The card `placeForPerson` keeps for this key, while the person has not answered it. */
  standingForPerson(key: string): { work_id: string; card: AssistantCard } | undefined {
    const { store, actorId } = this.ports, kept = store.setting(actorId, `host-card-work:${key}`);
    let work: StoredWork | undefined;
    if (kept) try { work = store.get(actorId, kept); } catch { /* Its conversation is gone, and the card with it. */ }
    const card = work && !work.archived ? store.cards(work.work_id).filter(one => one.runs_as === "person" && (one.status === "ready" || one.status === "needs-input")).at(-1) : undefined;
    return card && { work_id: work!.work_id, card: cardView(card) };
  }

  /**
   * The person clicked the card: run exactly what it shows, with their adjustments to its editable or missing fields.
   * The card is claimed first, so a second click, another tab or a retry after a restart cannot run it again.
   */
  async runCard(workId: string, cardId: string, input: { revision: number; values?: unknown }, decision?: AssistantPersonDecision): Promise<AssistantCard> {
    decision?.assertCurrent();
    const work = this.ports.store.get(this.ports.actorId, workId);
    const card = this.ports.store.card(work.work_id, cardId);
    // What the card's controls hold (a pick, a day, a moment in the person's zone), as the strings the input takes.
    const values = cardInputValues(input.values, this.ports.timeZone, card);
    // Only the SDK decides whether to refuse. Explain a missing answer with the card's own questions, never the SDK's message.
    const refuse = (reason: ActionCardRefusal) => {
      if (reason !== "invalid") return REFUSALS[reason]();
      const questions = card.missing.filter(item => !values[item.field]).map(item => item.question);
      if (questions.length && Object.keys(values).every(field => card.editable.includes(field) || card.missing.some(item => item.field === field)))
        return assistantErrors.invalid("Card answers missing", { key: "workbench.assistant.error.card-questions", args: { questions: listArg(questions) } });
      return assistantErrors.invalid("Card field cannot be changed", { key: "workbench.assistant.error.card-fields" });
    };
    let job: Awaited<ReturnType<AssistantJobs["follow"]>> = null;
    const storeFor = (assertCurrent?: () => void) => {
      let claimed = false;
      return {
        update: (current: StoredCard, expected: number, patch: Partial<StoredCard>) => {
          if (!claimed) assertCurrent?.();
          // Starting a retry drops the previous step. A handoff and the step that can settle it must survive a restart together.
          const updated = this.ports.store.updateCard(current, expected, patch.status === "running"
            ? { ...patch, job_step: patch.started_work && job ? job : undefined } : patch);
          if (patch.status === "running") claimed = true;
          return updated;
        },
      };
    };
    if (card.runs_as === "person") {
      // The Host's card for the person: their own actions, and its result (with the undo it declares) kept on the work.
      let currentDecision = decision;
      let checked: ActionView | undefined;
      if (card.reference.provider_id === AUTOMATION_ADOPTION_PROVIDER_ID) {
        const assertCurrent = () => {
          assertPersonDecisionProject(workPartition(work), decision);
          const live = this.ports.store.get(this.ports.actorId, workId);
          if (live.archived || live.executor.kind !== "assistant") throw assistantErrors.scope("Suggestion work closed", { key: "workbench.assistant.error.card-closed" });
          if (this.ports.store.cards(workId, AUTOMATION_ADOPTION_PROVIDER_ID)[0]?.card_id !== cardId) {
            throw assistantErrors.conflict("Suggestion outdated", { key: "workbench.assistant.error.card-refresh" });
          }
        };
        assertCurrent();
        currentDecision = {
          ...decision!,
          assertCurrent,
          beforeEffect: async () => {
            await decision!.beforeEffect();
            assertCurrent();
          },
          receipt: {
            record: id => { if (checked) this.ports.personUndo?.(work, checked, { adoption_id: id }); },
            clear: id => this.ports.store.dropUndo(work, id),
          },
        };
      }
      const actions = this.ports.personActions ? await this.ports.personActions(work, currentDecision) : null;
      if (!actions) throw assistantErrors.unsupported("Card actions unavailable", { key: "workbench.assistant.error.card-unavailable" });
      currentDecision?.assertCurrent();
      const personControl = currentDecision ? { beforeEffect: () => currentDecision!.beforeEffect(), assertCurrent: () => { currentDecision!.signal?.throwIfAborted(); currentDecision!.assertCurrent(); } } : undefined;
      const ran = await runActionCard(card, { revision: input.revision, values }, {
        ...this.rules(work), refuse,
        store: storeFor(currentDecision?.assertCurrent),
        authority: async () => {
          await currentDecision?.beforeEffect();
          currentDecision?.assertCurrent();
          return {
            discover: () => actions.discover(),
            ...(actions.discoverOne ? { discoverOne: actions.discoverOne } : {}),
            check: (view, prepared) => { const kept = assertActionInput(view.action.input_schema, prepared); checked = view; return kept; },
            invoke: (reference, prepared) => actions.invoke(reference, prepared),
          };
        },
        started: async (view, output, claimed) => {
          this.ports.personRan?.(work, view, claimed.input, output);
          job = await this.ports.jobs.follow(work, view, output, personControl);
          return job !== null && this.ports.jobs.claimForCard(claimed, job);
        },
      });
      return cardView(ran.job_step && ran.status === "running" ? await this.ports.jobs.settleLinkedCard(ran) : ran);
    }
    const validate = decision ? async () => { await decision.beforeEffect(); decision.assertCurrent(); } : undefined;
    const review = decision ? { beforeEffect: () => decision.beforeEffect(), assertCurrent: () => { decision.signal?.throwIfAborted(); decision.assertCurrent(); } } : undefined;
    const ran = await runActionCard(card, { revision: input.revision, values }, {
      ...this.rules(work), refuse,
      store: storeFor(decision?.assertCurrent),
      authority: async () => {
        await validate?.();
        const round = card.run_id ? this.ports.store.rounds(work.work_id).find(({ run_id }) => run_id === card.run_id) : undefined;
        const authority = await this.ports.authority(work, round);
        await validate?.();
        if (!authority.actions) throw assistantErrors.unsupported("Assistant action client missing", { key: "common.error.invalid" });
        const client = await authority.actions(RUNTIME, { validate });
        await validate?.();
        return {
          discover: () => client.discover(),
          ...(client.discoverOne ? { discoverOne: client.discoverOne } : {}),
          check: (view, prepared) => assertActionInput(view.action.input_schema, prepared),
          invoke: async (reference, prepared) => { await validate?.(); return client.invoke(reference, prepared, decision?.signal, undefined, review); },
        };
      },
      started: async (view, output, claimed) => {
        job = await this.ports.jobs.follow(work, view, output, review);
        return job !== null && this.ports.jobs.claimForCard(claimed, job);
      },
    });
    // A job that ended before the card was linked settles it now.
    return cardView(ran.job_step && ran.status === "running" ? await this.ports.jobs.settleLinkedCard(ran) : ran);
  }

  /** One card of a work, as the person sees it. */
  card(workId: string, cardId: string): AssistantCard {
    return cardView(this.ports.store.card(this.ports.store.get(this.ports.actorId, workId).work_id, cardId));
  }

  /** A second window can still show "prepare again" after the original card has changed. */
  cardToRefresh(workId: string, cardId: string): AssistantCard {
    const card = this.card(workId, cardId);
    if (card.status !== "stale") throw REFUSALS.conflict();
    return card;
  }

  /** The zone the cards' dates are checked in, and their moments shown in. */
  get timeZone(): string | undefined { return this.ports.timeZone; }

  dismissCard(workId: string, cardId: string): AssistantCard {
    const work = this.ports.store.get(this.ports.actorId, workId);
    return cardView(dismissActionCard(this.ports.store.card(work.work_id, cardId), this.store));
  }

  /** A suggestion whose moment has passed, or about an object changed by hand since, is not offered any more. */
  async sweep(work: StoredWork): Promise<void> {
    for (const card of this.ports.store.cards(work.work_id)) await sweepActionCard(card, this.rules(work));
  }

  /** The cards' own store, in the shape the shared rules write through: only when the card is still at the revision read. */
  private readonly store = { update: (card: StoredCard, expected: number, patch: Partial<StoredCard>) => this.ports.store.updateCard(card, expected, patch) };

  /** What the shared card rules read for a work's cards: its objects, the person's clock and zone, and the Assistant's own refusals. */
  private rules(work: StoredWork): Omit<ActionCardPorts<StoredCard>, "authority"> {
    return { store: this.store, readSubject: subject => this.ports.readSubject(work, subject), now: () => this.ports.now(),
      projectId: workPartition(work),
      ...(this.ports.timeZone ? { timeZone: this.ports.timeZone } : {}), refuse: reason => REFUSALS[reason]() };
  }
}
