import assert from "node:assert/strict";
import { existingPartitionPluginHost, openPartitionPluginDatabase, partitionPluginScope, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ownerVersionRegistration } from "@molis-ai/molis-work-module-artifacts";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { pluginFixedVersionsFor } from "../../apps/local-host/dist/plugin-fixed-versions.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";

/** What a saved report says of itself: the round it is of, its title and its body. */
export interface KeptCodingReport { session_id: string; run_id: string; title: string; body_markdown: string }

/**
 * Who saves it (the person, by default), and the project's 成果库 to index it into right away, as the Host does when it serves Coding
 * (`registered` in plugin-host-services.ts); without one, the library picks the version up when it next rebuilds.
 */
export interface KeepCodingReportOptions { owner?: string; library?: { commands: { registerVersion(input: ReturnType<typeof ownerVersionRegistration>): unknown } } }

/**
 * Coding keeps a fixed report as it does when the person saves one (batch 111): a version of its session, through its own
 * `services.fixedVersions`, inside a call of its save action. Coding must have started in the partition already (its first use starts it).
 */
export async function keepCodingReport(home: string, partitionId: string, permissions: () => UnifiedPermissionService | undefined,
  report: KeptCodingReport, { owner = "web-user", library: index }: KeepCodingReportOptions = {}): Promise<{ version_uuid: string }> {
  const CODING = builtinPluginUuid("coding");
  const record = pluginInstallRecords(existingPartitionPluginHost(home)!.installDb()).get(CODING);
  assert.ok(record, "Coding is installed and has started in the project");
  const scope = partitionPluginScope(home, partitionId, CODING, record.install_id);
  const requireGrant = (permission: string) => assert.ok(record.grants.includes(permission), permission);
  const library = openPartitionPluginDatabase(scope, home, codingManifest, requireGrant, record);
  try {
    const fixed = pluginFixedVersionsFor({ homeDirectory: home, partitionId, manifest: codingManifest,
      context: { ...record, project_id: partitionId, provider_id: CODING, requireGrant }, connections: library.fixedVersions!, database: library.client,
      permissions, assertActive() {}, record: () => ({ ...record, state: "running" }),
      registered: (partition, _reference, version) => { if (partition === partitionId) index?.commands.registerVersion(ownerVersionRegistration({ project_id: partition,
        owner_plugin_id: CODING, owner_binding_signature: CODING, version })); } })!;
    const save = codingManifest.actions!.find(action => action.capability_id === "coding.reports.save")!;
    const caller = { actor_id: owner, project_id: partitionId, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
      permissions: [...save.action.permissions], async beforeEffect() {} };
    const { version } = await runInPluginAction({ ...record, caller, definition: save }, () => fixed.fix({ object_kind: "coding_session", object_id: report.session_id,
      source_revision: report.run_id, artifact_type_id: "coding.report.v1", schema_version: 1, title: report.title,
      content: { json: { title: report.title, run_id: report.run_id, source: { session_id: report.session_id }, body_markdown: report.body_markdown } } }));
    return { version_uuid: version.version_uuid };
  } finally { library.close(); }
}
