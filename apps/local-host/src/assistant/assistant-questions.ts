import type { InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { assistantErrors } from "./assistant-errors.js";
import type { AssistantStore } from "./assistant-store.js";
import { isDeepStrictEqual } from "node:util";

/**
 * Half-written answers, kept with the work they belong to (not a table of their own: the work's record already travels
 * with it, and a question's draft ends with its work). Every one is kept (decision 91); an answered question's goes.
 */
export class AssistantQuestionDrafts {
  constructor(private readonly ports: { store: AssistantStore; actorId: string }) {}

  read(workId: string): Record<string, InteractionValues> {
    return (this.ports.store.get(this.ports.actorId, workId).question_drafts ?? {}) as Record<string, InteractionValues>;
  }

  save(workId: string, pendingId: string, values: unknown, draftRevision?: unknown): { draft: string; draft_revision: number } {
    if (!/^[\w:.-]{1,200}$/.test(pendingId) || !values || typeof values !== "object" || Array.isArray(values)) {
      throw assistantErrors.invalid("Invalid question draft.", { key: "workbench.subtask-conversation.draft-unsaved" });
    }
    if (draftRevision !== undefined && (!Number.isSafeInteger(draftRevision) || Number(draftRevision) < 1)) {
      throw assistantErrors.invalid("Invalid composer draft revision.", { key: "workbench.subtask-conversation.draft-unsaved" });
    }
    const work = this.ports.store.get(this.ports.actorId, workId);
    const kept = Object.entries(work.question_drafts ?? {}).filter(([id]) => id !== pendingId);
    const saved = this.ports.store.update(this.ports.actorId, workId, work.revision, { ...(draftRevision === work.draft_revision ? { draft: "" } : {}), question_drafts: Object.fromEntries([...kept, [pendingId, values as InteractionValues]]) }, false);
    return { draft: saved.draft, draft_revision: saved.draft_revision };
  }

  drop(workId: string, pendingId: string, expected?: InteractionValues): void {
    const drafts = this.read(workId);
    if (!(pendingId in drafts)) return;
    if (expected !== undefined && !isDeepStrictEqual(drafts[pendingId], expected)) return;
    const { [pendingId]: _answered, ...rest } = drafts;
    this.ports.store.update(this.ports.actorId, workId, null, { question_drafts: rest }, false);
  }
}
