import { randomUUID } from "node:crypto";
import { bindActionHandler, defineErrorCodes, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

export const DRAFT_REFERENCE_PERMISSION = "ui:drafts";
const errors = defineErrorCodes("contextual", { draft_missing: "not_found", draft_owner: "forbidden", draft_capacity: "conflict", draft_closed: "unavailable" });
const purpose = { type: "string", minLength: 1, maxLength: 120 } as const;
const define = <O>() => <const S extends ActionSchema>(name: string, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(name, "local_write", { title: "交接一次性页面草稿", description: "只为当前用户和项目暂存文字；引用按用途校验、限时且只消费一次，不保存业务事实", kind: "operation", scope: "project", audiences: ["user"], permissions: [DRAFT_REFERENCE_PERMISSION], subject_kinds: [], input_schema: input, output_schema: output });
export const draftReferenceActions = {
  issue: define<{ reference: string; expires_at: string }>()("contextual.draft_reference.issue",
    objectSchema({ purpose, text: { type: "string", minLength: 1 } } as const), objectSchema({ reference: { type: "string" }, expires_at: { type: "string" } })),
  take: define<{ text: string }>()("contextual.draft_reference.take",
    objectSchema({ purpose, reference: { type: "string", minLength: 1, maxLength: 80 } } as const), objectSchema({ text: { type: "string" } })),
};

/** D0225: one Home lifetime, no text in a URL; no disk, second preference or business record. */
export class DraftReferences {
  private closed = false;
  private readonly drafts = new Map<string, { actor: string; project: string | null; purpose: string; text: string; expires: number; timer: ReturnType<typeof setTimeout> }>();
  private expire() { for (const [key, value] of this.drafts) if (value.expires <= Date.now()) { clearTimeout(value.timer); this.drafts.delete(key); } }
  close(): void { this.closed = true; for (const value of this.drafts.values()) clearTimeout(value.timer); this.drafts.clear(); }
  handlers() {
    return [
      bindActionHandler(draftReferenceActions.issue, async (input, caller) => {
        await caller.beforeEffect();
        if (this.closed) throw errors.draft_closed("Draft store is closed", { key: "common.error.unavailable" });
        this.expire();
        if (this.drafts.size >= 100) throw errors.draft_capacity("Draft store is full", { key: "workbench.contextual.error.draft-capacity" });
        const reference = randomUUID(), expires = Date.now() + 10 * 60_000;
        const timer = setTimeout(() => this.drafts.delete(reference), 10 * 60_000).unref();
        this.drafts.set(reference, { timer, actor: caller.actor_id, project: caller.project_id, purpose: input.purpose, text: input.text, expires });
        return { reference, expires_at: new Date(expires).toISOString() };
      }),
      bindActionHandler(draftReferenceActions.take, async (input, caller) => {
        await caller.beforeEffect();
        if (this.closed) throw errors.draft_closed("Draft store is closed", { key: "common.error.unavailable" });
        this.expire();
        const value = this.drafts.get(input.reference);
        if (!value) throw errors.draft_missing("Draft reference expired or consumed", { key: "workbench.contextual.error.draft-missing" });
        if (value.actor !== caller.actor_id || value.project !== caller.project_id || value.purpose !== input.purpose) throw errors.draft_owner("Draft actor, project or purpose mismatch", { key: "common.error.forbidden" });
        clearTimeout(value.timer); this.drafts.delete(input.reference); return { text: value.text };
      }),
    ];
  }
}
