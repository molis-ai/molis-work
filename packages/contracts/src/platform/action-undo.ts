import type { ActionReference, ActionView } from "./actions.js";

/**
 * The value at a dot path (`run.jobId`), or undefined. Manifest declarations that read an action's output name their field this
 * way (`undo.input`, `background_job.id`); this is the one reading of them. A JSON Pointer (`/a/b`) is `valueAt` in action-result.
 */
export function actionDotPathValue(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, key) => node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined, value);
}

/** The owner's own undo command for one finished command, with the input read from its output. */
export interface DeclaredUndo {
  readonly reference: ActionReference & { readonly provider_id: string };
  readonly input: Record<string, unknown>;
}

/**
 * The call that takes a finished command back, as the command declared it (`undo`): its owner's own undo command, with the
 * input read from this command's output. Null when the command declares none, or its output does not say what to undo:
 * nothing is offered rather than an undo that might hit something else. Whoever offers 「撤销」 for a finished command uses it.
 */
export function declaredUndo(view: ActionView, output: unknown): DeclaredUndo | null {
  const undo = view.action.undo;
  if (!undo || view.operation !== "command") return null;
  const input: Record<string, unknown> = {};
  for (const [field, path] of Object.entries(undo.input)) {
    const value = actionDotPathValue(output, Array.isArray(path) ? path[0]! : path as string);
    if (value === undefined || value === null || value === "") return null;
    input[field] = Array.isArray(path) ? [value] : value;
  }
  return { reference: { capability_id: undo.capability_id, version: undo.version, provider_id: view.provider.provider_id }, input };
}
