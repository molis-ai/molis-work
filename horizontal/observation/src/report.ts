import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { type ObservationOwner, type ObservationReportInput, type ObservationReportResult } from "@molis-ai/molis-work-contracts/services/observation";
import { observationErrors } from "./errors.js";
import { factOwned, pendingRecord, type ObservationEnvironment } from "./records.js";
import type { ObservationWriter } from "./writer.js";

export interface ReportOptions {
  readonly env: ObservationEnvironment;
  readonly writer: ObservationWriter;
  /**
   * The Host's check that a `user` call came through its own UI-stage route and carries the entry credential that route issued for this
   * request (`webEntryDoor`'s `entryOf`). Throws when it did not. A `user` call is the shell's only through it (contract-design §4).
   */
  readonly shellEntry: (caller: ActionCallContext) => void;
}

/** Who reports, from the trusted caller only: the shell through its door, or a plugin by the Host-issued `host_plugin`. */
function reporterOf(caller: ActionCallContext, shellEntry: ReportOptions["shellEntry"]): ObservationOwner {
  if (caller.audience === "user") {
    shellEntry(caller);
    return { kind: "shell" };
  }
  if (caller.audience === "plugin" && caller.host_plugin) {
    return { kind: "plugin", id: caller.host_plugin.plugin_id };
  }
  throw observationErrors.reporter_unknown("Unknown observation reporter", { key: "common.error.forbidden" });
}

/** Check the reporter once and reject only individual facts outside its prefix (contract-design §4). */
export function handleReport(options: ReportOptions, caller: ActionCallContext, input: ObservationReportInput): ObservationReportResult {
  const owner = reporterOf(caller, options.shellEntry);
  // While paused, drop without writing a `lost` stretch (§16.3.6). Ownership errors still report.
  if (options.writer.isPaused()) {
    const rejected: { index: number; code: string }[] = [];
    input.facts.forEach((fact, index) => {
      if (!factOwned(owner, fact.fact)) rejected.push({ index, code: "observation.fact_not_owned" });
    });
    return { accepted: 0, rejected };
  }
  const rejected: { index: number; code: string }[] = [];
  input.facts.forEach((fact, index) => {
    if (!factOwned(owner, fact.fact)) { rejected.push({ index, code: "observation.fact_not_owned" }); return; }
    const pending = pendingRecord(options.env, owner, caller, fact);
    if (owner.kind === "shell" && fact.stage === "delivery_unknown" && fact.outcome === "failed") {
      const count = fact.detail?.count;
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) { rejected.push({ index, code: "actions.input_invalid" }); return; }
      options.writer.gap(pending.coverage, "lost", "ui_delivery_unconfirmed", count);
    } else options.writer.enqueue(pending);
  });
  return { accepted: input.facts.length - rejected.length, rejected };
}
