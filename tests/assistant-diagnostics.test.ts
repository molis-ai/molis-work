import { settingsModule } from "./fixtures/workbench-browser-module.js";
import assert from "node:assert/strict";
import test from "node:test";
import { runtimeDiagnostics } from "../horizontal/agent-host/src/adapters/prologue-node.js";
import { createContext, runInContext } from "node:vm";
import { setImmediate as settle } from "node:timers/promises";
import { settingsClientAsset } from "@molis-ai/molis-work-app-workbench";
import type { AssistantDiagnostics } from "@molis-ai/molis-work-contracts/services/assistant";
import { renderAgentDiagnostics } from "../apps/workbench/dist/settings-call-diagnostics.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

test("the runtime's own receipts become the diagnostics page's account: slots, missing machine capabilities, unkept records", () => {
  const view = runtimeDiagnostics({
    identity: { app: { appId: "io.molis.work", appVersion: "1.2.3" }, ownerSubjectId: "person-secret", runtimeInstanceId: "instance" },
    state: "ready",
    assembly: { fingerprint: "fp-1", slots: {
      "model-protocol": { state: "ready", implementation: "anthropic", version: "1", why: undefined, usedFallback: false },
      guardrail: { state: "unavailable", implementation: undefined, version: undefined, why: "没有实现", usedFallback: false },
    } as never },
    capabilityReport: { requested: ["network", "clock"], effective: ["network"], actual: { network: "present", clock: "undetermined", "process.spawn": "absent" } as never },
    ledgerFailures: [{ kind: "run-completed", seq: 7, code: "ledger.write_failed" }] as never,
  });
  assert.deepEqual(view.app, { app_id: "io.molis.work", app_version: "1.2.3" });
  assert.equal(view.fingerprint, "fp-1");
  assert.deepEqual(view.slots.map(slot => [slot.slot, slot.state, slot.why]), [["model-protocol", "ready", null], ["guardrail", "unavailable", "没有实现"]]);
  assert.deepEqual(view.host.not_present, [{ capability: "clock", state: "undetermined" }, { capability: "process.spawn", state: "absent" }]);
  assert.deepEqual(view.ledger_failures, [{ kind: "run-completed", seq: 7, code: "ledger.write_failed", detail: null }]);
  // Who owns the runtime is not the page's business.
  assert.doesNotMatch(JSON.stringify(view), /person-secret/);
});

test("diagnostics loads on expansion and shows the selected skill and role IDs and failure details", async () => {
  const packs = chinesePagePacks();
  const html = withPagePacks("zh", packs, () => renderAgentDiagnostics({ readText: pageTextForPacks("zh", packs) }));
  assert.match(html, /data-agent-diagnostics[^>]*><details class="mw-object-row__fold">/);
  assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
  const program = settingsClientAsset("/assets/molis-work-settings-diagnostics.js");
  assert.ok(program);
  const requests: string[] = [];
  const fold = new EventTarget() as EventTarget & {open: boolean};
  const node = () => ({
    style: {}, dataset: {}, textContent: "", children: [] as unknown[],
    append(...children: unknown[]) { this.children.push(...children); },
    replaceChildren(...children: unknown[]) { this.children = children; },
  });
  const body = node();
  const root = {dataset: {}, querySelector: (selector: string) => selector === "details" ? fold : body};
  const page = {
    location: {hash: ""},
    document: {
      documentElement: { lang: "zh" },
      querySelector: (selector: string) => selector === "[data-agent-diagnostics]" ? root : null,
      createElement: node, createTextNode: (text: string) => text,
    },
    async molisWorkRequest(path: string): Promise<AssistantDiagnostics> {
      requests.push(path);
      return { runtime: null, rounds: [{
        work_id: "work", work_title: "核对笔记", project_id: "project", session_id: null, run_id: "run",
        started_at: "2026-12-01T10:00:00Z", ended_at: null, phase: "failed", stop_reason: null, frozen: null, usage: null,
        materials: [
          { kind: "method", title: "归纳", explicit: true, method: { kind: "skill",
            ref: { source: { kind: "plugin", plugin_id: "notes" }, install_id: "local", skill_id: "summarize" } } },
          { kind: "method", title: "校对", explicit: true, method: { kind: "role", plugin_id: "notes", role_id: "proofreader" } },
        ],
        failures: [{ tool: "notes", target: "notes", state: "failed", summary: "read failed", detail: "missing notebook" }],
      }] };
    },
  };
  const realm = createContext(page);
  runInContext(pageTextScriptForPacks("zh", packs), realm);
  const { mount } = runInContext(settingsModule(program), realm);
  mount(page.document);
  mount(page.document);
  assert.deepEqual(requests, []);
  fold.open = true;
  fold.dispatchEvent(new Event("toggle"));
  await settle();
  assert.deepEqual(requests, ["/api/assistant/diagnostics"]);
  const report = JSON.stringify(body);
  assert.ok(report.includes("归纳（技能，手动添加，summarize）"));
  assert.ok(report.includes("校对（角色，手动添加，proofreader）"));
  // A generic summary must still be followed by the runtime's own words (BL-090).
  assert.match(report, /read failed · missing notebook/);
});
