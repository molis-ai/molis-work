import { assistantErrors } from "./assistant-errors.js";

interface HeldInput {
  current: boolean;
  question?: { run_id: string; pending_id: string; pending_revision?: number };
}

/** Active work input and lifecycle checks in the serving Assistant instance. */
export class AssistantPermissionTransitions {
  readonly #permissionTransitions = new Map<string, Set<{ kind: "exclusive" | "archive" | "restore"; root: string }>>();
  readonly #permissionInputs = new Map<string, Set<HeldInput>>();

  /** A restore may answer an archive of the same root, while both still fence new work input and authorization. */
  holdWorkPermissions(workIds: readonly [string, ...string[]], invalidatesInput = true, kind: "exclusive" | "archive" | "restore" = "exclusive"): () => void {
    const operation = { kind, root: workIds[0] };
    for (const id of workIds) {
      const active = this.#permissionTransitions.get(id);
      if (active && !(kind === "restore" && [...active].every(entry => entry.kind === "archive" && entry.root === operation.root))) {
        this.assertWorkPermissionTransitionFree(id);
      }
    }
    for (const id of workIds) {
      const active = this.#permissionTransitions.get(id) ?? new Set();
      active.add(operation); this.#permissionTransitions.set(id, active);
      if (invalidatesInput) for (const input of this.#permissionInputs.get(id) ?? []) input.current = false;
    }
    return () => { for (const id of workIds) {
      const active = this.#permissionTransitions.get(id);
      active?.delete(operation);
      if (!active?.size) this.#permissionTransitions.delete(id);
    } };
  }

  /** Capture before any external read, so a late input cannot acquire a replacement work lifetime. */
  holdWorkInput(workId: string) {
    this.assertWorkPermissionTransitionFree(workId);
    const group = this.#permissionInputs.get(workId) ?? new Set<HeldInput>(), input: HeldInput = { current: true };
    group.add(input); this.#permissionInputs.set(workId, group);
    return {
      assertCurrent: () => {
        this.assertWorkPermissionTransitionFree(workId);
        if (!input.current) throw assistantErrors.state("Work permissions changed", { key: "workbench.assistant.error.permissions-changed" });
      },
      answering: (run_id: string, pending_id: string, pending_revision?: number) => { input.question = { run_id, pending_id, pending_revision }; },
      release: () => { input.current = false; group.delete(input); if (!group.size) this.#permissionInputs.delete(workId); },
    };
  }

  /** While an answer settles, the original question may already be absent from the runtime's open list. */
  isAnswering(workId: string, run: string, pending: unknown, revision: unknown): boolean {
    for (const { current, question } of this.#permissionInputs.get(workId) ?? []) {
      if (current && question?.run_id === run && question.pending_id === pending && question.pending_revision === revision) return true;
    }
    return false;
  }

  assertWorkPermissionTransitionFree(workId: string): void {
    if (this.#permissionTransitions.has(workId)) throw assistantErrors.state("Work lifecycle transition in progress", { key: "workbench.assistant.error.transition" });
  }

  isArchiving(workId: string): boolean {
    return [...this.#permissionTransitions.get(workId) ?? []].some(entry => entry.kind === "archive");
  }
}
