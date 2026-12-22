import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION, publishingActions } from "@molis-ai/molis-work-contracts/services/placement";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openTestHome } from "./test-home.js";

/** For tests of unrelated actions that start a complete provider with no pinned objects. */
const unexpected = (): never => assert.fail("this action must not pin or load a fixed version");
export const emptyFixedVersions: PluginFixedVersionsClient = {
  fix: unexpected, open: unexpected, readJson: unexpected, matchesJson: unexpected, get: () => null, list: () => [], latest: () => new Map(),
  getCopyReceipt: () => null, recordCopyReceipt: unexpected,
};

/** Integration across the personal and project ExtensionHost instances, real version store and publishing permissions. */
export async function publishingProject(t: TestContext, manifest: PluginManifest, ...peers: PluginManifest[]) {
  const { home, host, createProject } = await openTestHome(t);
  const plugins = [manifest, ...peers];
  const { reference } = await createProject("Destination", plugins.map(p => p.plugin_uuid));
  const space = await host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: home }, async catalog => {
    const personal = await catalog.ensurePersonalSpace();
    for (const { plugin_uuid } of plugins) catalog.addProjectPlugin({ project_id: personal.project_id, plugin_id: plugin_uuid, actor_id: LOCAL_PERSON_ACTOR_ID });
    return personal;
  });
  const person = await host.localPersonContext(reference);
  const permissions = [...new Set([...person.permissions, PLACEMENT_READ_PERMISSION, PLACEMENT_WRITE_PERMISSION,
    ...plugins.flatMap(plugin => plugin.permissions.map(p => p.permission))])];
  const at = (ref: typeof reference) => bindActionClient(host.actionClient(ref), () => ({ ...person, project_id: ref.project_id, permissions }));
  const personal = at(molisWorkHostProjectReference({ databasePath: space.database_path, projectId: space.project_id }));
  const project = at(reference);
  const me = bindActionClient(host.homeActionClient(), () => ({ ...person, project_id: null, permissions }));
  const project_id = reference.project_id;
  async function publish(kind: string, id: string) {
    const subject = { kind, id };
    const send = () => me.invoke(publishingActions.publish, { subject, to_partition_ids: [project_id] });
    const { publication, targets } = await send();
    const target = targets[0]!;
    assert.equal(target.error_code, null);
    assert.ok(target.reference_id);
    const here = { project_id, reference_id: target.reference_id };
    const repeated = await send();
    assert.equal(repeated.publication.version.asset_uuid, publication.version.asset_uuid);
    assert.equal(repeated.targets[0]!.reference_id, target.reference_id);
    const opened = await me.invoke(publishingActions.open, here);
    assert.equal(opened.generic, false);
    assert.ok(!JSON.stringify(opened).includes(id), "no personal object ID reaches the project");
    const save = async () => {
      const input = { ...here, version_uuid: opened.version.version.asset_uuid, request_id: randomUUID() };
      const copy = await me.invoke(publishingActions.saveCopy, input);
      assert.equal(copy.object.project_id, project_id);
      assert.deepEqual(copy.open, { project_id, surface: manifest.plugin_uuid, id: copy.object.id });
      assert.notEqual(copy.object.id, id);
      assert.equal((await me.invoke(publishingActions.saveCopy, input)).object.id, copy.object.id);
      return copy.object.id;
    };
    return { here, file: opened.file, save, version_uuid: publication.version.asset_uuid };
  }
  return { personal, project, publish, me, project_id, home, host };
}
