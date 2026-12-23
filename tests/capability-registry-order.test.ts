import assert from "node:assert/strict";
import test from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { CapabilityRegistry } from "@molis-ai/molis-work-kernel";

const makeAction = (
  capability_id: string,
  provider_id?: string,
  project_id?: string,
): ActionDefinition<void, void> => ({
  capability_id,
  operation: "query",
  action: {
    title: capability_id,
    description: capability_id,
    kind: "query",
    effect: "read",
    scope: "project",
    permissions: [],
    audiences: ["user"],
    subject_kinds: [],
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", properties: {} },
  },
  ...(provider_id
    ? {
        action_provider: {
          kind: "plugin" as const,
          provider_id,
          title: provider_id,
          plugin_id: provider_id,
          ...(project_id ? { project_id } : {}),
        },
      }
    : {}),
});

test("CapabilityRegistry.descriptors orders prefix-related capability IDs in exact code-unit order without separator skew", () => {
  const registry = new CapabilityRegistry<unknown>();
  const ids = [
    "test.other.100",
    "test.other.10",
    "test.other.1",
    "test.other.2",
    "test.other.20",
    "a.b_c",
    "a.bZ",
    "a.b0",
    "a.b.c",
    "a.b",
  ];
  for (const id of ids) registry.register(makeAction(id), () => {});

  const listed = registry.descriptors().map(item => item.capability_id);
  assert.deepEqual(listed, [...ids].sort(), "descriptors must match pure UTF-16 code-unit order on capability_id");
});

test("CapabilityRegistry.descriptors groups shared capability IDs by provider_id then project_id in code-unit order", () => {
  const registry = new CapabilityRegistry<unknown>();
  const registrations: Array<[string, string | undefined, string | undefined]> = [
    ["notes.list", "provider-100", "proj-2"],
    ["notes.list", "provider-10", "proj-10"],
    ["notes.list", "provider-10", "proj-2"],
    ["notes.list", "provider-1", undefined],
    ["notes.list", "provider-10", "proj-100"],
    ["notes.list", "provider-2", "proj-1"],
    ["notes.list.extra", "provider-0", "proj-1"],
  ];
  for (const [id, provider, project] of registrations) {
    registry.register(makeAction(id, provider, project), () => {});
  }

  const ordered = registry.descriptors().map(item => [
    item.capability_id,
    item.action_provider?.provider_id ?? null,
    item.action_provider?.project_id ?? null,
  ]);
  assert.deepEqual(ordered, [
    ["notes.list", "provider-1", null],
    ["notes.list", "provider-10", "proj-10"],
    ["notes.list", "provider-10", "proj-100"],
    ["notes.list", "provider-10", "proj-2"],
    ["notes.list", "provider-100", "proj-2"],
    ["notes.list", "provider-2", "proj-1"],
    ["notes.list.extra", "provider-0", "proj-1"],
  ]);
});
