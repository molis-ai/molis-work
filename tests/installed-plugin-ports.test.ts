import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import assert from "node:assert/strict";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { serviceAction, servicesCode } from "./fixtures/code-package-services.js";
import { installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";

test("a running project receives a process item published through a newly installed package's output port", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const publish = serviceAction("fixture.publish");
  const type = { artifact_type_id: "field.measurement", schema_version: 1 };
  assert.equal(await h.operation("publish"), undefined);

  await h.install(codeBundle(undefined, (files, manifest) => {
    manifest.actions = [publish];
    manifest.permissions = [{ permission: "artifact:write", reason: "Publish field measurements" }];
    manifest.process_items = { produces: [type], consumes: [] };
    manifest.ports = { inputs: [], outputs: [{ port: "reading", ...type }] };
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [publish.capability_id]: `
      services.outputs.publish({ port: "reading", content: { kind: "inline", payload: input } });
      return services.outputs.reference("reading");` });
  }));

  const payload = { temperature: 17 };
  const action = await h.operation("publish");
  assert.ok(action);
  const reference = await h.client.invoke(h.person, action, payload) as ArtifactReference;
  const item = await h.host.withProject(h.reference, runtime =>
    runtime.processItems.query.getArtifactVersion(h.reference.project_id, reference));
  assert.ok(item);
  assert.deepEqual(reference, { version_uuid: item.version_uuid });
  assert.equal(item.producer_plugin_id, PACKAGE_PLUGIN_ID);
  assert.equal(item.artifact_type_id, type.artifact_type_id);
  assert.deepEqual(item.payload, payload);
});
