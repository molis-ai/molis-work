import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { servicePermission } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginDefinition, PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { partitionOwnerFiles, partitionOwnerFilesProbe, withPartitionLibrary } from "./fixtures/partition-plugin-fixture-b.js";
import { grantOwnerFiles, ownerFilesProbe } from "./fixtures/plugin-owner-files.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";

// The probes are per-partition plugins (batch 109-3: no Home runtime runs an ordinary plugin; a per-partition instance has files of its own
// in its partition, `partitionOwnerFiles`), called as the person in their project.

test("SHF-IO-S04 wrong action operation, missing declared/caller permission and another installation cannot use this client", async t => {
  const probe = partitionOwnerFilesProbe(), other = partitionOwnerFilesProbe("foreignowner");
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry(), other.entry()] } });
  const { space, root } = await partitionOwnerFiles(f, probe); await grantOwnerFiles(f.host, space, other);
  const client = probe.client(), actions = f.host.actionClient(space.reference), caller = probe.caller(space.project_id), otherCaller = other.caller(space.project_id);
  for (const action of [probe.queryWrite, probe.undeclared]) await assert.rejects(actions.invoke(caller, action, {}), { code: "actions.forbidden" });
  await assert.rejects(actions.invoke({ ...caller, permissions: [probe.read] }, probe.writeAction, {}), { code: "actions.forbidden" });
  other.behavior.write = () => client.write(writer => writer.mkdir("documents"));
  other.behavior.read = () => client.list("documents");
  await assert.rejects(actions.invoke(otherCaller, other.writeAction, {}), { code: "actions.forbidden" });
  await assert.rejects(actions.invoke(otherCaller, other.readAction, {}), { code: "actions.forbidden" });
  assert.equal(existsSync(root), false);
});

test("SHF-IO-S05 writer return, throw, microtask, later valid action and expired inherited ALS never extend authority", async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { run, root, space } = await partitionOwnerFiles(f, probe), unhandled: unknown[] = [], escaped: PluginOwnerFilesWriter[] = [];
  const observe = (error: unknown) => unhandled.push(error); process.on("unhandledRejection", observe); t.after(() => { process.off("unhandledRejection", observe); });
  await run.write(writer => { escaped.push(writer); writer.writeFile("catalog.json", Buffer.from("original"), "create"); });
  assert.throws(() => escaped[0]!.removeTree("catalog.json"), { code: "actions.expired" });
  await assert.rejects(run.write(() => escaped[0]!.removeTree("catalog.json")), { code: "actions.expired" });
  const expected = new Error("callback failure");
  await assert.rejects(run.write(writer => { escaped.push(writer); throw expected; }), error => error === expected);
  assert.throws(() => escaped[1]!.removeTree("catalog.json"), { code: "actions.expired" });
  // A code package's callback answers across the ExtensionHost, so it may be async (X-2a ③): the writer lives until the callback settles
  // and every call in it checks the original caller again. Written after its await while the caller stands; gone once the callback has
  // resolved or rejected. The endings during the await are the loop below.
  await run.write(async writer => {
    escaped.push(writer); await Promise.resolve();
    writer.writeFile("documents/after-await", Buffer.from("caller still stands"), "create");
  });
  assert.throws(() => escaped[2]!.removeTree("catalog.json"), { code: "actions.expired" });
  await assert.rejects(run.write(async writer => { escaped.push(writer); await Promise.resolve(); throw expected; }), error => error === expected);
  assert.throws(() => escaped[3]!.removeTree("catalog.json"), { code: "actions.expired" });
  // A callback that never settles, from a write the action does not wait for: nothing ends the writer, but the action is over. What the
  // callback left waiting runs in that call, whose original caller refuses it (the call has ended: actions.expired); another valid action,
  // or code outside every action, is not that writer's call (actions.forbidden).
  const actions = f.host.actionClient(space.reference), begun = deferred(), release = deferred(), leftDone = deferred();
  let fromLeft: unknown;
  probe.behavior.write = async client => {
    void client.write(async writer => {
      escaped.push(writer);
      void release.promise.then(() => { try { writer.removeTree("catalog.json"); } catch (error) { fromLeft = error; } finally { leftDone.resolve(); } });
      begun.resolve(); await new Promise<never>(() => {});
    });
    await begun.promise; return "returned";
  };
  assert.equal(await actions.invoke(probe.caller(space.project_id), probe.writeAction, {}), "returned");
  release.resolve(); await leftDone.promise;
  assert.ok(fromLeft instanceof ActionError); assert.equal(fromLeft.code, "actions.expired");
  assert.throws(() => escaped[4]!.removeTree("catalog.json"), { code: "actions.forbidden" });
  probe.behavior.write = () => { escaped[4]!.removeTree("catalog.json"); return "removed"; };
  await assert.rejects(actions.invoke(probe.caller(space.project_id), probe.writeAction, {}), { code: "actions.forbidden" });
  assert.deepEqual(unhandled, []);
  const fire = deferred(), timerFinished = deferred(); let afterAction: unknown;
  probe.behavior.read = client => {
    void fire.promise.then(() => { try { client.read("catalog.json"); } catch (error) { afterAction = error; } finally { timerFinished.resolve(); } });
    return "scheduled";
  };
  assert.equal(await f.host.actionClient(space.reference).invoke(probe.caller(space.project_id), probe.readAction, {}), "scheduled");
  fire.resolve(); await timerFinished.promise;
  assert.ok(afterAction instanceof ActionError); assert.equal(afterAction.code, "actions.expired");
  assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "original");
  assert.equal(readFileSync(join(root, "documents/after-await"), "utf8"), "caller still stands");
});

