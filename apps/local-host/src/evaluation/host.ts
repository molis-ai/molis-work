import type { ActionCallContext, ActionClient, ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { EVALUATION_HOME_TABLES, EvaluationService, type EvaluationReplayScenario } from "@molis-ai/molis-work-service-evaluation";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import type { HostCompleteText } from "../host-complete-text.js";
import type { ModelProviderStore } from "../model-provider-store.js";
import { platformChanged } from "../platform-changes.js";
import { resolveConfiguredHome } from "../product-home.js";
import { PRODUCT_VERSION } from "../product-version.js";
import { WORK_RECORDS_PRIORITY, projectDeletedRegistrar } from "../project-deleted-hooks.js";
import { evaluationBench } from "./bench.js";
import { evaluationJudge } from "./judge.js";
import { homeBinding } from "../home-tables.js";

export interface HostEvaluationOwner {
  readonly service: EvaluationService;
  provider(): ActionProviderRegistration;
  setPorts(ports: EvaluationHostPorts): void;
  close(): Promise<void>;
}

/** What the evaluation needs of the Host that mounts it. */
export interface EvaluationHostPorts {
  readonly clientFor: (caller: ActionCallContext) => ActionClient;
  /** The local person, for a round that goes on after the call that started it. */
  readonly person?: (signal: AbortSignal) => Promise<ActionCallContext>;
  /** The Home's models, open for one read. */
  readonly withModels?: <T>(read: (models: ModelProviderStore | undefined) => T) => Promise<T>;
  readonly completion?: HostCompleteText | null;
}

const owners = homeBinding<HostEvaluationOwner>("evaluation");

/** Whether a Host starts with the evaluation mounted (BLIND-26): its own option, else the development switch `MOLIS_WORK_ENABLE_EVALUATION=1`. */
export function evaluationEnabled(options: { readonly evaluation?: boolean }): boolean {
  return options.evaluation ?? process.env.MOLIS_WORK_ENABLE_EVALUATION === "1";
}

export function evaluationForHome(homeDirectory: string, ports: EvaluationHostPorts): HostEvaluationOwner {
  const home = resolveConfiguredHome(homeDirectory);
  const existing = owners.get(home);
  if (existing) {
    existing.setPorts(ports);
    return existing;
  }
  let current = ports;
  let closed = false;
  const bench = evaluationBench(async choice => await current.withModels?.(models => models?.resolveConfiguration(choice) ?? null) ?? null);
  const service = new EvaluationService({
    home,
    clientFor: (caller) => current.clientFor(caller),
    runInReplayScope: (fn, replayId) => withObservationSource("replay", fn, replayId),
    judge: () => evaluationJudge(home, current.completion),
    bench: () => current.withModels ? bench : undefined,
    person: signal => {
      if (!current.person) throw new Error("This Host has no person to do a round for");
      return current.person(signal);
    },
    platformVersion: PRODUCT_VERSION,
    onRoundChanged: () => { if (!closed) platformChanged(home, "evaluation"); },
  });
  // The block's deletion step for the evaluation (EVALUATION_HOME_TABLES.forgetProject), taken over to drop the runs still being collected.
  const { id, label } = EVALUATION_HOME_TABLES.forgetProject!;
  const disposeProjectOwner = projectDeletedRegistrar(home).register({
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
    setPorts: (next) => {
      current = next;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      disposeProjectOwner();
      unbind();
      await service.close();
    },
  };
  const unbind = owners.bind(home, owner);
  return owner;
}

export async function closeHomeEvaluation(home: string | undefined): Promise<void> {
  if (home) await owners.get(resolveConfiguredHome(home))?.close();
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
