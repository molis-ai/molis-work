import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import type {
  PluginContribution,
  PluginDefinition,
  PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { PluginRuntime, PluginSupervisor } from "@molis-ai/molis-work-plugin-runtime";

function view(pluginId: string, viewId: string): UiContribution {
  return {
    descriptor: {
      contribution_id: `${pluginId}.${viewId}`,
      kind: "primary-page",
      label: viewId,
      slots: [],
    },
    render: () => `<section data-view="${viewId}"></section>`,
  };
}

function appManifest(input: {
  id: string;
  provides?: string[];
  requires?: Array<{ capability_id: string }>;
}): PluginManifest {
  const requires = (input.requires ?? []).map((requirement) => ({
    ...requirement,
    reason: "测试依赖",
  }));
  return {
    plugin_uuid: input.id,
    name: input.id,
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [],
    capabilities: {
      provides: input.provides ?? [],
    },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: [`${input.id}.main`],
      views: [{ view_id: "main", slot: "stage", title: "Main" }],
    },
    ...(requires.length > 0 ? { requires } : {}),
  };
}

interface Probe {
  definition: PluginDefinition;
  starts: () => number;
}

function appPlugin(input: {
  id: string;
  provides?: string[];
  requires?: Array<{ capability_id: string }>;
  failUntil?: number;
  contribution?: (manifest: PluginManifest) => PluginContribution;
}): Probe {
  const manifest = appManifest(input);
  let starts = 0;
  const definition: PluginDefinition = {
    manifest,
    async start() {
      starts += 1;
      if (input.failUntil !== undefined && starts <= input.failUntil) {
        const error = new Error(`${input.id} 启动失败`) as Error & { code: string };
        error.code = "plugin_entry_failed";
        throw error;
      }
      if (input.contribution) return input.contribution(manifest);
      const contribution: PluginContribution = {
        views: [view(input.id, "main")],
      };
      return contribution;
    },
    async stop() {},
  };
  return { definition, starts: () => starts };
}

test("one Plugin's start failure leaves its siblings running and names a reason", async () => {
  const healthy = appPlugin({ id: "b18b7209-4389-4c3c-924a-2358dba8e101" });
  const broken = appPlugin({ id: "d6a9e730-9e41-4175-ac5a-0497c9a06aa7", failUntil: 1 });
  const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));

  const report = await supervisor.start([
    { definition: broken.definition },
    { definition: healthy.definition },
  ]);

  assert.deepEqual(report.running, ["b18b7209-4389-4c3c-924a-2358dba8e101"]);
  assert.equal(report.failed.length, 1);
  assert.equal(report.failed[0]?.plugin_id, "d6a9e730-9e41-4175-ac5a-0497c9a06aa7");
  assert.equal(report.failed[0]?.code, "plugin.executor_failed");
  assert.equal(report.failed[0]?.text_key, "workbench.project-plugin-stages.start-failed");
  assert.ok(supervisor.contribution("b18b7209-4389-4c3c-924a-2358dba8e101"));
  assert.equal(supervisor.contribution("d6a9e730-9e41-4175-ac5a-0497c9a06aa7"), null);
});

test("a sandbox plugin without confirmed grants stays uninstalled and asks for permission", async () => {
  const plugin = appPlugin({ id: "121b1545-a507-42e2-aed1-94452f9c228b" });
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  const report = await supervisor.start([{ definition: { ...plugin.definition, execution: "sandbox" } }]);
  assert.equal(report.failed.length, 1);
  assert.equal(report.failed[0]?.code, "plugin.consent_required");
  assert.equal(report.failed[0]?.text_key, "workbench.plugin-runtime.error.confirm-permissions");
  assert.equal(plugin.starts(), 0);
  assert.deepEqual(runtime.list(), []);
});