// Each way the original call can end while an async writer callback awaits (X-2a ③): the call after the await is refused, nothing it would
// change changes, and the writer is gone once the callback has settled. What the callback wrote before the await stays where it was written,
// as a sync callback's earlier writes stay when it throws: each writer call is its own effect, and nothing claims to roll them back.
for (const ending of ["cancel", "caller-revoke", "stop", "revoke", "uninstall"] as const) {
  test(`SHF-IO-S05 ${ending} while an async writer callback awaits refuses the calls after it; what it wrote before stays`, { timeout: 30_000 }, async t => {
    const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
    const { platform, install, run, root, space } = await partitionOwnerFiles(f, probe), unhandled: unknown[] = [];
    const observe = (error: unknown) => unhandled.push(error); process.on("unhandledRejection", observe); t.after(() => { process.off("unhandledRejection", observe); });
    await run.write(writer => writer.writeFile("catalog.json", Buffer.from("original"), "create"));
    const paused = deferred(), release = deferred(), abort = new AbortController();
    let allowed = true, late: unknown, escaped: PluginOwnerFilesWriter | undefined;
    probe.behavior.write = client => client.write(async writer => {
      escaped = writer;
      writer.writeFile("documents/legal", Buffer.from("before await"), "create");
      paused.resolve(); await release.promise;
      try { writer.writeFile("catalog.json", Buffer.from("after the ending"), "replace"); } catch (error) { late = error; throw error; }
    });
    const refused = assert.rejects(f.host.actionClient(space.reference).invoke({ ...probe.caller(space.project_id), signal: abort.signal,
      assert_authority_current: () => { if (!allowed) throw new ActionError("actions.forbidden", "caller revoked", { text_key: "" }); } }, probe.writeAction, {}), ending === "cancel" ? { name: "AbortError" } : { code: "actions.forbidden" });
    try {
      await paused.promise;
      if (ending === "cancel") abort.abort();
      else if (ending === "caller-revoke") allowed = false;
      else if (ending === "stop") await platform.runtime.stop(install.install_id);
      else if (ending === "uninstall") await platform.runtime.uninstall(install.install_id, { retain_private_data: true }); // alone: it withdraws the running activation itself
      else {
        // A revoke ends the writer's activation, and the person's switch in the permission service (perm-11b) is what the installation
        // holds from then on: refused the write, while its record keeps what it was installed with.
        await platform.runtime.stop(install.install_id); await setServiceSwitch(f.host.permissions!.service, probe.id, space.project_id, probe.write, false);
        const record = platform.runtime.get(install.install_id);
        assert.equal(servicePermission(() => f.host.permissions!.service, space.project_id)(record, probe.write), false, "switched off, the installation does not hold the write");
        assert.ok(record.grants.includes(probe.write), "the switch is not written onto the installation record");
      }
    } finally { release.resolve(); }
    await refused; await new Promise<void>(resolve => setImmediate(resolve));
    // Refused by its own ending: the caller's abort, the caller's own refusal, or the activation that ended (the caller still stands).
    if (ending === "cancel") assert.equal(late, abort.signal.reason);
    else if (ending === "caller-revoke") assert.equal((late as Error).message, "caller revoked");
    else { assert.ok(late instanceof ActionError); assert.equal(late.code, "actions.forbidden"); assert.equal(abort.signal.aborted, false); assert.equal(allowed, true); }
    assert.throws(() => escaped!.removeTree("catalog.json"), { code: "actions.expired" });
    assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "original");
    assert.equal(readFileSync(join(root, "documents/legal"), "utf8"), "before await");
    assert.deepEqual(unhandled, []);
  });
}

