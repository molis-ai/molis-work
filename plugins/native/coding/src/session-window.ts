import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createHash } from "node:crypto";
import type { AgentRunUsage, AgentRunView, AgentUsageCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { submittedPlan } from "./plan-content.js";
import { codingManifest } from "./manifest.js";
import { roundTask, type CodingRunView } from "./rounds.js";
import { shownActivity } from "./shown-round.js";
import { createInFlightCoalescer, type InFlightCaller } from "@molis-ai/molis-work-plugin-sdk";
import { isCancelledOrDenied } from "./errors.js";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * Reading a long session without rereading all of it.
 *
 * The conversation refreshes several times a second while a round runs, so one refresh must cost the same at round
 * 300 as at round 3. A refresh carries the latest rounds in full; every earlier round is a one-line summary, sent only
 * when the summaries changed; the rounds a person scrolls back to are read a page at a time. Totals over the whole
 * session come from the summaries, so nothing is dropped from them because it is not on screen.
 */

export { SESSION_PAGE, SESSION_WINDOW } from "./session-window-sizes.js";

/** One earlier round as the session's navigation, totals and results list need it; never its transcript. */
export interface CodingRunSummary {
  light: true;
  has_plan_proposal?: true;
  ref: AgentRunView["ref"];
  phase: AgentRunView["phase"];
  started_at: string;
  ended_at: string | null;
  task: string;
  frozen: Pick<AgentRunView["frozen"], "role_id" | "model_id" | "text_materials"> & { character?: { title: string }; directory?: { canonical_path: string } };
  usage: AgentRunUsage;
  command_outputs: Array<{ call_id: string; run_id: string; target: string }>;
  stop_reason?: string;
}

export function codingRunSummary(run: CodingRunView): CodingRunSummary {
  const task = roundTask(run).trim();
  return {
    ...(submittedPlan(run) ? { has_plan_proposal: true as const } : {}),
    light: true, ref: run.ref, phase: run.phase, started_at: run.started_at, ended_at: run.ended_at ?? null,
    task: task.length > 300 ? cutHead(task, 300) + "…" : task,
    frozen: { role_id: run.frozen.role_id, model_id: run.frozen.model_id, ...(run.frozen.character ? { character: { title: run.frozen.character.title } } : {}),
      ...(run.frozen.directory ? { directory: { canonical_path: run.frozen.directory.canonical_path } } : {}),
      text_materials: run.frozen.text_materials.map(item => ({ ...item })) },
    usage: run.usage,
    command_outputs: (run.command_outputs ?? []).map(ref => ({ ...ref, target: run.activity.find(item => item.call_id === ref.call_id)?.target ?? "" })),
    ...(run.stop_reason ? { stop_reason: run.stop_reason } : {}),
  };
}

/** Even a settled round can receive late usage. Share only concurrent reads via `createInFlightCoalescer`, never a previous snapshot. */
export function summaryCache() {
  const coalescer = createInFlightCoalescer<CodingRunSummary>();
  return {
    async read(
      session: string,
      refs: ReadonlyArray<AgentRunView["ref"]>,
      load: (ref: AgentRunView["ref"], signal: AbortSignal) => Promise<CodingRunView>,
      caller?: InFlightCaller,
    ): Promise<CodingRunSummary[]> {
      return Promise.all(refs.map(async ref => {
        const key = JSON.stringify([session, ref.run_id]);
        for (;;) {
          let led = false;
          try {
            return await coalescer.run(
              key,
              signal => {
                led = true;
                return load(ref, signal).then(codingRunSummary);
              },
              caller,
            );
          } catch (error) {
            if (led || !caller || caller.signal?.aborted) throw error;
            caller.assertCurrent?.();
            await caller.beforeReturn?.();
            if (!isCancelledOrDenied(error)) throw error;
          }
        }
      }));
    },
  };
}

export function summariesFingerprint(summaries: readonly CodingRunSummary[]): string {
  return createHash("sha256").update(JSON.stringify(summaries)).digest("hex").slice(0, 32);
}

/**
 * What the whole session has used so far. A round whose usage is not fully known is counted as far as it is known and
 * named, so the total never reads as more complete than it is.
 */
export interface CodingSessionUsage {
  rounds: number;
  coverage: Record<"input" | "output" | "cached_input", AgentUsageCoverage>;
  tokens: { input: number; output: number; cached_input?: number };
  cost_usd?: number;
  /** Rounds whose usage is partly unknown or estimated. */
  uncertain_rounds: number;
  /** Model calls that wrote the session's digests: counted in the tokens above, not as rounds. */
  digests?: { calls: number; tokens: { input: number; output: number } };
}

type DigestUsage = NonNullable<CodingSessionUsage["digests"]>;

const digestUsageKey = (sessionId: string) => `digest-usage:${sessionId}`;

export function savedDigestUsage(context: PluginStartContext, sessionId: string): DigestUsage | null {
  const saved = context.services?.storage?.get(digestUsageKey(sessionId));
  return typeof saved === "string" ? JSON.parse(saved) as DigestUsage : null;
}

export function recordDigestUsage(context: PluginStartContext, sessionId: string, usage: DigestUsage["tokens"]): void {
  const spent = savedDigestUsage(context, sessionId) ?? { calls: 0, tokens: { input: 0, output: 0 } };
  context.services!.storage!.set(digestUsageKey(sessionId), JSON.stringify({
    calls: spent.calls + 1,
    tokens: { input: spent.tokens.input + usage.input, output: spent.tokens.output + usage.output },
  }));
}

export function codingSessionUsage(usages: readonly AgentRunUsage[], digests?: CodingSessionUsage["digests"] | null): CodingSessionUsage {
  const candidates = (field: keyof CodingSessionUsage["coverage"]) => {
    let sum = 0, known = false, missing = false, estimated = false;
    for (const usage of usages) {
      const source = usage.coverage?.[field] ?? (usage.unavailable_reason ? "unknown" : "reported");
      const value = usage.tokens[field];
      if (source === "unknown" || value === undefined) { missing = true; continue; }
      known = true;
      sum += value;
      if (source === "partial" || source === "partial-estimated") missing = true;
      if (source === "estimated" || source === "partial-estimated") estimated = true;
    }
    if (digests?.calls && field !== "cached_input") { sum += digests.tokens[field]; known = true; }
    const coverage: AgentUsageCoverage = !known ? "unknown" : missing ? estimated ? "partial-estimated" : "partial" : estimated ? "estimated" : "reported";
    return { sum, coverage };
  };
  const input = candidates("input"), output = candidates("output"), cached = candidates("cached_input");
  let cost: number | undefined, uncertain = 0;
  for (const usage of usages) {
    if (usage.cost_usd !== undefined) cost = (cost ?? 0) + usage.cost_usd;
    if (usage.unavailable_reason || (usage.coverage && (usage.coverage.input !== "reported" || usage.coverage.output !== "reported"))) uncertain++;
  }
  return { rounds: usages.length, tokens: { input: input.sum, output: output.sum, ...(cached.coverage === "unknown" ? {} : { cached_input: cached.sum }) },
    coverage: { input: input.coverage, output: output.coverage, cached_input: cached.coverage },
    ...(cost === undefined ? {} : { cost_usd: cost }), uncertain_rounds: uncertain,
    ...(digests?.calls ? { digests } : {}) };
}

/**
 * A run as the conversation draws it: tool output cut to what the timeline shows, with the hidden count kept. The run
 * itself is untouched. Its display fingerprint includes the page language, since skill lines and cards are drawn after this step.
 */
export function codingRunForDisplay<Run extends AgentRunView>(run: Run, locale?: string): Run & { fingerprint: string } {
  const shown = { ...run, activity: shownActivity(run.activity) };
  return { ...shown, fingerprint: createHash("sha256").update(JSON.stringify([locale ?? codingManifest.ui.locales!.default, shown])).digest("hex").slice(0, 20) };
}
