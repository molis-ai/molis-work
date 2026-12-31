import { isDeepStrictEqual } from "node:util";
import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SandboxDraftRef, StudioQaBrowserPort, StudioSandboxPort } from "./actions.js";
import type { StudioRequirement } from "./qa.js";

// Only the lead sets the required entry point. The verifier supplies inputs and expectations, never the measured values.
export const verificationRoute = { enum: ["action", "saved", "table", "page", "page_saved", "layout", "person"],
  description: "Use action for an API result, saved for a write followed by a read after reopening, table for repeating the supplied import and reopening, page for a control, page_saved for a control followed by reopening and reading back, layout for measurable appearance, person for personal judgment." } as const;
export type VerificationRoute = typeof verificationRoute.enum[number];

const name = { type: "string", minLength: 1 } as const;
export const exercise = { type: "array", minItems: 1, items: { type: "object", additionalProperties: false, properties: {
  kind: { enum: ["invoke", "tables", "reopen", "click", "press", "layout"] },
  capability_id: name, plugin_uuid: name, input: {},
  checks: { type: "array", minItems: 1, items: { type: "object", properties: {
    path: { type: "array", items: name, description: "Keys from the output. Use [] for the whole value, or length on a list." }, equals: {},
  }, required: ["path", "equals"] } },
  node: name, keys: { type: "array", minItems: 1, items: name },
  shows: { ...name, description: "Visible text to find. For click or press it must appear as a result of this step." },
}, required: ["kind"] } } as const;

export type Exercise = InferActionInput<{ type: "object"; properties: { run: typeof exercise }; required: ["run"] }>["run"];
export const STUDIO_LAYOUT_WIDTHS = [320, 390, 600, 1024, 1440] as const;
export interface LayoutSample {
  readonly width: number;
  readonly theme: "light" | "dark";
  readonly controls: number;
  readonly issues: readonly string[];
}
export interface Observation {
  readonly kind: Exercise[number]["kind"];
  readonly ok: boolean;
  readonly capability_id?: string;
  readonly plugin_uuid?: string;
  readonly checks?: number;
  readonly matched?: number;
  readonly rows?: number;
  readonly layout?: readonly LayoutSample[];
}

export interface Verification {
  readonly instance: string;
  readonly steps: readonly Observation[];
}

export function validateExercise(need: StudioRequirement, run: Exercise, reject: (detail: string) => Error): void {
  const last = run.at(-1);
  const via = need.via ?? "action";
  if (!last || via === "person") throw reject("A direct pass needs a runnable check, and personal judgment stays with the person");
  if (via === "layout") {
    if (run.length !== 1 || last.kind !== "layout" || !last.shows?.trim()) throw reject("Identify the content to check on the rendered page");
    return;
  }
  const page = via === "page" || via === "page_saved";
  const durable = via === "saved" || via === "page_saved" || via === "table";
  const first = run[0]!;
  if (page && (first.kind !== "click" && first.kind !== "press" || !first.shows?.trim()
    || (first.kind === "click" ? !first.node : !first.keys?.length))) throw reject("Use a control from the last look and name a new visible result");
  if (via === "page" && run.length !== 1) throw reject("A page check must observe the result of the control itself");
  if (via === "table" && first.kind !== "tables") throw reject("Repeat the import in the seeded sandbox first");
  const start = page || via === "table" ? 1 : 0;
  if (durable && (run.length < 3 || run.at(-2)?.kind !== "reopen")) throw reject("Write first, reopen on the same data and read the result back");
  if (via !== "page" && (last.kind !== "invoke" || !last.checks?.length)) throw reject("Check the final action output against an independent expectation");
  for (let index = start; index < run.length; index++) {
    if (durable && index === run.length - 2) continue;
    const step = run[index]!;
    if (step.kind !== "invoke" || !step.capability_id) throw reject("Name a sandbox action for each invocation");
  }
  if (!page && via !== "table" && !run.some(step => step.kind === "invoke" && !step.plugin_uuid)) throw reject("Test this draft, not only a peer");
  if (need.capability_id && !run.some(step => step.kind === "invoke" && !step.plugin_uuid && step.capability_id === need.capability_id)) throw reject("Exercise the action agreed for this requirement");
}

/** Exact values and ordered lists. No evaluation of model-supplied expressions or access through prototypes. */
function matches(output: unknown, path: readonly string[], expected: unknown): boolean {
  let value = output;
  for (const key of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return false;
    value = (value as Record<string, unknown>)[key];
  }
  return value !== undefined && isDeepStrictEqual(value, expected);
}

export async function verify(run: Exercise, own: SandboxDraftRef, sandbox: StudioSandboxPort, browser: () => StudioQaBrowserPort,
  current: () => void, progress: (steps: Observation[]) => void, signal?: AbortSignal): Promise<Observation[]> {
  const steps: Observation[] = [];
  for (const step of run) {
    current();
    const { kind, capability_id, plugin_uuid, checks = [] } = step;
    let observation: Observation;
    if (kind === "invoke") {
      const answer = await sandbox.invoke(own, { capability_id: capability_id!, ...(plugin_uuid ? { provider_id: plugin_uuid } : {}), input: step.input ?? {} }, signal);
      const matched = answer.ok ? checks.filter(check => matches(answer.output, check.path, check.equals)).length : 0;
      observation = { kind, capability_id, ...(plugin_uuid ? { plugin_uuid } : {}), checks: checks.length, matched, ok: answer.ok && matched === checks.length };
    } else if (kind === "tables") {
      const placed = await own.tables?.place((capability_id, input) => {
        current();
        return sandbox.invoke(own, { capability_id, input }, signal);
      }, signal, true) ?? [];
      const rows = placed.reduce((sum, sheet) => sum + sheet.given, 0);
      observation = { kind, rows, ok: rows > 0 && placed.every(sheet => !sheet.problem) };
    } else if (kind === "reopen") {
      observation = { kind, ok: await sandbox.reopen(own, signal) };
    } else {
      const preview = await sandbox.preview(own, signal);
      current();
      const call = { locale: own.locale, ...(signal ? { signal } : {}) };
      if (!preview.ok || !preview.preview_url || !preview.has_client) observation = { kind, ok: false };
      else if (kind === "layout") {
        const layout = await browser().measure(own, preview.preview_url, step.shows!, call);
        const complete = layout.length === STUDIO_LAYOUT_WIDTHS.length * 2 && STUDIO_LAYOUT_WIDTHS.every(width =>
          ["light", "dark"].every(theme => layout.some(sample => sample.width === width && sample.theme === theme && !sample.issues.length)));
        observation = { kind, layout, ok: complete };
      } else {
        const control = kind === "click" ? { action: kind, node: step.node! } as const : { action: kind, keys: step.keys! } as const;
        const ok = await browser().check(own, preview.preview_url, control, step.shows!, call);
        observation = { kind, ok };
      }
    }
    current();
    steps.push(observation);
    progress(steps);
    if (!observation.ok) break;
  }
  return steps;
}
