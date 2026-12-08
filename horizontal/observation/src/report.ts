import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { OBSERVATION_LIMITS, type ObservationOwner, type ObservationReportInput, type ObservationReportResult } from "@molis-ai/molis-work-contracts/services/observation";
import { observationErrors } from "./errors.js";
import { entryOf, factOwned, ownerName, pendingRecord, type ObservationEnvironment } from "./records.js";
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
function reporterOf(caller: ActionCallContext, shellEntry: ReportOptions["shellEntry"]): { owner: ObservationOwner; reporter: string } {
  if (caller.audience === "user") {
    shellEntry(caller);
    return { owner: { kind: "shell" }, reporter: "shell" };
  }
  if (caller.audience === "plugin" && caller.host_plugin) {
    return { owner: { kind: "plugin", id: caller.host_plugin.plugin_id }, reporter: `install:${caller.host_plugin.install_id}` };
  }
  throw observationErrors.reporter_unknown("只有工作台界面和插件能上报工作过程");
}

/** Count the UTF-8 JSON on the validated report, before redaction or queue allocation. Never build a second report-sized string. */
function contentBytes(input: ObservationReportInput): number {
  let bytes = 0;
  const limit = OBSERVATION_LIMITS.content_bytes_per_reporter_day;
  const string = (value: string) => {
    bytes += 2 + Buffer.byteLength(value);
    if (bytes > limit) return;
    for (const [char] of value.matchAll(/["\\\u0000-\u001f\ud800-\udfff]/gu)) {
      // JSON short escapes take two bytes, other controls six, and an unpaired surrogate is escaped instead of a three-byte replacement.
      bytes += char.charCodeAt(0) >= 0xd800 ? 3 : '"\\\b\f\n\r\t'.includes(char) ? 1 : 5;
    }
  };
  const visit = (value: unknown): void => {
    if (typeof value === "string") { string(value); return; }
    if (value === null || typeof value !== "object") { bytes += String(value).length; return; }
    bytes += 2;
    let comma = 0;
    for (const key in value) {
      if (bytes > limit) break;
      if (!Object.hasOwn(value, key)) continue;
      const child: unknown = Reflect.get(value, key);
      if (child === undefined) continue;
      bytes += comma;
      comma = 1;
      if (!Array.isArray(value)) { string(key); bytes++; }
      visit(child);
    }
  };
  visit(input);
  return bytes;
}

/**
 * `observation.report@1` (contract-design §4). A fact outside the reporter's prefix is dropped alone; a report over the day's
 * quota is turned down whole, the quota counted once for the reporter (never per fact name the reporter made up). Queued, never waited on.
 */
export function handleReport(options: ReportOptions, caller: ActionCallContext, input: ObservationReportInput): ObservationReportResult {
  const { owner, reporter } = reporterOf(caller, options.shellEntry);
  // While paused, drop without consuming the reporter's daily quota or writing a `lost` stretch (§16.3.6). Ownership errors still report.
  if (options.writer.isPaused()) {
    const rejected: { index: number; code: string }[] = [];
    input.facts.forEach((fact, index) => {
      if (!factOwned(owner, fact.fact)) rejected.push({ index, code: "observation.fact_not_owned" });
    });
    return { accepted: 0, rejected };
  }
  const quotaKey = { owner: ownerName(owner), fact: "observation.report", entry: entryOf(caller), project_id: "" };
  if (!options.writer.admit(reporter, quotaKey, input.facts.length, contentBytes(input))) throw observationErrors.report_quota_exceeded("今天的上报已达上限，明天再记");
  const rejected: { index: number; code: string }[] = [];
  input.facts.forEach((fact, index) => {
    if (!factOwned(owner, fact.fact)) { rejected.push({ index, code: "observation.fact_not_owned" }); return; }
    options.writer.enqueue(pendingRecord(options.env, owner, caller, fact));
  });
  return { accepted: input.facts.length - rejected.length, rejected };
}
