import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { ActionError, actionErrorFromAvailability, assertCallerCurrent, bindActionHandler, defineErrorCodes, defineSearchEntriesAction, defineSubjectContextAction, searchText,
  type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type ActionSchema, type EffectClass, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { planPromptMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelClient, PluginModelImage } from "@molis-ai/molis-work-contracts/platform/plugin";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { bindTitleDirectoryHandler, bindSearchEntriesHandler, collectPagesSync, createActionDefinition, createInFlightCoalescer, objectSchema as object, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/execution";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  ENTERED_VIA, ISSUE_TYPES, ISSUES_PLUGIN_ID, captureInput, createInput, creationToken, cursor, deleteInput, description,
  discardInput, draftInput, id, images, listInput, namingInput, restoreInput, text, title, type, updateInput, validateIssueImages, version,
  type CreatedIssue, type Issue, type IssueCapture, type IssueDraft, type IssueImage, type IssueListResult, type IssueNamingInput, type IssuePage, type IssueStore, type IssueType, type UpdatedIssue,
} from "./store.js";

export const issueNamingErrors = defineErrorCodes("issues", { model_reply_invalid: "upstream" });

/** `type: null`: the model named no type Issue knows, and the person chooses it. */
export type IssueNaming =
  | { status: "named"; title: string; type: IssueType | null }
  | { status: "needs_input"; question: string };

/** `needs_type`: the model gave a title but no type Issue knows; nothing is saved, and the person picks the type for that title. */
export type IssueNamed =
  | { status: "saved"; issue: CreatedIssue }
  | { status: "needs_input"; question: string }
  | { status: "needs_type"; title: string };

const toModelImage = (image: IssueImage, index: number): PluginModelImage => {
  const binary = atob(image.data_url.slice(image.data_url.indexOf(",") + 1));
  return { bytes: Uint8Array.from(binary, char => char.charCodeAt(0)), label: `Screenshot ${index + 1}` };
};
const nonblank = { type: "string", minLength: 1, pattern: "\\S" };
const ISSUE_NAMING_REPLY_SCHEMA = { type: "object", anyOf: [
  { type: "object", properties: { status: { enum: ["named"] }, title: nonblank, type: { enum: [...ISSUE_TYPES, null] } }, required: ["status", "title"] },
  { type: "object", properties: { status: { enum: ["needs_input"] }, question: nonblank }, required: ["status", "question"] },
] };
type NamingReply = { status: "named"; title: string; type?: IssueType | null } | { status: "needs_input"; question: string };

/**
 * One bounded call to the Host's text model for a title and a type (ISSUE-50, ISSUE-51). The words and screenshots go as
 * data after Issue's own instruction; screenshots unless the model this call uses is marked as not reading images (an unmarked
 * one gets them, decision 51 ③), and with screenshots but no words for a model that cannot read them, the one question comes back
 * without asking it.
 * Nothing here writes: a caller that saves runs `validate()` (the model service's own recheck) inside its write.
 */
export async function nameIssue(model: PluginModelClient | undefined, source: "issue-draft" | "issue-edit", input: IssueNamingInput, id: string | undefined, signal: AbortSignal | undefined): Promise<{ naming: IssueNaming; validate: () => void }> {
  if (!model) throw new ActionError("actions.model_required", "Issue naming needs a text model", { text_key: "common.error.model-required" });
  const state = model.availability();
  if (!state.available) throw actionErrorFromAvailability(state);
  // Screenshots that cannot be handed over and no words to go by: the model is not asked, and the person is told why and what to do.
  if (state.vision === false && input.images?.length && !input.description.trim()) return { naming: { status: "needs_input", question: uiText.text("issues.naming.screenshots-unread") }, validate: () => {} };
  const attached = state.vision !== false ? (input.images ?? []).map(toModelImage) : [];
  const evidence = { source, description: input.description, page: input.page?.title ?? null,
    screenshots: { count: input.images?.length ?? 0, attached: attached.length > 0 } };
  const { materials, text_materials } = planPromptMaterials(evidence, "Issue report", AGENT_TEXT_MATERIAL_CHARS);
  const result = await model.complete({ prompt_id: "issues.name", data: "", materials, names: id ? { kind: "issue", id, field: "title", ...(source === "issue-edit" ? { proposed: true as const } : {}) } : undefined }, {
    output: { schema: ISSUE_NAMING_REPLY_SCHEMA, name: "issue_naming" }, text_materials,
    ...(attached.length ? { images: attached } : {}), ...(signal ? { signal } : {}),
  });
  if (!result.truncated && !result.json_invalid) {
    const reply = result.value as NamingReply;
    const words = (reply.status === "named" ? reply.title : reply.question).trim();
    if (words) {
      const naming: IssueNaming = reply.status === "named" ? { status: "named", title: words, type: reply.type ?? null }
        : { status: "needs_input", question: words };
      return { naming, validate: () => result.validateResult() };
    }
  }
  // A reply cut short at the output limit is never saved even if its JSON closed; both pages read the flag for their note (104-1b).
  throw issueNamingErrors.model_reply_invalid(result.truncated ? "The issue naming reply reached the output limit." : "The model returned an invalid issue naming reply.",
    { key: result.truncated ? "common.error.model-output-truncated" : "issues.naming.incomplete-answer" },
    { json_invalid: !result.truncated || Boolean(result.json_invalid), text: result.text, ...(result.truncated ? { truncated: true } : {}) });
}

interface HeldDraft { input: IssueDraft; saved?: string }
interface WaiterEntry { readonly id: symbol; readonly caller: ActionExecutionContext }
interface CoalescedLane<T> {
  readonly coalescer: ReturnType<typeof createInFlightCoalescer<{ value: T; committer: symbol | null }>>;
  readonly waiters: Map<string, Set<WaiterEntry>>;
  readonly committer: Map<string, symbol>;
}

const missingDraft = () => new ActionError("actions.conflict", "Issue draft is no longer held", { text_key: "issues.error.capture-expired" });
const abortError = () => new DOMException("The operation was aborted", "AbortError");
const fitsOptionalText = (value: unknown, max: number) => value === null || (typeof value === "string" && [...value].length <= max);
const createLane = <T>(): CoalescedLane<T> => ({ coalescer: createInFlightCoalescer(), waiters: new Map(), committer: new Map() });

/** Failures of a shared naming call after its model answer arrived; see `IssueCaptures.name`. */
const answeredFailures = new WeakSet<object>();

function isPeerScopedEnd(error: unknown): boolean {
  if (isAbortError(error)) return true;
  return error instanceof ActionError && (
    error.code === "actions.cancelled"
    || error.code === "actions.forbidden"
    || error.code === "actions.plugin_permission"
    || error.code === "actions.provider_stopped"
    || error.code === "actions.authority_revoked"
    || error.code === "plugin.model_action_required"
  );
}

function trackWaiter(waitersMap: Map<string, Set<WaiterEntry>>, draftId: string, caller: ActionExecutionContext): { readonly id: symbol; release(): void } {
  const entry: WaiterEntry = { id: Symbol("issue-waiter"), caller };
  let waiters = waitersMap.get(draftId);
  if (!waiters) { waiters = new Set(); waitersMap.set(draftId, waiters); }
  waiters.add(entry);
  const drop = () => {
    waiters!.delete(entry);
    if (waiters!.size === 0 && waitersMap.get(draftId) === waiters) waitersMap.delete(draftId);
  };
  caller.signal?.addEventListener("abort", drop, { once: true });
  return { id: entry.id, release: () => { caller.signal?.removeEventListener("abort", drop); drop(); } };
}

function activeCaller(waitersMap: Map<string, Set<WaiterEntry>>, draftId: string, signal: AbortSignal, onCommitter?: (committerId: symbol) => void): ActionExecutionContext {
  const liveList = (): WaiterEntry[] => [...(waitersMap.get(draftId) ?? [])].filter(entry => !entry.caller.signal?.aborted);
  const pickSync = (): WaiterEntry => {
    signal.throwIfAborted();
    let lastError: unknown;
    for (const candidate of liveList()) {
      try { candidate.caller.assert_authority_current?.(); return candidate; } catch (error) { lastError = error; }
    }
    signal.throwIfAborted();
    if (lastError !== undefined) throw lastError;
    throw abortError();
  };
  let chosen = pickSync();
  return {
    ...chosen.caller,
    signal,
    get actor_id() { return chosen.caller.actor_id; },
    get audience() { return chosen.caller.audience; },
    beforeEffect: async () => {
      signal.throwIfAborted();
      const tried = new Set<symbol>();
      let lastError: unknown;
      for (;;) {
        const candidate = liveList().find(entry => !tried.has(entry.id));
        if (!candidate) break;
        tried.add(candidate.id);
        try {
          candidate.caller.assert_authority_current?.();
          await candidate.caller.beforeEffect();
          candidate.caller.assert_authority_current?.();
          candidate.caller.signal?.throwIfAborted();
          signal.throwIfAborted();
          chosen = candidate;
          onCommitter?.(candidate.id);
          return;
        } catch (error) {
          if (signal.aborted || !isPeerScopedEnd(error)) throw error;
          lastError = error;
        }
      }
      signal.throwIfAborted();
      if (lastError !== undefined) throw lastError;
      throw abortError();
    },
    assert_authority_current: () => { signal.throwIfAborted(); chosen = pickSync(); },
  };
}

/**
 * Unsaved input belongs to this activation. The model never copies or edits its words or image bytes: it only names
 * the record (title, type). A capture always creates a new record whose id is the draft id, so its undo can only ever
 * take back that record. Its writer is the caller's actor, never anything in the input or the model's answer.
 *
 * Held drafts have no undocumented time expiry or count cap — drafts stay until saved, cancelled, or activation stops.
 */
export class IssueCaptures {
  private readonly drafts = new Map<string, HeldDraft>();
  private readonly saveLane = createLane<CreatedIssue>();
  private readonly nameLane = createLane<IssueNamed>();
  constructor(private readonly store: IssueStore, private readonly currentPage: () => Promise<IssuePage | null>) {}

  private async runCoalesced<T>(
    lane: CoalescedLane<T>,
    draftId: string,
    held: HeldDraft,
    caller: ActionExecutionContext,
    lead: (signal: AbortSignal, bindCaller: (onCommitter: (id: symbol) => void) => ActionExecutionContext) => Promise<{ value: T; committer: symbol | null }>,
    options: { readSaved: (savedId: string) => T; readNonCommitter: (value: T) => T; allowTakeover: (error: unknown) => boolean },
  ): Promise<T> {
    const waiter = trackWaiter(lane.waiters, draftId, caller);
    try {
      for (;;) {
        let led = false;
        try {
          const outcome = await lane.coalescer.run(
            draftId,
            async signal => {
              led = true;
              return lead(signal, onCommitter => activeCaller(lane.waiters, draftId, signal, chosenId => {
                lane.committer.set(draftId, chosenId);
                onCommitter(chosenId);
              }));
            },
            {
              signal: caller.signal,
              assertCurrent: () => assertCallerCurrent(caller),
              beforeReturn: () => (lane.committer.get(draftId) === waiter.id ? undefined : caller.beforeEffect()),
            },
          );
          if (!lane.coalescer.has(draftId) && lane.committer.get(draftId) === outcome.committer) lane.committer.delete(draftId);
          return outcome.committer === waiter.id ? outcome.value : options.readNonCommitter(outcome.value);
        } catch (error) {
          if (!lane.coalescer.has(draftId)) lane.committer.delete(draftId);
          if (led || caller.signal?.aborted) throw error;
          caller.assert_authority_current?.();
          await caller.beforeEffect();
          if (this.drafts.get(draftId) !== held) throw missingDraft();
          if (held.saved) return options.readSaved(held.saved);
          if (!options.allowTakeover(error)) throw error;
        }
      }
    } finally {
      waiter.release();
    }
  }

  async prepare(input: IssueDraft, caller: ActionExecutionContext): Promise<{ draft_id: string }> {
    if (!input.description.trim() && !input.images?.length) throw new ActionError("actions.input_invalid", "Issue draft needs a description or an image", { text_key: "issues.error.describe-or-image" });
    if (input.page !== undefined && !(input.page && fitsOptionalText(input.page.url, 500) && fitsOptionalText(input.page.title, 200))) throw new ActionError("actions.input_invalid", "Invalid page metadata on issue draft", { text_key: "common.error.invalid" });
    validateIssueImages(input.images ?? []);
    await caller.beforeEffect();
    const held = this.drafts.get(input.draft_id);
    if (held) {
      if (held.saved) return { draft_id: input.draft_id };
      if (JSON.stringify(held.input) !== JSON.stringify(input)) throw new ActionError("actions.conflict", "Issue draft content changed after preparation", { text_key: "issues.error.capture-changed" });
      return { draft_id: input.draft_id };
    }
    this.drafts.set(input.draft_id, { input: structuredClone(input) });
    return { draft_id: input.draft_id };
  }

  async capture(input: IssueCapture, caller: ActionExecutionContext, named?: () => void): Promise<CreatedIssue> {
    assertCallerCurrent(caller);
    const held = this.drafts.get(input.draft_id);
    if (!held) throw missingDraft();
    if (held.saved) {
      await caller.beforeEffect();
      assertCallerCurrent(caller);
      return this.store.read(held.saved);
    }
    return this.runCoalesced(
      this.saveLane, input.draft_id, held, caller,
      async (_signal, bindCaller) => {
        let committer: symbol | null = null;
        const value = await this.save(input, held, bindCaller(chosenId => { committer = chosenId; }), named);
        return { value, committer };
      },
      {
        readSaved: savedId => this.store.read(savedId),
        // Exactly one committing invocation receives the one-time creation_token; concurrent coalesced calls read back without token.
        readNonCommitter: value => this.store.read(value.id),
        allowTakeover: isPeerScopedEnd,
      },
    );
  }

  /**
   * Names a held draft with one model call and saves it (ISSUE-50), or hands back the one question to ask. A draft saved
   * meanwhile (by hand, or by an earlier call) is the result; one retired meanwhile is gone, and nothing is written.
   */
  async name(draftId: string, caller: ActionExecutionContext, model: PluginModelClient | undefined): Promise<IssueNamed> {
    assertCallerCurrent(caller);
    const held = this.drafts.get(draftId);
    if (!held) throw missingDraft();
    if (held.saved || this.saveLane.coalescer.has(draftId)) {
      const already = await this.already(draftId, held, caller);
      if (already) return { status: "saved", issue: already };
    }
    return this.runCoalesced(
      this.nameLane, draftId, held, caller,
      async (signal, bindCaller) => {
        const { naming, validate } = await nameIssue(model, "issue-draft", held.input, held.input.draft_id, signal);
        try {
          if (this.drafts.get(draftId) !== held) throw missingDraft();
          if (naming.status === "needs_input") { signal.throwIfAborted(); return { value: naming, committer: null }; }
          if (naming.type === null) { signal.throwIfAborted(); return { value: { status: "needs_type", title: naming.title }, committer: null }; }
          let committer: symbol | null = null;
          const issue = await this.capture({ draft_id: draftId, title: naming.title, type: naming.type }, bindCaller(chosenId => { committer = chosenId; }), validate);
          return { value: { status: "saved", issue }, committer };
        } catch (error) {
          // The answer came back and was paid for: a waiter reads what was saved, it never asks the model again (104-1b).
          if (error !== null && typeof error === "object") answeredFailures.add(error);
          throw error;
        }
      },
      {
        readSaved: savedId => ({ status: "saved", issue: this.store.read(savedId) }),
        readNonCommitter: value => value.status === "saved" ? { status: "saved", issue: this.store.read(value.issue.id) } : value,
        // Only a call interrupted before its answer is taken over, under this caller's own authority.
        allowTakeover: error => isPeerScopedEnd(error) && !answeredFailures.has(error as object),
      },
    );
  }

  private async already(draftId: string, held: HeldDraft, caller: ActionExecutionContext): Promise<Issue | null> {
    if (held.saved) {
      await caller.beforeEffect();
      assertCallerCurrent(caller);
      return this.store.read(held.saved);
    }
    if (this.saveLane.coalescer.has(draftId)) {
      const saved = await this.saveLane.coalescer.run(
        draftId,
        async () => {
          if (held.saved) return { value: this.store.read(held.saved), committer: null };
          throw missingDraft();
        },
        { signal: caller.signal, assertCurrent: () => assertCallerCurrent(caller), beforeReturn: () => caller.beforeEffect() },
      );
      return this.store.read(saved.value.id);
    }
    return null;
  }

  private async save(input: IssueCapture, held: HeldDraft, caller: ActionExecutionContext, named?: () => void): Promise<CreatedIssue> {
    // Only a draft cancelled or replaced meanwhile stops the save.
    const current = () => { if (this.drafts.get(input.draft_id) !== held) throw missingDraft(); };
    // A model's answer is checked once more right before the synchronous commit, as the model service asks.
    const validate = () => { current(); named?.(); };
    const control: ActionExecutionContext = {
      ...caller,
      get actor_id() { return caller.actor_id; },
      get audience() { return caller.audience; },
      beforeEffect: async () => { await caller.beforeEffect(); current(); },
    };
    const saved = await this.store.create(
      { description: held.input.description, images: held.input.images, title: input.title, type: input.type },
      control,
      held.input.page ? { ...held.input.page, provenance: "client_reported" } : await this.currentPage(),
      { id: input.draft_id, validate, named: Boolean(named) },
    );
    held.saved = saved.id; held.input = { draft_id: input.draft_id, description: "" };
    return saved;
  }

  async cancel(draftId: string, caller: ActionExecutionContext): Promise<{ saved_id: string | null }> {
    await caller.beforeEffect();
    const held = this.drafts.get(draftId); this.drafts.delete(draftId);
    if (!held) return { saved_id: null };
    try { return { saved_id: this.store.read(held.saved ?? draftId).id }; }
    catch (error) { if (!(error instanceof ActionError) || error.code !== "actions.missing") throw error; return { saved_id: null }; }
  }
}

const properties = {
  id, title, type, description, image_count: { type: "integer", minimum: 0 }, submitter_id: text, entered_via: { enum: ENTERED_VIA },
  created_at: text, updated_at: text, version,
  context: object({
    recorded_at: text,
    page: { anyOf: [{ type: "null" }, object({ url: { type: ["string", "null"] }, title: { type: ["string", "null"] }, provenance: { enum: ["host_snapshot", "client_reported"] } })] },
    caller: object({ actor_id: text, audience: text }),
  }),
};
const issueSchema = object({ ...properties, images });
const createdIssueSchema = object({ ...properties, images, creation_token: creationToken }, [...Object.keys(properties), "images"]);
const updatedIssueSchema = object({ ...properties, images, restore_token: creationToken });
const action = <Output>() => <const S extends ActionSchema>(name: string, label: string, descriptionText: string, effect: EffectClass, input_schema: S, output_schema: ActionSchema,
  audiences: ActionDefinition["action"]["audiences"] = ["user", "agent", "mcp"], extra: Partial<ActionDefinition["action"]> = {}) =>
  createActionDefinition<InferActionInput<S>, Output>(`issues.${name}`, effect === "read" ? "query" : effect, {
    kind: effect === "read" ? "query" : "operation", scope: "project", audiences, subject_kinds: ["issue"], title: label, description: descriptionText,
    permissions: [effect === "read" ? "issues:read" : "issues:write"], input_schema, output_schema, ...extra,
  });
// A new record can be taken back while unchanged using the one-time creation_token this call issues (Decision 88 / Ruling 28 D1, C-08).
const undo = { capability_id: "issues.discard", input: { id: "id", creation_token: "creation_token" } };
// An update and a delete keep what they replaced in Issue's own library, so screenshots never travel in the answer.
const restoreUndo = { capability_id: "issues.restore", input: { id: "id", restore_token: "restore_token" } };
/** A draft on the page is not a record yet; giving one up leaves a record it already became as it was. */
const aboutDraft = { result_subject: false } as const;
const prepare = action<{ draft_id: string }>()("prepare", "准备问题草稿", "Prepare a draft in the current space with the person's original words, screenshots and reported page.", "local_write", draftInput, object({ draft_id: id }), ["user"], aboutDraft);
const cancel = action<{ saved_id: string | null }>()("cancel_capture", "取消问题草稿", "Cancel an unsaved draft and discard its temporary screenshots. If already saved, return the issue ID.", "local_write", object({ draft_id: id }), object({ saved_id: { type: ["string", "null"] } }), ["user"], aboutDraft);
// The page's own naming (ISSUE-50, ISSUE-51): one bounded call to the Host's text model, made inside the action.
const namingMeta = (permission: string) => ({ permissions: [permission, "model:invoke"], scheduling: "concurrent" as const, execution: { cost: "metered" as const } });
const questionSchema = object({ status: { const: "needs_input" }, question: { type: "string", minLength: 1 } });
const issueResult = { id: "id", revision: "version" };
const subjectReader = defineSubjectContextAction("issues.subject.read", "issue", "issue", ["issues:read"]);
const subject: typeof subjectReader = { ...subjectReader, action: { ...subjectReader.action, audiences: ["user"], execution: { cost: "none" } } };
const nameDraft = action<IssueNamed>()("name_draft", "整理并保存问题", "Use the configured text model to name and classify a draft. Save once when both are available. Otherwise return a follow-up question or a title for the person to classify.", "local_write", object({ draft_id: id }), { anyOf: [object({ status: { const: "saved" }, issue: createdIssueSchema }), questionSchema, object({ status: { const: "needs_type" }, title })] }, ["user"], { ...namingMeta("issues:write"), result_subject: { id: "issue.id", revision: "issue.version" } });
// Writes nothing; execution cost ("metered") and model:invoke keep it out of auto-run read queries without mislabeling it a command (Decision 107 #26).
const suggestName = action<IssueNaming>()("suggest_name", "重新整理标题和类型", "Use the configured text model to suggest a title and type for an edit. Return a question if necessary or a null type for the person to choose. This does not save the issue.", "read", namingInput, { anyOf: [object({ status: { const: "named" }, title, type: { anyOf: [type, { type: "null" }] } }), questionSchema] }, ["user"], { ...namingMeta("issues:read") });

/** A selected passage or a thought becomes an issue in the person's own words; its title and type are drafted for them to look over before it is saved. */
const ISSUE_INTAKE = { intake_id: "issue", item_kind: "issue", title: "问题", title_text: { key: "issues.intake.issue.title" }, verb: "记成问题", verb_text: { key: "issues.intake.issue.verb" }, material_field: "description",
  describe: "Record something that went wrong, felt bad to use, or is missing in a product, in the person's own words. Use other destinations for a task to do or an idea to think over.",
  examples: ["The export button does nothing on the second click.", "It takes too many steps to change the due date.", "I wish the list could be sorted by type."] } as const;

/** Issues in the system search: whoever may list the person's issues may find them there. */
const searchKinds = [{ kind: "issue", title: "Issue", title_text: { key: "issues.intake.issue.title" }, surface: ISSUES_PLUGIN_ID, glyph: "circle-alert", watchable: true } as const];
const searchSource = defineSearchEntriesAction("issues.search.entries", searchKinds, "issues", ["issues:read"], "project", ["user", "agent", "mcp"]);

export const issuesActions = {
  prepare, cancel, nameDraft, suggestName, subject,
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  searchEntries: { ...searchSource, action: { ...searchSource.action, search_source: { kinds: searchKinds, refresh: {} } } },
  directoryList: defineDirectoryListAction("issues.directory.list", ["issues:read"]),
  // Saves a page's draft as a new record named by the person on that page.
  capture: action<CreatedIssue>()("capture", "保存问题草稿", "Save a prepared draft under the title and type chosen by the person. A new record can be undone.", "local_write", captureInput, createdIssueSchema, ["user"], { undo, result_subject: { ...issueResult, made: true } }),
  // Taking a new record back requires the one-time creation_token returned by issues.create / issues.capture and deletes only while unchanged (Decision 88 / Ruling 28 D1, C-08).
  discard: action<{ id: string; discarded: true }>()("discard", "撤销新建问题", "Undo a new issue using the one-time creation_token returned when it was saved. Only an unchanged issue can be removed this way.", "local_write", discardInput, object({ id, discarded: { const: true } }), ["user", "agent"], { removes_subject: true }),
  list: action<IssueListResult>()("list", "查看问题列表", "List the person's issues in the current space. Filter by type or ID and pass next_cursor as cursor to continue. Each row includes an image count.", "read", listInput, object({ items: { type: "array", items: object(properties) }, next_cursor: cursor })),
  read: action<Issue>()("read", "查看问题详情", "Read the person's issue in this space, including its full description, screenshots and current version.", "read", object({ id }), issueSchema),
  create: action<CreatedIssue>()("create", "记录问题", "Record an issue in the current space with the person's exact words and follow-up answers, a short title and a type. A new record can be undone.", "local_write", createInput, createdIssueSchema, undefined, { undo, result_subject: issueResult, intake: ISSUE_INTAKE }),
  update: action<UpdatedIssue>()("update", "修改问题", "Update only the requested fields of an issue. Supplied fields replace the latest values, even after an intervening edit. Omitted fields are kept. An empty images list removes all screenshots. Keep restore_token to undo this change.", "local_write", updateInput, updatedIssueSchema, undefined, { undo: restoreUndo, result_subject: issueResult }),
  delete: action<{ id: string; deleted: true; restore_token: string; title: string }>()("delete", "删除问题", "Delete the person's issue and its screenshots, including any changes since the last read. Keep restore_token to undo it within 30 days.", "local_write", deleteInput, object({ id, deleted: { const: true }, restore_token: creationToken, title: { type: "string" } }), undefined, { plugin: false, undo: restoreUndo, removes_subject: true, deletes: true }),
  restore: action<Issue>()("restore", "撤销修改或删除问题", "Undo one update or deletion using the one-time restore_token it returned. Refused when the same fields changed again since.", "local_write", restoreInput, issueSchema, ["user", "agent"], { result_subject: issueResult }),
};
export const ISSUES_ACTIONS = Object.values(issuesActions);

/** Words and screenshots being edited on a saved record, checked as a capture's are; nothing about them is kept. */
function editing(input: IssueNamingInput): IssueNamingInput {
  if (!input.description.trim() && !input.images?.length) throw new ActionError("actions.input_invalid", "Issue naming needs a description or an image", { text_key: "issues.error.describe-or-image" });
  validateIssueImages(input.images ?? []);
  return input;
}
/** `currentPage` reads which page the person is on for the call being answered; null when there is none, or they keep it from Issues. */
export function issueActionHandlers(store: IssueStore, currentPage: () => Promise<IssuePage | null>, model?: PluginModelClient): ActionHandlerBinding[] {
  const captures = new IssueCaptures(store, currentPage);
  return [
    bindActionHandler(issuesActions.prepare, (input, caller) => captures.prepare(input, caller)),
    bindActionHandler(issuesActions.cancel, ({ draft_id }, caller) => captures.cancel(draft_id, caller)),
    bindActionHandler(issuesActions.nameDraft, ({ draft_id }, caller) => captures.name(draft_id, caller, model)),
    bindActionHandler(issuesActions.suggestName, async (input, caller) => (await nameIssue(model, "issue-edit", editing(input), input.id, caller.signal)).naming),
    bindActionHandler(issuesActions.capture, (input, caller) => captures.capture(input, caller)),
    bindActionHandler(issuesActions.discard, input => store.discard(input)),
    bindActionHandler(issuesActions.list, input => store.list(input)),
    // Issues has no closed state. The owner's list contains every remaining issue.
    bindTitleDirectoryHandler(issuesActions.directoryList, () => [{
      rows: collectPagesSync(nextCursor => store.list({ cursor: nextCursor })).map(({ id: issueId, title: issueTitle }) => ({ id: issueId, title: issueTitle })),
    }], { add: { label: { key: "issues.intake.issue.verb" }, target: "intake", id: "issue" } }),
    bindSearchEntriesHandler(issuesActions.searchEntries, () => collectPagesSync(nextCursor => store.list({ cursor: nextCursor })).map(issue => ({
      subject: { kind: "issue", id: issue.id }, revision: String(issue.version), title: issue.title, summary: searchText(issue.description, 400),
      updated_at: issue.updated_at, content: "context" as const, open: { surface: ISSUES_PLUGIN_ID, id: issue.id } }))),
    bindActionHandler(issuesActions.subject, (input, caller) => {
      const [issue] = store.list({ id: input.subject_id }).items;
      if (!issue) throw new ActionError("actions.subject_unavailable", "Issue subject not found", { text_key: "issues.error.issue-missing" });
      return subjectContextPage({ subject: { kind: "issue", id: issue.id }, revision: String(issue.version),
        title: issue.title, content: issue.description, open: { surface: ISSUES_PLUGIN_ID, id: issue.id } }, input, caller);
    }),
    bindActionHandler(issuesActions.read, input => store.read(input.id)),
    bindActionHandler(issuesActions.create, async (input, caller) => store.create(input, caller, await currentPage())),
    bindActionHandler(issuesActions.update, input => store.update(input)),
    bindActionHandler(issuesActions.delete, input => store.delete(input)),
    bindActionHandler(issuesActions.restore, input => store.restore(input)),
  ];
}
