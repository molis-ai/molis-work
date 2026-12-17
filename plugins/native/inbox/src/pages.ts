import { createHash } from "node:crypto";
import { inboxErrors } from "./errors.js";
import { ActionError, type ActionCallContext, type ActionExecutionContext, type ActionReference, type SubjectOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import type { InboxPagesDocument, InboxPagesGeneration, InboxPagesInputSnapshot } from "./pages-shapes.js";
import type { InboxPagesInput } from "./action-schema.js";

interface InboxPagesPorts {
  resultsChanged(entryKeys: readonly string[]): void;
  generation(requestId: string, caller: ActionCallContext): Promise<InboxPagesGeneration | null>;
  generations(caller: ActionCallContext): Promise<InboxPagesGeneration[]>;
  readDocument(id: string, caller: ActionCallContext): Promise<InboxPagesDocument>;
  generate(input: Pick<InboxPagesGeneration, "request_id" | "request_hash" | "inputs" | "title" | "instructions" | "mode">, caller: ActionCallContext): Promise<{ document: InboxPagesDocument; replayed: boolean }>;
  generateReference?(caller: ActionCallContext): Promise<ActionReference>;
  readMaterial(entryKey: string, caller: ActionCallContext): InboxPagesInputSnapshot | Promise<InboxPagesInputSnapshot>;
  /** Before the document is kept: the material's source is still there and still allowed; the entry's state and version are not asked. */
  recheckSource(entryKey: string, caller: ActionCallContext): Promise<void>;
}

/** The identity of a request: the entries and what was asked, not the version of their material (the generation records that). */
export function inboxPagesRequestHash(input: InboxPagesInput): string {
  return createHash("sha256").update(JSON.stringify({ entryKeys: [...new Set(input.entry_keys)].sort(),
    mode: input.instructions ? undefined : input.mode, instructions: input.instructions.trim(), title: input.title.trim() })).digest("hex");
}

/** Inbox owns material selection; Pages owns generation, persistence and recovery. */
/**
 * The source recheck before a paid document is kept (C-09), over Feed's `feed.items.material`: Feed answers for the item's source first
 * (gone, disconnected, no longer allowed), and those refusals stand. Its "not available" after that is about the item (ignored, or no
 * body left), not the source, and does not throw the document away.
 */
export async function recheckFeedSource(readMaterial: (itemId: string) => Promise<unknown>, itemId: string): Promise<void> {
  try { await readMaterial(itemId); }
  catch (error) { if (!(error instanceof ActionError && error.code === "actions.subject_unavailable")) throw error; }
}

export function createInboxPagesHandlers(ports: InboxPagesPorts) {
  return {
    preparePages: async (input: SubjectOffersInput, caller: ActionCallContext): Promise<InboxPagesInput | null> => {
      let material: InboxPagesInputSnapshot;
      try { material = await ports.readMaterial(input.subject.id, caller); }
      catch (error) { caller.signal?.throwIfAborted(); if (error instanceof ActionError) return null; throw error; }
      return { request_id: `inbox-pages:${createHash("sha256").update(JSON.stringify([input.request_id, input.subject.id])).digest("hex")}`,
        entry_keys: [material.entry_id], title: "", mode: "compose", instructions: "" };
    },
    pagesResults: async (caller: ActionCallContext) => (await ports.generations(caller))
      .map(({ inputs, ...record }) => ({ ...record, entry_keys: inputs.map(item => item.entry_id) })),
    generatePages: async (input: InboxPagesInput, caller: ActionExecutionContext) => {
      const entryKeys = [...new Set(input.entry_keys)].sort();
      const instructions = input.instructions.trim(), title = input.title.trim();
      const mode = input.instructions ? undefined : input.mode;
      if (!instructions && !mode) throw inboxErrors.invalid("Document generation needs instructions or a preset", { key: "inbox.error.instructions-required" });
      const request_hash = inboxPagesRequestHash(input);
      const existing = await ports.generation(input.request_id, caller);
      if (existing && existing.request_hash !== request_hash) throw inboxErrors.invalid("Document request reused with different inputs", { key: "inbox.error.request-changed" });
      if (existing?.status === "completed" && existing.document_id) return { document: await ports.readDocument(existing.document_id, caller),
        replayed: true, request_id: input.request_id, entry_keys: entryKeys };
      const inputs = existing ? [...existing.inputs] : await Promise.all(entryKeys.map(key => ports.readMaterial(key, caller)));
      // Before the model is asked and again before the document is saved, only what C-09 asks: the call is still allowed (not cancelled,
      // revoked or turned off) and each material's source is still there and allowed; a source disconnected meanwhile refuses. An entry
      // handled, or a material edited, meanwhile does not: the paid document is kept, and the generation records the version it was made
      // from (spec slimming §5.4; §5.8, no version check on one machine).
      const guarded: ActionCallContext = { ...caller, validate_authority: async reference => {
        await caller.beforeEffect();
        await caller.validate_authority?.(reference);
        await Promise.all(entryKeys.map(key => ports.recheckSource(key, caller)));
        await caller.beforeEffect();
      } };
      if (ports.generateReference) await guarded.validate_authority!(await ports.generateReference(caller));
      let result: Awaited<ReturnType<InboxPagesPorts["generate"]>>;
      try { result = await ports.generate({ request_id: input.request_id, request_hash, inputs, instructions, title, ...(mode ? { mode } : {}) }, guarded); }
      catch (error) {
        // A provider can commit a recoverable failure. A refusal, or a failure before any new receipt, changes no Inbox view.
        const kind = actionErrorKind(error);
        if (kind !== "cancelled" && kind !== "forbidden" && !caller.signal?.aborted) {
          try {
            await caller.beforeEffect();
            const receipt = await ports.generation(input.request_id, caller);
            await caller.beforeEffect();
            if (receipt?.status === "failed" && receipt.request_hash === request_hash
              && (existing?.status !== "failed" || receipt.updated_at !== existing.updated_at || receipt.error !== existing.error)) ports.resultsChanged(entryKeys);
          } catch { /* Preserve the generation's original error if the receipt cannot be verified. */ }
        }
        throw error;
      }
      if (!result.replayed) ports.resultsChanged(entryKeys);
      return { ...result, request_id: input.request_id, entry_keys: entryKeys };
    },
  };
}
