import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { AgentCapabilityWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantActivity } from "@molis-ai/molis-work-contracts/services/assistant";
import { agentToolActivityKind } from "@molis-ai/molis-work-service-agent-host/testing";
import { presentActivity } from "../apps/local-host/src/assistant/assistant-service.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";

// STF-10 (specs/archive/spatial-transfer): what the Assistant did in a plugin says where it went from and to, and the page showing that
// conversation draws it, with restraint (D-5).

const TODO = randomUUID(), PAGES = randomUUID();
const plugin = (plugin_id: string) => ({ kind: "plugin", plugin_id }), composer = { kind: "assistant-composer" };

test("T-23 T-24 a read or write a plugin completed carries where it went; an unfinished, refused or platform step does not", () => {
  const provider = (title: string, plugin_id?: string) => ({ provider_id: title, kind: plugin_id ? "plugin" as const : "system" as const, title, ...(plugin_id ? { plugin_id } : {}) });
  const capabilities: Record<string, AgentCapabilityWords> = {
    "todo.create": { title: "新建待办", provider: provider("待办", TODO) },
    "pages.read": { title: "读文档", provider: provider("文档", PAGES) },
    "memory.read": { title: "读记忆", provider: provider("记忆") },
  };
  const step = (name: string, target: string, state: "started" | "completed" | "failed") => ({ call_id: `${target}:${state}`, name, activity_kind: agentToolActivityKind(name), target, capability: capabilities[target]!, state, summary: "", at: null });
  const hints = presentActivity([
    step("read-capability", "pages.read", "completed"), step("change-capability", "todo.create", "completed"),
    step("change-capability", "todo.create", "started"), step("change-capability", "todo.create", "failed"),
    step("read-capability", "memory.read", "completed"),
  ]);
  assert.deepEqual(hints.map(item => item.verb), ["read", "change", "change", "change", "read"], "the steps are business reads and writes");
  assert.deepEqual(hints.map(item => item.transfer_hint), [{ from: plugin(PAGES), to: composer }, { from: composer, to: plugin(TODO) }, undefined, undefined, undefined]);
});

test("D-5 the page flies each write, one read for each plugin in a round and only while the conversation is open, and a task just handed out", async () => {
  const asked: unknown[] = [];
  let open = true;
  const document = { dispatchEvent(event: { type: string; detail: unknown }) { assert.equal(event.type, "molis-work:transfer-animate"); asked.push(JSON.parse(JSON.stringify(event.detail))); return true; } };
  const CustomEvent = class { type: string; detail: unknown; constructor(type: string, init: { detail: unknown }) { this.type = type; this.detail = init.detail; } };
  const flights = assistantModule("flights", { document, CustomEvent, queueMicrotask, CSS: { escape: (text: string) => text } })
    .conversationFlights({ thread: { querySelector: () => null }, open: () => open });
  const take = () => asked.splice(0).map(request => { const { coalesceKey: _key, ...rest } = request as Record<string, unknown>; return rest; });
  const read = (target: string): AssistantActivity => ({ call_id: target, verb: "read", target, state: "completed", transfer_hint: { from: plugin(PAGES), to: composer } } as AssistantActivity);
  const write = (target: string): AssistantActivity => ({ call_id: target, verb: "change", target, state: "completed", transfer_hint: { from: composer, to: plugin(TODO) } } as AssistantActivity);

  flights.step("run-1", read("文档 · 甲")); flights.step("run-1", read("文档 · 乙")); flights.step("run-2", read("文档 · 丙"));
  assert.deepEqual(take(), [{ from: plugin(PAGES), to: composer, snapshot: { title: "文档 · 甲" } }, { from: plugin(PAGES), to: composer, snapshot: { title: "文档 · 丙" } }]);
  flights.step("run-2", write("待办 · 一")); flights.step("run-2", write("待办 · 二"));
  assert.equal(take().length, 2, "every write is shown");
  flights.step("run-2", { call_id: "x", verb: "change", target: "记忆", state: "completed" } as AssistantActivity);
  open = false;
  flights.step("run-3", read("文档 · 丁")); flights.step("run-3", write("待办 · 三"));
  assert.deepEqual(take(), [{ from: composer, to: plugin(TODO), snapshot: { title: "待办 · 三" } }], "with the conversation put away only a write is shown");

  open = true;
  const task = (work_id: string) => ({ work_id, title: "任务 " + work_id, state: "running", follow_ups: 0, created_at: "2026-12-18T00:00:00.000Z" });
  flights.tasks("work", [task("a")], true); await Promise.resolve();
  assert.deepEqual(take(), [], "the tasks of a conversation just opened are history");
  flights.tasks("work", [task("a"), task("b")], true); await Promise.resolve();
  assert.deepEqual(take(), [{ from: composer, to: { kind: "background-tasks" }, snapshot: { title: "任务 b" } }]);
  flights.tasks("other", [task("c")], true); await Promise.resolve();
  assert.deepEqual(take(), [], "another conversation's tasks are its history");
});