test("an explicit restart revives only its own Plugin and keeps siblings untouched", async () => {
  const healthy = appPlugin({ id: "b18b7209-4389-4c3c-924a-2358dba8e101" });
  const flaky = appPlugin({ id: "e9ca328c-838d-4a2a-9e2a-f30f12e87ef9", failUntil: 1 });
  const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));
  await supervisor.start([{ definition: flaky.definition }, { definition: healthy.definition }]);

  const healthyBefore = supervisor.state("b18b7209-4389-4c3c-924a-2358dba8e101");
  const restarted = await supervisor.restart("e9ca328c-838d-4a2a-9e2a-f30f12e87ef9");

  assert.equal(restarted.status, "running");
  assert.ok(supervisor.contribution("e9ca328c-838d-4a2a-9e2a-f30f12e87ef9"));
  assert.deepEqual(supervisor.state("b18b7209-4389-4c3c-924a-2358dba8e101"), healthyBefore);
  assert.equal(healthy.starts(), 1, "兄弟插件不应被重启牵连");
});

test("concurrent restarts of the same Plugin create exactly one new instance", async () => {
  const flaky = appPlugin({ id: "e9ca328c-838d-4a2a-9e2a-f30f12e87ef9", failUntil: 1 });
  const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));
  await supervisor.start([{ definition: flaky.definition }]);
  assert.equal(flaky.starts(), 1);

  const [left, right] = await Promise.all([
    supervisor.restart("e9ca328c-838d-4a2a-9e2a-f30f12e87ef9"),
    supervisor.restart("e9ca328c-838d-4a2a-9e2a-f30f12e87ef9"),
  ]);

  assert.equal(left.status, "running");
  assert.deepEqual(left, right);
  assert.equal(flaky.starts(), 2, "并发重启只应产生一次新的启动");
});

test("restarting a running Plugin stops it first and does not spend the recovery budget", async () => {
  const plugin = appPlugin({ id: "33e5e462-f62b-4f9c-966f-8a939bda1393" });
  const runtime = new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS });
  const supervisor = new PluginSupervisor(runtime);
  await supervisor.start([{ definition: plugin.definition }]);

  for (let round = 0; round < 4; round += 1) {
    const state = await supervisor.restart("33e5e462-f62b-4f9c-966f-8a939bda1393");
    assert.equal(state.status, "running", `第 ${round + 1} 次重启应仍然成功`);
  }
  assert.equal(plugin.starts(), 5);
  const installId = supervisor.state("33e5e462-f62b-4f9c-966f-8a939bda1393")?.install_id;
  assert.ok(installId);
  assert.equal(runtime.get(installId).recovery_count, 0, "显式重启不应消耗崩溃恢复额度");
});

test("a Plugin blocked by an unsatisfied dependency never starts and is not reported as failed", async () => {
  const dependent = appPlugin({
    id: "42243287-7395-4fe3-89ec-cf945dcbcceb",
    requires: [{ capability_id: "missing.v1" }],
  });
  const independent = appPlugin({ id: "3177db20-0482-4a82-baae-7377c3f45eec" });
  const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));

  const report = await supervisor.start([
    { definition: dependent.definition },
    { definition: independent.definition },
  ]);

  assert.deepEqual(report.running, ["3177db20-0482-4a82-baae-7377c3f45eec"]);
  assert.deepEqual(report.failed, []);
  assert.equal(report.blocked.length, 1);
  assert.equal(report.blocked[0]?.plugin_id, "42243287-7395-4fe3-89ec-cf945dcbcceb");
  assert.equal(report.blocked[0]?.code, "plugin.capability_missing");
  assert.equal(report.blocked[0]?.text_key, "workbench.plugin-runtime.error.dependency-unavailable");
  assert.equal(dependent.starts(), 0, "被阻塞的插件不应被执行");
});

