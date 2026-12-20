import assert from "node:assert/strict";
import test from "node:test";
import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { installStageContext } from "./fixtures/stage-context.js";

test("a package requests project facts and linked versions as itself, under the current grant", { timeout: 60_000 }, async t => {
  let onCatalog: (() => Promise<void>) | undefined;
  const configure = MolisWorkLocalHost.prototype.configurePersonalPlanning;
  t.mock.method(MolisWorkLocalHost.prototype, "configurePersonalPlanning", function (this: MolisWorkLocalHost, ...args: Parameters<typeof configure>) {
    const run = configure.apply(this, args);
    const withCatalog: ReturnType<typeof configure> = async (options, operation) => {
      const pending = onCatalog;
      onCatalog = undefined;
      await pending?.();
      return run(options, operation);
    };
    return withCatalog;
  });
  const home = await serveHomeRuntime(t);
  const goals = builtinPluginUuid("goals"), pages = builtinPluginUuid("pages");
  const project = await home.project("Page context", [goals, pages]);
  const { project_id, reference } = project;
  const selected = await installStageContext(home.host, reference, "report");
  const read = async () => {
    const response = await home.request(`/projects/${project_id}/api/stage/${PACKAGE_PLUGIN_ID}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const { page } = await response.json() as { page: UiPageData };
    assert.deepEqual(page.data, { artifact_subject_id: "A" });
    assert.ok(page.context);
    assert.ok(page.context.creatable_kinds.some(item => item.plugin_id === pages));
    assert.ok(page.context.artifacts);
    return page.context.artifacts;
  };
  const visible = await read();
  assert.deepEqual(visible.items.map(item => [item.version_uuid, item.selected?.title]), [[selected, "Report A"]]);
  assert.ok(!JSON.stringify(visible).includes("not part of the card"));
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id };
  const service = home.host.permissions!.service;
  const deny = () => service.recordGrant(me, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "plugin:" + PACKAGE_PLUGIN_ID,
    capability: "action:" + artifactsActions.subjectEmbeds.capability_id, origin: "explicit_grant", effect: "deny" });
  const denied = await deny();
  const hidden = await read();
  assert.ok(hidden.unavailable);
  assert.deepEqual(hidden.items, []);
  assert.ok(!JSON.stringify(hidden).includes(selected));
  await service.revoke(me, denied.grantId);
  assert.deepEqual(await read(), visible);

  // Change the grant at the directory read between the successful action and the HTTP reply.
  const actionClient = home.host.actionClient.bind(home.host);
  let revoked: string | undefined;
  t.mock.method(home.host, "actionClient", (...args: Parameters<typeof actionClient>) => {
    const api = actionClient(...args);
    return { ...api, async invoke(...call: Parameters<typeof api.invoke>) {
      const result = await api.invoke(...call);
      if (call[1].capability_id === artifactsActions.subjectEmbeds.capability_id) {
        onCatalog = async () => { revoked = (await deny()).grantId; };
      }
      return result;
    } };
  });
  const late = await home.request(`/projects/${project_id}/api/stage/${PACKAGE_PLUGIN_ID}`);
  assert.ok(revoked, "the directory read followed the authorized action");
  assert.equal(late.status, 403);
  assert.ok(!(await late.text()).includes(selected), "a revoked version cannot leave in a pending reply");
  await service.revoke(me, revoked);
});
