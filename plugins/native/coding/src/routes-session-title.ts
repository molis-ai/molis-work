import type { PluginRouteBinding } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { codingDraft } from "./drafts.js";
import { CODING_SESSION_TITLE } from "./prompts.js";
import { type CodingActivation, selected } from "./route-activation.js";
import { codingActions } from "./route-entry.js";
import { roundTask, withRound } from "./rounds.js";
import { DEFAULT_SESSION_TITLE } from "./session-title.js";

/** The model's own title (its words, not the person's), on one line short enough for a list row. */
const titleOf = (text: string) => cutWithEllipsis(text.trim().split("\n")[0]!.replace(/^["'“”「」『』]+|["'“”「」『』]+$/gu, "").trim(), 60, { unit: "characters" });

/**
 * A session still under its untitled marker gets a title the model writes from the person's first request (decision 90):
 * the request stays whole where it is and is never cut into a title. A session the person already named keeps its name,
 * and so does one renamed while the model wrote. The page asks once the first round has started; a failure leaves the
 * marker, which the person can rename.
 */
export const sessionTitleRoutes = (a: CodingActivation): PluginRouteBinding[] => [
  a.route("coding.session-title", async (request, _api, execution, beforeWrite) => {
    const record = selected(a, request, execution);
    if (record.title !== DEFAULT_SESSION_TITLE || !record.runtime_session_id) return { session: record };
    const session = { runtime_id: record.runtime_id, session_id: record.runtime_session_id }, actions = codingActions(a.context, beforeWrite);
    const first = (await actions.invoke(agent.readSession, [session])).runs[0];
    if (!first) return { session: record };
    const words = roundTask(withRound(a.context, await actions.invoke(agent.readRun, [session, first]))).trim();
    if (!words) return { session: record };
    const started = (() => { try { return JSON.parse(a.context.services?.storage?.get(`last-start:${record.session_id}`) ?? "null") as { provider_id?: unknown; model_id?: unknown } | null; } catch { return null; } })();
    const model = typeof started?.provider_id === "string" && typeof started.model_id === "string" ? { model_selection: { provider_id: started.provider_id, model_id: started.model_id } } : {};
    const title = titleOf((await codingDraft(a.context, { purpose: "给会话起标题", prompt: CODING_SESSION_TITLE.prompt_id, material: words, ...model }, beforeWrite)).text);
    const latest = execution.sessions.get(a.projectId, record.session_id);
    if (!title || latest.title !== DEFAULT_SESSION_TITLE) return { session: latest };
    return { session: await execution.sessions.rename(beforeWrite, a.projectId, record.session_id, title, new Date().toISOString()) };
  }),
];
