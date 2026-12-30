import type { AgentWorkSubject } from "@molis-ai/molis-work-contracts/services/agent-host";
import { assistantAgentWork } from "@molis-ai/molis-work-service-assistant";
import type { AgentHost, WorkLifetimes } from "@molis-ai/molis-work-service-agent-host";

export const freely = { beforeEffect() {}, assertCurrent() {} };

/** How long one work of the Assistant's goes on, as the Agent keeps it. */
export const assistantLifetime = (host: Pick<AgentHost, "workLifetimes">, work: Parameters<typeof assistantAgentWork>[0]) =>
  host.workLifetimes("prologue")!.read(assistantAgentWork(work)!.subject);

/** The person stopped a work and went on with it: what was accepted before that belongs to a lifetime that is over. */
export async function stopAndGoOn(lifetimes: WorkLifetimes, subject: AgentWorkSubject) {
  const { epoch } = await lifetimes.beginEnd(subject, (await lifetimes.read(subject))!.epoch, "stopped", freely);
  await lifetimes.finishEnd(subject, epoch, freely);
  return (await lifetimes.resume(subject, freely))!;
}