// A write started outside every action (`start`, a route, a timer set up there) has no original call: its writer lives while its callback
// does, and each call asks only the installation and its grants, as the plugin's own `client.write` would at that moment. Once the
// installation stops or is uninstalled the escaped writer is refused, and a restarted instance does not revive it.
for (const ending of ["stop", "uninstall"] as const) {
  test(`SHF-IO-S05 a never-settling write started outside every action is refused after ${ending}`, { timeout: 30_000 }, async t => {
    const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
    const { platform, install, run, root } = await partitionOwnerFiles(f, probe), unhandled: unknown[] = [];
    const observe = (error: unknown) => unhandled.push(error); process.on("unhandledRejection", observe); t.after(() => { process.off("unhandledRejection", observe); });
    await run.write(writer => writer.writeFile("catalog.json", Buffer.from("original"), "create"));
    const begun = deferred(); let escaped: PluginOwnerFilesWriter | undefined;
    void probe.client().write(async writer => { escaped = writer; begun.resolve(); await new Promise<never>(() => {}); });
    await begun.promise;
    escaped!.writeFile("documents/outside", Buffer.from("installation still on"), "create");
    if (ending === "stop") await platform.runtime.stop(install.install_id);
    else await platform.runtime.uninstall(install.install_id, { retain_private_data: true });
    assert.throws(() => escaped!.writeFile("catalog.json", Buffer.from("after the ending"), "replace"), { code: "actions.forbidden" });
    if (ending === "stop") {
      await platform.supervisor.restart(probe.id);
      assert.throws(() => escaped!.removeTree("catalog.json"), { code: "actions.forbidden" });
      await run.write(writer => writer.writeFile("documents/restarted", Buffer.from("new instance"), "create"));
      assert.equal(readFileSync(join(root, "documents/restarted"), "utf8"), "new instance");
    }
    assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "original");
    assert.equal(readFileSync(join(root, "documents/outside"), "utf8"), "installation still on");
    assert.deepEqual(unhandled, []);
  });
}

test("SHF-IO-S04 every writer primitive rechecks the original signal inside a synchronous callback", async t => {
  const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
  const { root, space } = await partitionOwnerFiles(f, probe);
  const abort = new AbortController(); let checked = false;
  probe.behavior.write = client => client.write(writer => {
    writer.writeFile("catalog.json", Buffer.from("legal prefix"), "create");
    abort.abort();
    for (const operation of [() => writer.read("catalog.json"), () => writer.writeFile("documents/late", Buffer.from("bad"), "create"),
      () => writer.setAccess("catalog.json", "readonly"), () => writer.removeTree("catalog.json")]) assert.throws(operation, { name: "AbortError" });
    checked = true;
  });
  // The gateway may also reject the now-cancelled command; its callback's own assertions must still have run.
  await f.host.actionClient(space.reference).invoke({ ...probe.caller(space.project_id), signal: abort.signal }, probe.writeAction, {}).catch(error => { assert.equal(abort.signal.aborted, true); assert.ok(error); });
  assert.equal(checked, true);
  assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "legal prefix");
  assert.equal(statSync(join(root, "catalog.json")).mode & 0o777, 0o600); assert.equal(existsSync(join(root, "documents")), false);
});

