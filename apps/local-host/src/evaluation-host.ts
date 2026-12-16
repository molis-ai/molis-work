import type { ActionCallContext, ActionClient, ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { EVALUATION_HOME_TABLES, EvaluationService, type EvaluationReplayScenario } from "@molis-ai/molis-work-service-evaluation";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { resolveConfiguredHome } from "./product-home.js";
import { WORK_RECORDS_PRIORITY, projectDeletedHooksFor } from "./project-deleted-hooks.js";

export interface HostEvaluationOwner {
  readonly service: EvaluationService;
  provider(): ActionProviderRegistration;
  setClientFor(clientFor: (caller: ActionCallContext) => ActionClient): void;
  close(): void;
}

const owners = new Map<string, HostEvaluationOwner>();

/** Whether a Host mounts the evaluation (BLIND-26): its own option, else the development switch `MOLIS_WORK_ENABLE_EVALUATION=1`. */
export function evaluationEnabled(options: { readonly evaluation?: boolean }): boolean {
  return options.evaluation ?? process.env.MOLIS_WORK_ENABLE_EVALUATION === "1";
}

export function evaluationForHome(
  homeDirectory: string,
  clientFor: (caller: ActionCallContext) => ActionClient,
): HostEvaluationOwner {
  const home = resolveConfiguredHome(homeDirectory);
  const existing = owners.get(home);
  if (existing) {
    existing.setClientFor(clientFor);
    return existing;
  }
  let currentClientFor = clientFor;
  let closed = false;
  const service = new EvaluationService({
    home,
    clientFor: (caller) => currentClientFor(caller),
    runInReplayScope: (fn, replayId) => withObservationSource("replay", fn, replayId),
  });
  // The block's deletion step for the evaluation (EVALUATION_HOME_TABLES.forgetProject), taken over to drop the runs still being collected.
  const { id, label } = EVALUATION_HOME_TABLES.forgetProject!;
  const disposeProjectOwner = projectDeletedHooksFor(home).register({
    id, label,
    priority: WORK_RECORDS_PRIORITY,
    survivesRebuild: false,
    alive: () => !closed,
    clear: (projectId) => {
      service.clearProject(projectId);
    },
  });
  const owner: HostEvaluationOwner = {
    service,
    provider: () => service.provider(),
    setClientFor: (next) => {
      currentClientFor = next;
    },
    close: () => {
      if (closed) return;
      closed = true;
      disposeProjectOwner();
      service.close();
      owners.delete(home);
    },
  };
  owners.set(home, owner);
  return owner;
}

export function closeHomeEvaluation(home: string | undefined): void {
  if (!home) return;
  const resolved = resolveConfiguredHome(home);
  owners.get(resolved)?.close();
}

export function registerEvaluationReplayScenario(
  homeDirectory: string,
  scenarioId: string,
  scenario: EvaluationReplayScenario,
): () => void {
  const home = resolveConfiguredHome(homeDirectory);
  const owner = owners.get(home);
  if (!owner) {
    throw new Error("Missing evaluation service for isolated replay");
  }
  return owner.service.registerReplayScenario(scenarioId, scenario);
}
