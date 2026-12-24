import assert from "node:assert/strict";
import test from "node:test";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { defineWorkEventsAction, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryItem } from "@molis-ai/molis-work-contracts/services/memory";
import { createHomeEventReader, createHomeEventHandlers, homeEventActions, type HomeEventsResult } from "../apps/local-host/dist/home-actions.js";
import { memoryWorkEvents } from "../apps/local-host/dist/memory/memory-plugin-scene.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";

installHostUiText();
const window = { from: "2026-12-01T00:00:00Z", now: "2026-12-09T12:00:00Z", to: "2026-12-12T00:00:00Z" };
const caller: ActionCallContext = { actor_id: "person", principal: { kind: "human", entry: "workbench" }, audience: "user", project_id: "project", permissions: [] };

test("BL-home-recent-coverage any source declares its own event types; old active, future and undeclared events remain off Recent", async () => {
  const query = defineWorkEventsAction("third-party.events", ["note"], "Notes", [], ["saved"]);
  const event = (event_id: string, event_kind?: string, occurred_at = window.now): WorkEvent => ({ event_id, ...(event_kind ? { event_kind } : {}), occurred_at,
    subject: { kind: "note", id: event_id }, title: event_id, summary: "", content: "", facts: [], placement: "active", category: "personal", needs_attention: false, open: null });
  const rig = createIsolatedPluginHarness({ defaultCaller: caller, plugins: [{ id: "example", actions: [{ ...query,
    provider: { provider_id: "example", plugin_id: "example", kind: "plugin", title: "Notes" }, availability: { available: true } }],
    invoke: () => ({ source: { surface: "notes", title: "Notes", icon: "note" }, events: [event("saved", "saved"), event("other", "other"), event("no-kind"),
      event("old", "saved", "2020-01-01T00:00:00Z"), event("future", "saved", "2026-12-10T00:00:00Z")] }) }] });
  const handler = createHomeEventHandlers(rig.actions, { capability_id: "no-recommendations" }).find(item => item.capability_id === homeEventActions.events.capability_id)!;
  const result = await handler.handle({ ...caller, beforeEffect: async () => {} }, window) as HomeEventsResult;
  assert.deepEqual(result.events.filter(event => event.recent).map(event => event.event_id), ["saved"]);
  assert.equal(result.events.length, 5, "the work-line events are still available");
});

test("memory events contain only active current-space entries in the window and open the correct management page", () => {
  const item = (memory_id: string, changes: Partial<MemoryItem> = {}): MemoryItem => ({ memory_id, version: 1, spaces: ["project"],
    character_id: null, character_title: null, kind: "fact", text: "Keep the original wording", source: "person", basis: null,
    origin: "Person", evidence: [], applies: {}, state: "active", state_reason: null, expires_at: null, approved_by: null,
    plugin_id: null, created_at: window.now, updated_at: window.now, last_used: null, ...changes } as MemoryItem);
  const items = [item("current"), item("other", { spaces: ["other"] }), item("both", { spaces: ["other", "project"] }), item("everywhere", { spaces: ["*"] }),
    item("personal-space", { spaces: [PERSONAL_SPACE_PROJECT_ID] }),
    item("disabled", { state: "disabled" }), item("old", { updated_at: "2020-01-01T00:00:00Z" })];
  const project = memoryWorkEvents(items, "project", window).events;
  assert.deepEqual(project.map(event => [event.subject.id, event.event_kind, event.title, event.open?.surface]),
    ["current", "both"].map(id => [id, "entry-written", "Keep the original wording", "project-settings"]));
  // The personal space is a plain partition: it shows its own partition memory, never the person-level entries that follow the person.
  assert.deepEqual(memoryWorkEvents(items, PERSONAL_SPACE_PROJECT_ID, window).events.map(event => [event.subject.id, event.open?.surface]),
    [["personal-space", "project-settings"]]);
});


test("Recent never invokes an undeclared slow work-line source, while the complete reader still does", async () => {
  const recent = defineWorkEventsAction("fast.events", ["note"], "Fast", [], ["saved"]);
  const slow = defineWorkEventsAction("slow.events", ["note"], "Slow", []);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let slowReads = 0;
  const empty = { source: { surface: "notes", title: "Notes", icon: "note" }, events: [] };
  const rig = createIsolatedPluginHarness({ defaultCaller: caller, plugins: [
    { id: "fast", actions: [{ ...recent, provider: { provider_id: "fast", plugin_id: "fast", kind: "plugin", title: "Fast" }, availability: { available: true } }], invoke: () => empty },
    { id: "slow", actions: [{ ...slow, provider: { provider_id: "slow", plugin_id: "slow", kind: "plugin", title: "Slow" }, availability: { available: true } }], invoke: async () => { slowReads++; entered.resolve(); await release.promise; return empty; } },
  ] });
  try {
    const result = await createHomeEventReader(rig.actions, undefined, undefined, true)(caller, window);
    assert.deepEqual(result.issues, []); assert.equal(slowReads, 0);
    const complete = createHomeEventReader(rig.actions)(caller, window);
    await entered.promise; assert.equal(slowReads, 1); release.resolve(); await complete;
  } finally { release.resolve(); }
});
