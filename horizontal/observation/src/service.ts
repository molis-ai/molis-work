import type { ActionCallContext, ActionSubject, ActionDefinition, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { observationActions, type ObservationCleanupResult, type ObservationFactInput, type ObservationHandiwork, type ObservationRecorder, type ObservationService, type ObservationSink } from "@molis-ai/molis-work-contracts/services/observation";
import type { ObjectTouches, ObjectView } from "@molis-ai/molis-work-contracts/services/relations";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import { sweepExpiredRecords } from "./cleanup.js";
import type { CoveragePlanEntry } from "./coverage-plan.js";
import type { ObservationKeys, PluginPurge } from "./lifecycle.js";
import {
  handleCleanupApply,
  handleCleanupPreview,
  handleHoldsList,
  handleHoldsPut,
  handleHoldsRelease,
  handleSettingsGet,
  handleSettingsSet,
  handleSpaceGet,
  retentionActions,
  retentionSettingHandlers,
} from "./management-actions.js";
import { handleCoverageGet, handleEvidenceGet, handleEvidenceList, handleRecordsQuery } from "./read-actions.js";
import {
  exitRecord,
  exitSkips,
  factOwned,
  handleReport,
  pendingRecord,
  type ExitAction,
  type ExitObservation,
  type ObservationEnvironment,
  type Origin,
} from "./records.js";
import { handleRecordsSummarize } from "./summary.js";
import { readHandiwork, readObjectTouches, readObjectViews } from "./touches.js";
import { ObservationWriter } from "./writer.js";

export interface ObservationLayerOptions {
  readonly home: string;
  readonly env: ObservationEnvironment;
  readonly keys: (hasEvidence: () => boolean) => ObservationKeys;
  readonly flushDelayMs?: number;
  readonly batchRows?: number;
  /** Total stored disk rolling cap in bytes (L5-15; defaults to `OBSERVATION_LIMITS.max_disk_bytes`, 64 MiB). */
  readonly maxDiskBytes?: number;
  /** Additional coverage plan entries declared by installed plugins (static or resolved dynamically at read time). */
  readonly extraCoverage?: readonly CoveragePlanEntry[] | (() => readonly CoveragePlanEntry[]);
  /** Plugin ids whose observation records belong to the `"flow"` bucket (static or resolved dynamically at read time). */
  readonly flowOwners?: ReadonlySet<string> | (() => ReadonlySet<string>);
  /** Notified synchronously after observation settings, preferences, evaluation holds, or manual cleanup commit. */
  readonly onSettingsChanged?: () => void;
}

/**
 * The observation layer of one Home (contract-design §2–§4): the kernel's exit, the services' sinks and the report action all write through
 * one queue. Nothing here throws into, waits in or slows the work it records.
 */
export class ObservationLayer {
  readonly writer: ObservationWriter;

  constructor(private readonly options: ObservationLayerOptions) {
    this.writer = new ObservationWriter(options);
  }

  /** The kernel's collection exit (`CallReports.observed`). The Host leaves out a refusal its caller expected before calling this. */
  observed(context: ActionCallContext, action: ExitAction, observation: ExitObservation): void {
    if (exitSkips(action)) return;
    try { this.writer.enqueue(exitRecord(this.options.env, context, action, observation)); }
    catch { this.writer.gap({ owner: "service:gateway", fact: "action.call", entry: "host", project_id: context.project_id ?? "" }, "lost", "exit_failed", 1); }
  }

  /**
   * A platform service's way in: it is given a sink for its own name, and binds a recorder to who and where when a piece of its work begins
   * (a run, a sync, a timer firing), so a record made later in a callback still has the identity of the work it belongs to.
   */
  sink(service: ObservationService): ObservationSink {
    const owner = { kind: "service", id: service } as const, env = this.options.env, writer = this.writer;
    return {
      bind(origin: Origin): ObservationRecorder {
        return {
          record(fact: ObservationFactInput): void {
            try {
              const pending = pendingRecord(env, owner, origin, fact);
              if (!factOwned(owner, fact.fact)) { writer.gap(pending.coverage, "lost", "fact_not_owned", 1); return; }
              writer.enqueue(pending);
            } catch {
              writer.gap({ owner: `service:${service}`, fact: fact.fact, entry: "host", project_id: origin.project_id ?? "" }, "lost", "record_failed", 1);
            }
          },
        };
      },
    };
  }

  /** `observation.report@1`, its handler bound to the Host's shell-door check (contract-design §4). */
  reportAction(shellEntry: (caller: ActionCallContext) => void): { readonly definition: typeof observationActions.report; readonly handler: ActionHandlerBinding } {
    const { definition, handler } = defineAction(observationActions.report, (caller, input) => handleReport({ env: this.options.env, writer: this.writer, shellEntry }, caller, input));
    return { definition, handler };
  }

  /** All public actions of `system.observation`: `report@1` plus the read, management, clean-up, and evaluation-hold actions (contract-design §4, §16.2; evaluation-path-design §2). */
  actions(shellEntry: (caller: ActionCallContext) => void): {
    readonly definitions: readonly ActionDefinition[];
    readonly handlers: readonly ActionHandlerBinding[];
  } {
    const deps = {
      env: this.options.env,
      writer: this.writer,
      ...(this.options.extraCoverage ? { extraCoverage: this.options.extraCoverage } : {}),
      ...(this.options.flowOwners ? { flowOwners: this.options.flowOwners } : {}),
      ...(this.options.onSettingsChanged ? { onSettingsChanged: this.options.onSettingsChanged } : {}),
    };
    const bound = [
      this.reportAction(shellEntry),
      defineAction(observationActions.recordsQuery, (caller, input) => handleRecordsQuery(deps, caller, input)),
      defineAction(observationActions.recordsSummarize, (caller, input) => handleRecordsSummarize(deps, caller, input)),
      defineAction(observationActions.evidenceGet, (caller, input) => handleEvidenceGet(deps, caller, input)),
      defineAction(observationActions.evidenceList, (caller, input) => handleEvidenceList(deps, caller, input)),
      defineAction(observationActions.coverageGet, (caller, input) => handleCoverageGet(deps, caller, input)),
      defineAction(observationActions.settingsGet, (caller) => handleSettingsGet(deps, caller)),
      defineAction(observationActions.settingsSet, (caller, input) => handleSettingsSet(deps, caller, input)),
      defineAction(observationActions.spaceGet, (caller) => handleSpaceGet(deps, caller)),
      defineAction(observationActions.cleanupPreview, (caller, input) => handleCleanupPreview(deps, caller, input)),
      defineAction(observationActions.cleanupApply, (caller, input) => handleCleanupApply(deps, caller, input)),
      defineAction(observationActions.holdsPut, (caller, input) => handleHoldsPut(deps, caller, input)),
      defineAction(observationActions.holdsRelease, (caller, input) => handleHoldsRelease(deps, caller, input)),
      defineAction(observationActions.holdsList, (caller, input) => handleHoldsList(deps, caller, input)),
    ];
    const settings = retentionSettingHandlers(deps);
    return {
      definitions: [...bound.map((item) => item.definition as ActionDefinition), retentionActions.read, retentionActions.write],
      handlers: [...bound.map((item) => item.handler), settings.read, settings.write],
    };
  }

  /** What was done to which objects in the caller's project since a moment, for finding how matters bear on each other (122-3). */
  objectTouches(caller: ActionCallContext, since: string, only?: { readonly about?: ActionSubject; readonly changed?: true }): Promise<ObjectTouches> { return readObjectTouches({ env: this.options.env, writer: this.writer }, caller, since, only); }
  /** What the person did by hand at least `times` times in the caller's project since a moment, by the action it was (117-5). `dayOf`: the day of an instant, where the person is. */
  handiwork(caller: ActionCallContext, since: string, times: number, dayOf: (at: string) => string): Promise<ObservationHandiwork[]> { return readHandiwork({ env: this.options.env, writer: this.writer }, caller, since, times, dayOf); }
  /** What the person had before them in their project since a moment, for nobody but them. */
  objectViews(caller: ActionCallContext, since: string): Promise<ObjectView[]> { return readObjectViews({ env: this.options.env, writer: this.writer }, caller, since); }

  /** Run the automatic retention sweep when a bounded retention period (`365`, `180`, `90`, `30`) is configured (OCL-12). */
  sweepRetention(): ObservationCleanupResult | null {
    this.writer.flush();
    const opened = this.writer.withDatabase(db => sweepExpiredRecords(db, this.options.env.now()));
    if (!opened) return null;
    const result = opened.value?.result ?? null;
    if (result && result.deleted_records > 0) this.writer.clearFolds();
    return result;
  }

  clearProject(projectId: string): void { this.writer.clearProject(projectId); }
  purgePlugin(purge: PluginPurge): void { this.writer.purgePlugin(purge); }
  flush(): void { this.writer.flush(); }
  close(): void { this.writer.close(); }
}
