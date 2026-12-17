import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createInFlightCoalescer } from "@molis-ai/molis-work-plugin-sdk";
import type { IssueCapture, IssueDraft } from "./action-schema.js";
import { validateIssueImages } from "./images.js";
import { nameIssue } from "./naming.js";
import type { CreatedIssue, Issue, IssueStore } from "./store.js";

/** `needs_type`: the model gave a title but no type Issue knows; nothing is saved, and the person picks the type for that title. */
export type IssueNamed =
  | { status: "saved"; issue: CreatedIssue }
  | { status: "needs_input"; question: string }
  | { status: "needs_type"; title: string };
interface HeldDraft { input: IssueDraft; saved?: string }
interface WaiterEntry { readonly id: symbol; readonly caller: ActionExecutionContext }
const missing = () => new ActionError("actions.conflict", "Issue draft is no longer held", { text_key: "issues.error.capture-expired" });
const text = (value: unknown, max: number) => value === null || typeof value === "string" && [...value].length <= max;

/** Failures of a shared naming call after its model answer arrived; see `name`. */
const answeredFailures = new WeakSet<object>();

function isPeerScopedEnd(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") return true;
  return error instanceof ActionError && (
    error.code === "actions.cancelled"
    || error.code === "actions.forbidden"
    || error.code === "actions.plugin_permission"
    || error.code === "actions.provider_stopped"
    || error.code === "actions.authority_revoked"
    || error.code === "plugin.model_action_required"
  );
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
  private readonly saving = createInFlightCoalescer<{ value: CreatedIssue; committer: symbol | null }>();
  private readonly naming = createInFlightCoalescer<{ value: IssueNamed; committer: symbol | null }>();
  private readonly saveWaiters = new Map<string, Set<WaiterEntry>>();
  private readonly nameWaiters = new Map<string, Set<WaiterEntry>>();
  private readonly savingCommitter = new Map<string, symbol>();
  private readonly namingCommitter = new Map<string, symbol>();
  constructor(private readonly store: IssueStore) {}
  private trackWaiter(waitersMap: Map<string, Set<WaiterEntry>>, draftId: string, caller: ActionExecutionContext): { readonly id: symbol; release(): void } {
    const entry: WaiterEntry = { id: Symbol("issue-waiter"), caller };
    let waiters = waitersMap.get(draftId);
    if (!waiters) { waiters = new Set(); waitersMap.set(draftId, waiters); }
    waiters.add(entry);
    const drop = () => {
      waiters!.delete(entry);
      if (waiters!.size === 0 && waitersMap.get(draftId) === waiters) waitersMap.delete(draftId);
    };
    caller.signal?.addEventListener("abort", drop, { once: true });
    return {
      id: entry.id,
      release: () => {
        caller.signal?.removeEventListener("abort", drop);
        drop();
      },
    };
  }
  private activeCaller(
    waitersMap: Map<string, Set<WaiterEntry>>,
    draftId: string,
    signal: AbortSignal,
    onCommitter?: (committerId: symbol) => void,
  ): ActionExecutionContext {
    const liveList = (): WaiterEntry[] => [...(waitersMap.get(draftId) ?? [])].filter(entry => !entry.caller.signal?.aborted);
    const pickSync = (): WaiterEntry => {
      signal.throwIfAborted();
      let lastError: unknown;
      for (const candidate of liveList()) {
        try {
          candidate.caller.assert_authority_current?.();
          return candidate;
        } catch (error) {
          lastError = error;
        }
      }
      signal.throwIfAborted();
      if (lastError !== undefined) throw lastError;
      const aborted = new Error("The operation was aborted");
      aborted.name = "AbortError";
      throw aborted;
    };
    let chosen = pickSync();
    return {
      ...chosen.caller,
      signal,
      get actor_id() { return chosen.caller.actor_id; },
      get audience() { return chosen.caller.audience; },
      get page_context() { return chosen.caller.page_context; },
      beforeEffect: async () => {
        signal.throwIfAborted();
        const tried = new Set<symbol>();
        let lastError: unknown;
        for (;;) {
          const candidates = liveList().filter(entry => !tried.has(entry.id));
          if (!candidates.length) break;
          const candidate = candidates[0]!;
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
        const aborted = new Error("The operation was aborted");
        aborted.name = "AbortError";
        throw aborted;
      },
      assert_authority_current: () => {
        signal.throwIfAborted();
        chosen = pickSync();
      },
    };
  }
  async prepare(input: IssueDraft, caller: ActionExecutionContext): Promise<{ draft_id: string }> {
    if (!input.description.trim() && !input.images?.length) throw new ActionError("actions.input_invalid", "Issue draft needs a description or an image", { text_key: "issues.error.describe-or-image" });
    if (input.page !== undefined && !(input.page && text(input.page.url, 500) && text(input.page.title, 200))) throw new ActionError("actions.input_invalid", "Invalid page metadata on issue draft", { text_key: "common.error.invalid" });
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
    caller.signal?.throwIfAborted();
    caller.assert_authority_current?.();
    const held = this.drafts.get(input.draft_id);
    if (!held) throw missing();
    if (held.saved) {
      await caller.beforeEffect();
      caller.assert_authority_current?.();
      caller.signal?.throwIfAborted();
      return this.store.read(held.saved);
    }
    const waiter = this.trackWaiter(this.saveWaiters, input.draft_id, caller);
    try {
      for (;;) {
        let led = false;
        try {
          const outcome = await this.saving.run(
            input.draft_id,
            async signal => {
              led = true;
              let committer: symbol | null = null;
              const sharedCaller = this.activeCaller(this.saveWaiters, input.draft_id, signal, chosenId => {
                committer = chosenId;
                this.savingCommitter.set(input.draft_id, chosenId);
              });
              const value = await this.save(input, held, sharedCaller, named);
              return { value, committer };
            },
            {
              signal: caller.signal,
              assertCurrent: () => {
                caller.signal?.throwIfAborted();
                caller.assert_authority_current?.();
              },
              beforeReturn: () => (this.savingCommitter.get(input.draft_id) === waiter.id ? undefined : caller.beforeEffect()),
            },
          );
          if (!this.saving.has(input.draft_id) && this.savingCommitter.get(input.draft_id) === outcome.committer) {
            this.savingCommitter.delete(input.draft_id);
          }
          // Exactly one committing invocation receives the one-time creation_token; concurrent coalesced calls read back without token.
          return outcome.committer === waiter.id ? outcome.value : this.store.read(outcome.value.id);
        } catch (error) {
          if (!this.saving.has(input.draft_id)) this.savingCommitter.delete(input.draft_id);
          if (led || caller.signal?.aborted) throw error;
          caller.assert_authority_current?.();
          await caller.beforeEffect();
          if (this.drafts.get(input.draft_id) !== held) throw missing();
          if (held.saved) return this.store.read(held.saved);
          if (!isPeerScopedEnd(error)) throw error;
        }
      }
    } finally {
      waiter.release();
    }
  }
  /**
   * Names a held draft with one model call and saves it (ISSUE-50), or hands back the one question to ask. A draft saved
   * meanwhile (by hand, or by an earlier call) is the result; one retired meanwhile is gone, and nothing is written.
   */
  async name(draftId: string, caller: ActionExecutionContext, model: PluginModelClient | undefined): Promise<IssueNamed> {
    caller.signal?.throwIfAborted();
    caller.assert_authority_current?.();
    const held = this.drafts.get(draftId);
    if (!held) throw missing();
    if (held.saved || this.saving.has(draftId)) {
      const already = await this.already(draftId, held, caller);
      if (already) return { status: "saved", issue: already };
    }
    const waiter = this.trackWaiter(this.nameWaiters, draftId, caller);
    try {
      for (;;) {
        let led = false;
        try {
          const outcome = await this.naming.run(
            draftId,
            async (signal): Promise<{ value: IssueNamed; committer: symbol | null }> => {
              led = true;
              const { naming, validate } = await nameIssue(model, "issue-draft", held.input, signal);
              try {
                if (this.drafts.get(draftId) !== held) throw missing();
                if (naming.status === "needs_input") {
                  signal.throwIfAborted();
                  return { value: naming, committer: null };
                }
                if (naming.type === null) {
                  signal.throwIfAborted();
                  return { value: { status: "needs_type", title: naming.title }, committer: null };
                }
                let committer: symbol | null = null;
                const sharedCaller = this.activeCaller(this.nameWaiters, draftId, signal, chosenId => {
                  committer = chosenId;
                  this.namingCommitter.set(draftId, chosenId);
                });
                const issue = await this.capture({ draft_id: draftId, title: naming.title, type: naming.type }, sharedCaller, validate);
                return { value: { status: "saved", issue }, committer };
              } catch (error) {
                // The answer came back and was paid for: a waiter reads what was saved, it never asks the model again (104-1b).
                if (error !== null && typeof error === "object") answeredFailures.add(error);
                throw error;
              }
            },
            {
              signal: caller.signal,
              assertCurrent: () => {
                caller.signal?.throwIfAborted();
                caller.assert_authority_current?.();
              },
              beforeReturn: () => (this.namingCommitter.get(draftId) === waiter.id ? undefined : caller.beforeEffect()),
            },
          );
          if (!this.naming.has(draftId) && this.namingCommitter.get(draftId) === outcome.committer) {
            this.namingCommitter.delete(draftId);
          }
          if (outcome.committer !== waiter.id && outcome.value.status === "saved") {
            return { status: "saved", issue: this.store.read(outcome.value.issue.id) };
          }
          return outcome.value;
        } catch (error) {
          if (!this.naming.has(draftId)) this.namingCommitter.delete(draftId);
          if (led || caller.signal?.aborted) throw error;
          caller.assert_authority_current?.();
          await caller.beforeEffect();
          if (this.drafts.get(draftId) !== held) throw missing();
          if (held.saved) return { status: "saved", issue: this.store.read(held.saved) };
          // Only a call interrupted before its answer is taken over, under this caller's own authority.
          if (!isPeerScopedEnd(error) || answeredFailures.has(error as object)) throw error;
        }
      }
    } finally {
      waiter.release();
    }
  }
  private async already(draftId: string, held: HeldDraft, caller: ActionExecutionContext): Promise<Issue | null> {
    if (held.saved) {
      await caller.beforeEffect();
      caller.assert_authority_current?.();
      caller.signal?.throwIfAborted();
      return this.store.read(held.saved);
    }
    if (this.saving.has(draftId)) {
      const saved = await this.saving.run(
        draftId,
        async () => {
          if (held.saved) return { value: this.store.read(held.saved), committer: null };
          throw missing();
        },
        {
          signal: caller.signal,
          assertCurrent: () => {
            caller.signal?.throwIfAborted();
            caller.assert_authority_current?.();
          },
          beforeReturn: () => caller.beforeEffect(),
        },
      );
      return this.store.read(saved.value.id);
    }
    return null;
  }
  private async save(input: IssueCapture, held: HeldDraft, caller: ActionExecutionContext, named?: () => void): Promise<CreatedIssue> {
    // Only a draft cancelled or replaced meanwhile stops the save.
    const current = () => { if (this.drafts.get(input.draft_id) !== held) throw missing(); };
    // A model's answer is checked once more right before the synchronous commit, as the model service asks.
    const validate = () => { current(); named?.(); };
    const control: ActionExecutionContext = {
      ...caller,
      get actor_id() { return caller.actor_id; },
      get audience() { return caller.audience; },
      get page_context() {
        return held.input.page ? { ...held.input.page, provenance: "client_reported" as const } : caller.page_context;
      },
      beforeEffect: async () => { await caller.beforeEffect(); current(); },
    };
    const saved = await this.store.create({ description: held.input.description, images: held.input.images, title: input.title, type: input.type }, control,
      { id: input.draft_id, validate, named: Boolean(named) });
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