test("B-10 independent Plugins start concurrently and a dependent waits only for its own provider", async () => {
  const providerId = "5d7f2a64-6c1b-4b39-9a51-0f3f4d2b8a11", siblingId = "8e0c1b52-2f7a-4a6e-b1d3-7c9e4a5f6b22";
  const dependentId = "a1b2c3d4-0e1f-4a2b-8c3d-4e5f6a7b8c33";
  const begun: string[] = [];
  const releases = new Map<string, () => void>();
  const gated = (id: string, input: Partial<Parameters<typeof appPlugin>[0]> = {}): Probe => {
    const probe = appPlugin({ id, ...input });
    const start = probe.definition.start.bind(probe.definition);
    probe.definition.start = async (context) => {
      begun.push(id);
      await new Promise<void>((resolve) => { releases.set(id, resolve); });
      return await start(context);
    };
    return probe;
  };
  const provider = gated(providerId, { provides: ["probe.capability"] });
  const sibling = gated(siblingId);
  const dependent = gated(dependentId, { requires: [{ capability_id: "probe.capability" }] });
  const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));

  const report = supervisor.start([{ definition: dependent.definition }, { definition: sibling.definition }, { definition: provider.definition }]);
  const until = async (done: () => boolean) => { while (!done()) await new Promise((resolve) => setImmediate(resolve)); };
  await until(() => releases.has(providerId) && releases.has(siblingId));
  assert.deepEqual([...begun].sort(), [providerId, siblingId].sort(), "互不依赖的插件应同时开始启动，依赖方还不能开始");

  releases.get(siblingId)!();
  await until(() => supervisor.state(siblingId)?.status === "running");
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dependent.starts(), 0, "依赖方只等自己的提供方，不因无关插件启动完成而开始");
  assert.equal(releases.has(dependentId), false);

  releases.get(providerId)!();
  await until(() => releases.has(dependentId));
  assert.equal(supervisor.state(providerId)?.status, "running", "依赖方开始时它的提供方已在运行");
  releases.get(dependentId)!();
  assert.deepEqual((await report).running, [providerId, siblingId, dependentId].sort());
});

test("a Plugin that does not deliver its declared views fails to start", async () => {
  const unredeemed = appPlugin({
    id: "a53a1df4-da48-4730-bbf3-ab2164d20c50",
    contribution: () => ({ views: [] }),
  });
  const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));
  const report = await supervisor.start([{ definition: unredeemed.definition }]);

  assert.deepEqual(report.running, []);
  assert.equal(report.failed[0]?.code, "plugin.contribution_unredeemed");
  assert.equal(report.failed[0]?.plugin_id, unredeemed.definition.manifest.plugin_uuid);
  assert.equal(report.failed[0]?.text_key, "common.error.invalid");
});

test("a Plugin cannot contribute a view its Manifest never declared", async () => {
  const smuggler = appPlugin({
    id: "c55c5778-d23e-4efb-9e00-6bc5dd8b601e",
    contribution: (manifest) => ({
      views: [view(manifest.plugin_uuid, "main"), view(manifest.plugin_uuid, "extra")],
    }),
  });
  const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));
  const report = await supervisor.start([{ definition: smuggler.definition }]);

  assert.deepEqual(report.running, []);
  assert.equal(report.failed[0]?.plugin_id, smuggler.definition.manifest.plugin_uuid);
  assert.equal(report.failed[0]?.code, "plugin.contribution_unredeemed");
  assert.equal(report.failed[0]?.text_key, "common.error.invalid");
});

test("RAC-637 a Plugin names no owner for a view: not another Plugin's, and not its own either (the platform fills it from the Manifest)", async () => {
  const claiming = (claimed: (id: string) => string) => {
    const id = "52129916-dcd6-4472-8b99-06b19ab2c7e3";
    return appPlugin({
      id,
      contribution: () => {
        const own = view(id, "main");
        return { views: [{ ...own, descriptor: { ...own.descriptor, plugin_id: claimed(id) } } as UiContribution] };
      },
    });
  };
  for (const claimed of [() => "ff0cb7d5-aabc-430a-8cfa-59592775b0fa", (id: string) => id]) {
    const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));
    const report = await supervisor.start([{ definition: claiming(claimed).definition }]);
    assert.deepEqual(report.running, []);
    assert.equal(report.failed[0]?.plugin_id, "52129916-dcd6-4472-8b99-06b19ab2c7e3");
    assert.equal(report.failed[0]?.code, "plugin.contribution_unredeemed");
    assert.equal(report.failed[0]?.text_key, "common.error.invalid");
  }
  // Without the field the same view is what the Manifest declared, and the plugin starts.
  const honest = appPlugin({ id: "04c92d99-2cca-4817-bd36-0fec50594c30", contribution: () => ({ views: [view("04c92d99-2cca-4817-bd36-0fec50594c30", "main")] }) });
  const supervisor = new PluginSupervisor(new PluginRuntime(undefined, undefined, { owners: ISOLATED_OWNERS }));
  assert.equal((await supervisor.start([{ definition: honest.definition }])).running.length, 1);
});