for (const invalidation of ["cancel", "caller-revoke", "stop", "revoke", "reinstall"] as const) {
  test(`SHF-IO-S04 SHF-IO-S05 ${invalidation} inside the original beforeEffect barrier prevents create/update/delete/chmod and never revives an old client`, { timeout: 30_000 }, async t => {
    const probe = partitionOwnerFilesProbe(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()] } });
    const { platform, install, run, root, space } = await partitionOwnerFiles(f, probe), actions = f.host.actionClient(space.reference);
    await run.write(writer => writer.writeFile("catalog.json", Buffer.from("original"), "create"));
    const old = probe.client(), entered = deferred(), release = deferred(), abort = new AbortController();
    let started = false, paused = false, allowed = true, committed = false;
    probe.behavior.write = client => {
      started = true;
      return client.write(writer => {
        committed = true; writer.writeFile("documents/late", Buffer.from("bad"), "create");
        writer.writeFile("catalog.json", Buffer.from("bad"), "replace"); writer.setAccess("catalog.json", "readonly"); writer.removeTree("catalog.json");
      });
    };
    const pending = actions.invoke({ ...probe.caller(space.project_id), signal: abort.signal,
      validate_authority: async () => { if (started && !paused) { paused = true; entered.resolve(); await release.promise; } },
      assert_authority_current: () => { if (!allowed) throw new ActionError("actions.forbidden", "caller revoked", { text_key: "" }); },
    }, probe.writeAction, {});
    const refused = assert.rejects(pending, invalidation === "cancel" ? { name: "AbortError" } : { code: invalidation === "caller-revoke" ? "actions.forbidden" : "actions.provider_changed" });
    try {
      await entered.promise;
      if (invalidation === "cancel") abort.abort();
      else if (invalidation === "caller-revoke") allowed = false;
      else {
        await platform.runtime.stop(install.install_id);
        if (invalidation === "revoke") await setServiceSwitch(f.host.permissions!.service, probe.id, space.project_id, probe.write, false);
        if (invalidation === "reinstall") {
          await platform.runtime.uninstall(install.install_id, { retain_private_data: true });
          const installed = platform.runtime.install({ definition: probe.definition, deployment: "local", grants: probe.permissions });
          assert.notEqual(installed.install.installation_generation, install.installation_generation);
          await platform.runtime.start(install.install_id);
        }
      }
    } finally { release.resolve(); }
    await refused;
    assert.equal(committed, false); assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "original");
    assert.equal(statSync(join(root, "catalog.json")).mode & 0o777, 0o600); assert.equal(existsSync(join(root, "documents")), false);
    if (invalidation === "revoke") await setServiceSwitch(f.host.permissions!.service, probe.id, space.project_id, probe.write, true);
    if (["stop", "revoke"].includes(invalidation)) await platform.supervisor.restart(probe.id);
    if (!["cancel", "caller-revoke"].includes(invalidation)) {
      probe.behavior.write = () => old.write(writer => writer.removeTree("catalog.json"));
      await assert.rejects(actions.invoke(probe.caller(space.project_id), probe.writeAction, {}), { code: "actions.forbidden" });
    }
    await run.write(writer => writer.writeFile("catalog.json", Buffer.from("new action"), "replace"));
    assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "new action");
  });
}

test("SHF-IO-S02 SHF-IO-S07 RAC-307 stop callback loses file authority and upgrade cannot inherit a declaration by plugin id", async t => {
  const probe = partitionOwnerFilesProbe(), installed = new Set<PluginDefinition>(), f = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.entry()], installed } });
  const { platform, install, run, root } = await partitionOwnerFiles(f, probe);
  const perPartition = (version: string) => { const next = ownerFilesProbe("ownerprobe", "project", version); return withPartitionLibrary(next, next); };
  await run.write(writer => writer.writeFile("catalog.json", Buffer.from("keep"), "create"));
  let stopChecked = false;
  probe.behavior.stop = async context => {
    await assert.rejects(context.services!.ownerFiles!.write(writer => writer.removeTree("catalog.json")), { code: "actions.forbidden" });
    stopChecked = true;
  };
  // A per-partition instance is given files by its own Manifest, under its installation in its partition (batch 108 §4.2③): the Home's
  // start-list binding that refused a same-id definition's declaration (RAC-307) went with the Home runtime in batch 109-3. A new version
  // that declares the same files reads this installation's, and nothing beyond its declared entries.
  const replacement = perPartition("1.1.0");
  installed.add(replacement.definition); // the test acts as the Host's code: the object may run in the process (S-75 ⑥)
  await platform.runtime.upgrade({ install_id: install.install_id, definition: replacement.definition, grants: replacement.permissions });
  assert.equal(stopChecked, true);
  assert.equal(platform.runtime.get(install.install_id).install_id, install.install_id, "the same installation");
  assert.equal(Buffer.from(replacement.client().read("catalog.json")!).toString(), "keep");
  assert.throws(() => replacement.client().read("../catalog.json"), { code: "host.owner_file_invalid" });
  // One that declares none starts, and has no files service: nothing is inherited from the plugin it replaces.
  const plain = perPartition("1.2.0");
  const withoutFiles = plain.withoutFiles();
  withoutFiles.manifest = { ...withoutFiles.manifest};
  installed.add(withoutFiles);
  await platform.runtime.upgrade({ install_id: install.install_id, definition: withoutFiles, grants: plain.permissions });
  assert.equal(plain.contexts.at(-1)!.services?.ownerFiles, undefined, "a different same-id definition has no trusted binding");
  assert.equal(readFileSync(join(root, "catalog.json"), "utf8"), "keep");
});
