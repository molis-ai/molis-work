import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginModelClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createInFlightCoalescer } from "@molis-ai/molis-work-plugin-sdk";
import type { IssueCapture, IssueDraft } from "./action-schema.js";
import { validateIssueImages } from "./images.js";
import { nameIssue } from "./naming.js";
import type { CreatedIssue, Issue, IssueStore } from "./store.js";
import { issueError } from "./errors.js";

/** `needs_type`: the model gave a title but no type Issue knows; nothing is saved, and the person picks the type for that title. */
export type IssueNamed =
  | { status: "saved"; issue: CreatedIssue }
  | { status: "needs_input"; question: string }
  | { status: "needs_type"; title: string }
  | { kept: "structure_invalid"; raw_text: string };
interface HeldDraft { input: IssueDraft; saved?: string }
const missing = () => issueError("actions.conflict", "issues.error.capture-expired");
const text = (value: unknown, max: number) => value === null || typeof value === "string" && [...value].length <= max;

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
 * Ruling A7: held drafts have no undocumented time expiry or count cap — drafts stay until saved, cancelled, or activation stops.
 */
export class IssueCaptures {
  private readonly drafts = new Map<string, HeldDraft>();
  private readonly saving = createInFlightCoalescer<CreatedIssue>();
  private readonly naming = createInFlightCoalescer<IssueNamed>();
  constructor(private readonly store: IssueStore) {}
  async prepare(input: IssueDraft, caller: ActionExecutionContext): Promise<{ draft_id: string }> {
    if (!input.description.trim() && !input.images?.length) throw issueError("actions.input_invalid", "issues.error.describe-or-image");
    if (input.page !== undefined && !(input.page && text(input.page.url, 500) && text(input.page.title, 200))) throw issueError("actions.input_invalid", "issues.error.page-invalid");
    validateIssueImages(input.images ?? []);
    await caller.beforeEffect();
    const held = this.drafts.get(input.draft_id);
    if (held) {
      if (held.saved) return { draft_id: input.draft_id };
      if (JSON.stringify(held.input) !== JSON.stringify(input)) throw issueError("actions.conflict", "issues.error.capture-changed");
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
    for (;;) {
      let led = false;
      try {
        const result = await this.saving.run(
          input.draft_id,
          signal => {
            led = true;
            return this.save(input, held, { ...caller, signal }, named);
          },
          {
            signal: caller.signal,
            assertCurrent: () => {
              caller.signal?.throwIfAborted();
              caller.assert_authority_current?.();
            },
            beforeReturn: () => (led ? undefined : caller.beforeEffect()),
          },
        );
        // First creator receives the one-time creation_token; concurrent coalesced callers read back without token.
        return led ? result : this.store.read(result.id);
      } catch (error) {
        if (led || caller.signal?.aborted) throw error;
        caller.assert_authority_current?.();
        await caller.beforeEffect();
        if (this.drafts.get(input.draft_id) !== held) throw missing();
        if (held.saved) return this.store.read(held.saved);
        if (!isPeerScopedEnd(error)) throw error;
      }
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
    for (;;) {
      let led = false;
      let savedByLeader = false;
      try {
        const result = await this.naming.run(
          draftId,
          async (signal): Promise<IssueNamed> => {
            led = true;
            const { naming, validate } = await nameIssue(model, held.input, signal);
            if ("kept" in naming) {
              signal.throwIfAborted();
              return naming;
            }
            if (naming.status === "needs_input") {
              signal.throwIfAborted();
              return naming;
            }
            if (naming.type === null) {
              signal.throwIfAborted();
              return { status: "needs_type", title: naming.title };
            }
            const issue = await this.capture({ draft_id: draftId, title: naming.title, type: naming.type }, { ...caller, signal }, validate);
            savedByLeader = true;
            return { status: "saved", issue };
          },
          {
            signal: caller.signal,
            assertCurrent: () => {
              caller.signal?.throwIfAborted();
              caller.assert_authority_current?.();
            },
            beforeReturn: () => (led && savedByLeader ? undefined : caller.beforeEffect()),
          },
        );
        if (!led && "status" in result && result.status === "saved") return { status: "saved", issue: this.store.read(result.issue.id) };
        return result;
      } catch (error) {
        if (led || caller.signal?.aborted) throw error;
        caller.assert_authority_current?.();
        await caller.beforeEffect();
        if (this.drafts.get(draftId) !== held) throw missing();
        if (held.saved) return { status: "saved", issue: this.store.read(held.saved) };
        if (!isPeerScopedEnd(error)) throw error;
      }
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
          if (held.saved) return this.store.read(held.saved);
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
      return this.store.read(saved.id);
    }
    return null;
  }
  private async save(input: IssueCapture, held: HeldDraft, caller: ActionExecutionContext, named?: () => void): Promise<CreatedIssue> {
    // Only a draft cancelled or replaced meanwhile stops the save.
    const current = () => { if (this.drafts.get(input.draft_id) !== held) throw missing(); };
    // A model's answer is checked once more right before the synchronous commit, as the model service asks.
    const validate = () => { current(); named?.(); };
    const page = held.input.page ? { ...held.input.page, provenance: "client_reported" as const } : caller.page_context;
    const control = { ...caller, ...(page ? { page_context: page } : {}), beforeEffect: async () => { await caller.beforeEffect(); current(); } };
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
