import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { OBSERVATION_ENTRIES, OBSERVATION_FACT_PATTERN } from "@molis-ai/molis-work-contracts/services/observation";
import { isRecord } from "./json-value.js";

/**
 * Validates optional Manifest `observation.coverage` declarations (S22 / ai-03).
 * Postel-tolerant: unknown keys on `observation` or coverage entries are ignored.
 * Enforces owner-prefix isolation (`<plugin_uuid>.<fact>`), valid entries, states, reasons, and `record_kind`.
 */

const VALID_ENTRIES = new Set<string>(OBSERVATION_ENTRIES);
const VALID_STATES = new Set<string>(["complete", "not_connected", "unavailable", "not_applicable", "by_rule"]);
const VALID_RECORD_KINDS = new Set<string>(["flow", "content"]);
const FACT_REGEX = new RegExp(OBSERVATION_FACT_PATTERN, "u");
const REASON_KEY_REGEX = /^[a-z][a-z_]*$/u;

export function observationDeclarationProblems(manifest: PluginManifest): string[] {
  const observation: unknown = manifest.observation;
  if (observation === undefined) return [];
  if (!isRecord(observation)) return ["observation 必须为对象"];
  if (observation.coverage === undefined) return [];
  if (!Array.isArray(observation.coverage)) return ["observation.coverage 必须为数组"];

  const prefix = `${manifest.plugin_uuid}.`;
  const seenFacts = new Set<string>();
  const problems: string[] = [];

  for (let index = 0; index < observation.coverage.length; index += 1) {
    const entry = observation.coverage[index];
    const at = `observation.coverage[${index}]`;
    if (!isRecord(entry)) {
      problems.push(`${at} 必须为对象`);
      continue;
    }

    const fact = entry.fact;
    if (typeof fact !== "string" || !fact.startsWith(prefix) || !FACT_REGEX.test(fact)) {
      problems.push(`${at}.fact 必须以本插件前缀 ${prefix} 开头并符合事实命名格式`);
    } else if (seenFacts.has(fact)) {
      problems.push(`${at}.fact 重复声明了 ${fact}`);
    } else {
      seenFacts.add(fact);
    }

    if (!Array.isArray(entry.entries) || entry.entries.length === 0) {
      problems.push(`${at}.entries 必须为非空数组`);
    } else {
      for (const item of entry.entries) {
        if (typeof item !== "string" || !VALID_ENTRIES.has(item)) {
          problems.push(`${at}.entries 包含无效入口 ${JSON.stringify(item)}`);
        }
      }
    }

    const state = entry.state;
    if (typeof state !== "string" || !VALID_STATES.has(state)) {
      problems.push(`${at}.state 必须为 complete、not_connected、unavailable、not_applicable 或 by_rule`);
    } else if (state === "complete") {
      if (entry.reason !== undefined) {
        problems.push(`${at}.reason 在 state 为 complete 时不能填写`);
      }
    } else if (typeof entry.reason !== "string" || !REASON_KEY_REGEX.test(entry.reason)) {
      problems.push(`${at}.reason 在 state 非 complete 时必须为小写下划线原因键`);
    }

    if (entry.record_kind !== undefined && (typeof entry.record_kind !== "string" || !VALID_RECORD_KINDS.has(entry.record_kind))) {
      problems.push(`${at}.record_kind 只能为 flow 或 content`);
    }
  }

  return problems;
}
