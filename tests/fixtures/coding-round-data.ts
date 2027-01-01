import { agentToolActivityKind } from "@molis-ai/molis-work-service-agent-host/testing";
import type { RunView } from "../../plugins/native/coding/src/browser/main/shapes.js";
import type { ReadContext } from "../../plugins/native/coding/src/page/round-reading.js";

/** Rounds of Coding as the page reads them, with the shipped words: what the line says, and the rows under the answer. */
export type Step = RunView["activity"][number];
export const step = (call_id: string, name: string, target: string, state = "completed", more: Partial<Step> = {}): Step => ({ call_id, name, activity_kind: agentToolActivityKind(name), target, state, output: "", at: null, ...more });
export const command = (call_id: string, target: string, command_end?: Step["command_end"], more: Partial<Step> = {}): Step => step(call_id, "run-command", target, "completed", { ...(command_end === undefined ? {} : { command_end }), ...more });
export const wrote = (call_id: string, target = "a.ts"): Step => step(call_id, "write", target);
export const round = (activity: readonly Step[], more: object = {}) => ({
  ref: { run_id: "r1" }, phase: "running", turns: [], activity: activity.map((item, at) => ({ sequence: (at + 1) * 10, ...item })), awaiting_input: [], ...more,
}) as Partial<RunView> as RunView;
export const ended = (activity: readonly Step[], more: object = {}) => round(activity, { phase: "completed", ...more });

export const CONTEXT: ReadContext = { newest: true, goesOn: true, planOpen: false, commits: true, writing: false, children: new Map(), answers: new Map(), lines: null, checksHref: "/settings/coding" };
