import { actionDotPathValue, type ActionView, type BackgroundJobStep } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentActionClient, AgentBoardTask, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isExactAction, sha256Json } from "@molis-ai/molis-work-plugin-sdk";

/*
 * Background work a round's action started (its action declares `background_job`), as a conversation's board follows it: one reading of what is
 * followed and of what its owner says of it, whichever Agent started it (specs/prologue-adoption §6.0o).
 */

/** How often its owner is asked: after 15 s, then twice as long each time, at most every 5 minutes. */
const JOB_LOOKS = { first_ms: 15_000, max_ms: 300_000 };

/** Stable 16-hex ownership key binding a followed background job to its exact `(provider_id, job_id)`. */
export function followedJobKey(providerId: string, jobId: string): string {
  return sha256Json([providerId, jobId]).slice(0, 16);
}

/** An object with one value placed at a dot path. */
function setPath(target: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const keys = path.split("."); let node = target;
  keys.slice(0, -1).forEach(key => { node = (node[key] = node[key] && typeof node[key] === "object" ? node[key] : {}) as Record<string, unknown>; });
  node[keys.at(-1)!] = value;
  return target;
}

export interface JobToFollow {
  /** `followedJobKey` of it: what its step's key ends with. */
  readonly tag: string;
  readonly step: Omit<Parameters<AgentConversationBoardPort["follow"]>[0], "taskboard_id" | "key">;
}

/** The job `output` names, when the action declares one; none for a call that started nothing that goes on by itself. */
export function jobToFollow({ action, provider }: Pick<ActionView, "action" | "provider">, output: unknown): JobToFollow | undefined {
  const declared = action.background_job, id = declared ? actionDotPathValue(output, declared.id) : undefined;
  if (!declared || typeof id !== "string" && typeof id !== "number") return undefined;
  return { tag: followedJobKey(provider.provider_id, String(id)), step: {
    job_id: String(id), title: `${provider.title} · ${action.title}`, every: JOB_LOOKS, ...(declared.deadline_ms === undefined ? {} : { deadline_ms: declared.deadline_ms }),
    query: { action: { capability_id: declared.status.capability_id, provider_id: provider.provider_id }, input: setPath({}, declared.input, id), path: declared.state.split("."), done: [...declared.done], failed: [...declared.failed] },
  } };
}

const JOB_STEP_STATES: readonly unknown[] = ["queued", "running", "waiting", "checking", "held", "failed", "skipped", "done"] satisfies BackgroundJobStep["state"][];

/** A job's task and its parts, from what its owner answers. */
async function reportedJob(client: AgentActionClient, task: AgentBoardTask, job: NonNullable<AgentBoardTask["job"]>): Promise<AgentBoardTask[]> {
  const query = client.discoverOne ? await client.discoverOne(job.action)
    : (await client.discover()).find(view => isExactAction(view, job.action));
  const report = query?.action.job_report;
  if (!report) return [task];
  const answer = await client.invoke(job.action, job.input), at = (path?: string) => path === undefined ? undefined : actionDotPathValue(answer, path);
  const title = at(report.title), opens = at(report.open?.id), parts = at(report.steps);
  const holder = { kind: "job" as const, plugin_id: job.action.provider_id, ...(report.open && typeof opens === "string" && opens ? { open: { surface: report.open.surface, id: opens } } : {}) };
  const waiting = task.state === "running" && report.waiting?.includes(String(at(report.state)));
  const steps = Array.isArray(parts) ? parts.filter((part): part is BackgroundJobStep => !!part && typeof part === "object"
    && typeof (part as BackgroundJobStep).id === "string" && typeof (part as BackgroundJobStep).title === "string" && JOB_STEP_STATES.includes((part as BackgroundJobStep).state)) : [];
  return [{ ...task, holder, ...(typeof title === "string" && title.trim() ? { title } : {}), ...(waiting ? { state: "waiting" as const } : {}) },
    ...steps.map((step): AgentBoardTask => ({ id: `${task.id}/${step.id}`, generation: task.generation, title: step.title, title_from: "host", state: step.state, parent: task.id, holder }))];
}

/**
 * A conversation's board with each followed job as its owner reads it to a person now (`job_report`): under its own name, waiting when it waits on
 * the person, and with its parts below it. `client`: what a round of that conversation may call now, asked for each time the board is shown. An
 * owner that says nothing more, or cannot be asked, leaves the job as the board has it.
 */
export async function withReportedJobs(view: AgentConversationBoardView, client: () => Promise<AgentActionClient | undefined>): Promise<AgentConversationBoardView> {
  if (!view.tasks.some(task => task.job)) return view;
  const asked = await client().catch(() => undefined);
  if (!asked) return view;
  const tasks = await Promise.all(view.tasks.map(async task => task.job ? reportedJob(asked, task, task.job).catch(() => [task]) : [task]));
  return { ...view, tasks: tasks.flat() };
}

/*
 * A job a round of a plugin's conversation started: its key says which conversation, as the Assistant's says which work, so that a look at it after
 * a restart finds whose grant it is made under.
 */
const OF_CONVERSATION = "conversation.";
export const conversationJobKey = (session_id: string, tag: string): string => `${OF_CONVERSATION}${session_id}.${tag}`;
/** The conversation whose round started the job this step follows; none for a job of an Assistant's work. */
export const conversationOfJob = (node_id: string): string | undefined => /^job\.conversation\.(.+)\.[0-9a-f]{16}$/u.exec(node_id)?.[1];
