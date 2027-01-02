import { once } from "node:events";
import { createServer } from "node:http";
import { handleLocalRuntimeSettingsHttp } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { MolisWorkWebServiceManager, MolisWorkWebServiceManagerOptions } from "@molis-ai/molis-work-service-installer";
import { hostInstaller, runLocalCli } from "@molis-ai/molis-work-app-local-host";

const zh = pageText("zh");

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-web-service-"));
  const userHome = join(directory, "user");
  const home = join(userHome, ".molis-work");
  await mkdir(join(home, "bin"), { recursive: true });
  await writeFile(join(home, "bin", "molis-work-web"), "#!/usr/bin/env node\n");
  let loaded = false;
  let printOutput = "state = running\npid = 4242\n";
  let bootstrapInProgressCount = 0;
  let bootstrapFailureCount = 0;
  let bootoutTransitionPrintCount = 0;
  let healthCheckFailuresRemaining = 0;
  let healthCheckCount = 0;
  let endpointProcessId: number | null = 4242;
  let portInUse = false;
  let portCheckHook: (() => Promise<void>) | null = null;
  let healthCheckHook: ((expectedProcessId: number | undefined, count: number) => void) | null = null;
  const healthCheckExpectedProcessIds: Array<number | undefined> = [];
  const commands: string[][] = [];
  const managerOptions = {
    homeDirectory: home,
    userHomeDirectory: userHome,
    platform: "darwin",
    uid: 501,
    transitionDelayMilliseconds: 0,
    async healthCheck(expectedProcessId?: number) {
      healthCheckCount += 1;
      healthCheckExpectedProcessIds.push(expectedProcessId);
      healthCheckHook?.(expectedProcessId, healthCheckCount);
      if (healthCheckFailuresRemaining > 0) {
        healthCheckFailuresRemaining -= 1;
        return false;
      }
      return expectedProcessId == null || expectedProcessId === endpointProcessId;
    },
    async portCheck() { await portCheckHook?.(); return portInUse; },
    async runCommand(file, args) {
      commands.push([file, ...args]);
      if (args[0] === "print") {
        if (bootoutTransitionPrintCount > 0) {
          bootoutTransitionPrintCount -= 1;
          if (bootoutTransitionPrintCount === 0) loaded = false;
          return { code: 0, stdout: "state = exited\n", stderr: "" };
        }
        return { code: loaded ? 0 : 113, stdout: loaded ? printOutput : "", stderr: loaded ? "" : "Could not find service" };
      }
      if (args[0] === "bootstrap") {
        if (bootstrapFailureCount > 0) {
          bootstrapFailureCount -= 1;
          return { code: 1, stdout: "", stderr: "injected bootstrap failure" };
        }
        if (bootstrapInProgressCount > 0) {
          bootstrapInProgressCount -= 1;
          return { code: 37, stdout: "", stderr: "" };
        }
        if (loaded) return { code: 5, stdout: "", stderr: "Bootstrap failed: 5: Input/output error" };
        loaded = true;
        printOutput = "state = running\npid = 4242\n";
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "kickstart") {
        if (loaded) printOutput = "state = running\npid = 4242\n";
        return { code: loaded ? 0 : 1, stdout: "", stderr: loaded ? "" : "not loaded" };
      }
      if (args[0] === "bootout") {
        if (bootoutTransitionPrintCount === 0) loaded = false;
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected" };
    },
  } satisfies MolisWorkWebServiceManagerOptions & { portCheck: () => Promise<boolean> };
  const manager = hostInstaller.webService(managerOptions);
  return {
    directory,
    userHome,
    home,
    manager,
    commands,
    setLoaded: (value: boolean) => { loaded = value; },
    setPrintOutput: (value: string) => { printOutput = value; },
    setBootstrapInProgressCount: (value: number) => { bootstrapInProgressCount = value; },
    setBootstrapFailureCount: (value: number) => { bootstrapFailureCount = value; },
    setBootoutTransitionPrintCount: (value: number) => { bootoutTransitionPrintCount = value; },
    setHealthCheckFailures: (value: number) => { healthCheckFailuresRemaining = value; },
    setEndpointProcessId: (value: number | null) => { endpointProcessId = value; },
    setPortInUse: (value: boolean) => { portInUse = value; },
    setPortCheckHook: (value: typeof portCheckHook) => { portCheckHook = value; },
    setHealthCheckHook: (value: typeof healthCheckHook) => { healthCheckHook = value; },
    healthCheckCount: () => healthCheckCount,
    healthCheckExpectedProcessIds,
    isLoaded: () => loaded,
  };
}

async function makeOwnedConfigNeedRepair(item: Awaited<ReturnType<typeof fixture>>) {
  const outdatedPlist = (await readFile(item.manager.plistPath, "utf8"))
    .replace("<key>ThrottleInterval</key><integer>5</integer>", "<key>ThrottleInterval</key><integer>7</integer>");
  const outdatedReceipt = JSON.parse(await readFile(item.manager.receiptPath, "utf8")) as Record<string, unknown>;
  outdatedReceipt.plist_hash = createHash("sha256").update(outdatedPlist).digest("hex");
  const outdatedReceiptText = `${JSON.stringify(outdatedReceipt, null, 2)}\n`;
  await writeFile(item.manager.plistPath, outdatedPlist);
  await writeFile(item.manager.receiptPath, outdatedReceiptText);
  return { outdatedPlist, outdatedReceiptText };
}

// INSERR-01 / INSERR-02: installer refusal and recovery assertions keep the current owner codes and persisted state.
test("Web self-restart keeps the job loaded and defers its single kickstart until after the response", async (t) => {
  const item = await fixture(); t.after(() => rm(item.directory, { recursive: true, force: true }));
  const install = await item.manager.prepare("install");
  await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
  const originalPlist = await readFile(item.manager.plistPath);
  const originalReceipt = await readFile(item.manager.receiptPath);
  item.commands.length = 0;
  const plan = await item.manager.prepare("restart");
  const input = { plan_id: plan.plan_id, decision: "confirmed" as const };
  const pending = await item.manager.confirmFromWeb(input, 4242);
  assert.equal(pending.result.status, "restarting");
  assert.equal(item.isLoaded(), true);
  assert.equal(item.commands.some((c) => c[1] !== "print"), false);
  await assert.rejects(item.manager.confirmFromWeb(input, 4242), { code: "installer.service.plan_missing", text_key: "workbench.installer.error.service-plan-missing" });
  assert.ok(pending.afterResponse);
  await Promise.all([pending.afterResponse(), pending.afterResponse()]);
  assert.deepEqual(item.commands.filter((c) => c[1] !== "print"), [["/bin/launchctl", "kickstart", "-k", "gui/501/com.molis.work.web"]]);
  assert.equal(item.isLoaded(), true);
  assert.deepEqual(await readFile(item.manager.plistPath), originalPlist);
  assert.deepEqual(await readFile(item.manager.receiptPath), originalReceipt);
});

test("Web restart still rejects stale plans and cancellation performs no service mutation", async (t) => {
  const item = await fixture(); t.after(() => rm(item.directory, { recursive: true, force: true }));
  const install = await item.manager.prepare("install");
  await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
  item.commands.length = 0;
  const cancel = await item.manager.prepare("restart");
  const declined = await item.manager.confirmFromWeb({ plan_id: cancel.plan_id, decision: "declined" }, 4242);
  assert.equal(declined.result.status, "declined"); assert.equal(declined.afterResponse, undefined);
  const stale = await item.manager.prepare("restart");
  await writeFile(item.manager.plistPath, "changed externally");
  await assert.rejects(item.manager.confirmFromWeb({ plan_id: stale.plan_id, decision: "confirmed" }, 4242), { code: "installer.service.plan_stale", text_key: "workbench.installer.error.service-plan-stale" });
  assert.equal(item.commands.some((c) => c[1] !== "print"), false);
  assert.equal(item.isLoaded(), true);
});

test("Web controlling a different process keeps synchronous CLI restart semantics", async (t) => {
  const item = await fixture(); t.after(() => rm(item.directory, { recursive: true, force: true }));
  const install = await item.manager.prepare("install");
  await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
  item.commands.length = 0;
  const plan = await item.manager.prepare("restart");
  const confirmed = await item.manager.confirmFromWeb({ plan_id: plan.plan_id, decision: "confirmed" }, 1234);
  assert.equal(confirmed.result.status, "restarted"); assert.equal(confirmed.afterResponse, undefined);
  assert.deepEqual(item.commands.filter((c) => c[1] !== "print").map((c) => c[1]), ["bootout", "bootstrap"]);
  assert.equal((await item.manager.detect()).state, "running");
});

test("macOS LaunchAgent preview is read-only and confirmed install is persistent and idempotent", async () => {
  const item = await fixture();
  try {
    const before = await item.manager.prepare("install");
    assert.equal(before.status, "ready");
    await assert.rejects(stat(item.manager.plistPath), { code: "ENOENT" });
    assert.deepEqual(before.changes.map((change) => change.operation), ["create", "start"]);

    const installed = await item.manager.confirm({ plan_id: before.plan_id, decision: "confirmed" });
    assert.equal(installed.status, "installed");
    assert.equal(installed.detection.state, "running");
    const plist = await readFile(item.manager.plistPath, "utf8");
    assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
    assert.match(plist, /<key>KeepAlive<\/key><true\/>/);
    assert.match(plist, /<key>EnvironmentVariables<\/key>/);
    const [, searchPath] = /<key>PATH<\/key><string>([^<]*)<\/string>/u.exec(plist)!;
    assert.deepEqual(searchPath!.split(":"), [dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"], "what finds Node; the service adds the person's own directories itself");
    assert.match(plist, new RegExp(item.home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(plist, /web-service\.log/);
    assert.match(plist, /web-service\.error\.log/);

    const repeated = await item.manager.prepare("install");
    assert.equal(repeated.status, "no_change");
    assert.equal((await item.manager.confirm({ plan_id: repeated.plan_id, decision: "confirmed" })).status, "unchanged");
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("a loaded LaunchAgent whose process crashed is not reported as running", async () => {
  const item = await fixture();
  try {
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    item.setPrintOutput("state = spawn scheduled\nactive count = 0\nlast exit code = 127\n");

    const detection = await item.manager.detect();
    assert.equal(detection.state, "stopped");
    assert.equal(detection.running, false);
    assert.equal(detection.message, zh("workbench.installer.error.service-not-running"));
    const start = await item.manager.prepare("start");
    const started = await item.manager.confirm({ plan_id: start.plan_id, decision: "confirmed" });
    assert.equal(started.detection.state, "running");
    assert.equal(item.commands.filter((command) => command[1] === "kickstart").length, 1);
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("stopping an owned job awaiting respawn unloads it once and keeps its next login configuration", async t => {
  const item = await fixture();
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  const install = await item.manager.prepare("install");
  await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
  const plist = await readFile(item.manager.plistPath);
  const receipt = await readFile(item.manager.receiptPath);
  item.setPrintOutput("state = spawn scheduled\nactive count = 0\nlast exit code = 127\n");
  item.commands.length = 0;

  const preview = await item.manager.prepare("stop");
  assert.equal(preview.detection.running, false);
  assert.equal(preview.status, "ready");
  assert.deepEqual(preview.changes, [{ operation: "stop", target: preview.detection.label }]);
  const cancel = await item.manager.confirmFromWeb({ plan_id: preview.plan_id, decision: "declined" }, 4242);
  assert.equal(cancel.result.status, "declined");
  assert.equal(item.isLoaded(), true);
  assert.equal(item.commands.some(command => command[1] !== "print"), false);

  const stop = await item.manager.prepare("stop");
  item.setBootoutTransitionPrintCount(2);
  const stopped = await item.manager.confirm({ plan_id: stop.plan_id, decision: "confirmed" });
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.detection.message, zh("workbench.installer.service-stopped"));
  assert.equal(item.isLoaded(), false);
  const again = await item.manager.prepare("stop");
  assert.equal(again.status, "no_change");
  assert.equal((await item.manager.confirm({ plan_id: again.plan_id, decision: "confirmed" })).status, "unchanged");
  assert.deepEqual(item.commands.filter(command => command[1] !== "print"), [["/bin/launchctl", "bootout", "gui/501/com.molis.work.web"]]);
  assert.deepEqual(await readFile(item.manager.plistPath), plist);
  assert.deepEqual(await readFile(item.manager.receiptPath), receipt);

  const beforeReload = await item.manager.prepare("stop");
  item.setLoaded(true);
  await assert.rejects(item.manager.confirm({ plan_id: beforeReload.plan_id, decision: "confirmed" }), { code: "installer.service.plan_stale" });
  assert.equal(item.isLoaded(), true);
});

test("start waits for the Web health endpoint and never reports a process-only success", async () => {
  const delayed = await fixture();
  try {
    delayed.setHealthCheckFailures(3);
    const install = await delayed.manager.prepare("install");
    const installed = await delayed.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    assert.equal(installed.status, "installed");
    assert.equal(installed.detection.state, "running");
    assert.equal(delayed.healthCheckCount(), 6);
  } finally {
    await rm(delayed.directory, { recursive: true, force: true });
  }

  const unavailable = await fixture();
  try {
    unavailable.setHealthCheckFailures(30);
    const install = await unavailable.manager.prepare("install");
    await assert.rejects(
      () => unavailable.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
        && error.code === "installer.service.command_failed"
        && error.text_key === "workbench.installer.error.service-health"
        && error.text_args?.path === unavailable.manager.stderrLog,
    );
    assert.equal(unavailable.healthCheckCount(), 25);
    await assert.rejects(stat(unavailable.manager.plistPath), { code: "ENOENT" });
    await assert.rejects(stat(unavailable.manager.receiptPath), { code: "ENOENT" });
  } finally {
    await rm(unavailable.directory, { recursive: true, force: true });
  }
});

test("an occupied Web port blocks install before persistent files or launchctl mutations", async () => {
  for (const endpointProcessId of [9999, null]) {
    const item = await fixture();
    try {
      item.setPortInUse(true);
      item.setEndpointProcessId(endpointProcessId);

      const plan = await item.manager.prepare("install");

      assert.equal(plan.status, "conflict");
      assert.equal(plan.message, zh("workbench.installer.error.ports-busy", { ports: "4173–4199" }));
      await assert.rejects(
        () => item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
        (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
          && error.code === "installer.service.conflict"
          && error.text_key === "workbench.installer.error.ports-busy"
          && error.text_args?.ports === "4173–4199",
      );
      assert.equal(await exists(item.manager.plistPath), false);
      assert.equal(await exists(item.manager.receiptPath), false);
      assert.equal(
        item.commands.some((command) => ["bootstrap", "kickstart", "bootout"].includes(command[1]!)),
        false,
      );
    } finally {
      await rm(item.directory, { recursive: true, force: true });
    }
  }
});

test("an unrelated Web port listener does not block removing an absent Molis Work service", async () => {
  const item = await fixture();
  try {
    item.setPortInUse(true);
    item.setEndpointProcessId(9999);

    const plan = await item.manager.prepare("remove");

    assert.equal(plan.status, "no_change");
    assert.equal((await item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" })).status, "unchanged");
    assert.equal(
      item.commands.some((command) => ["bootstrap", "kickstart", "bootout"].includes(command[1]!)),
      false,
    );
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("a port occupied after preview still blocks confirm before mutations", async () => {
  const item = await fixture();
  try {
    const plan = await item.manager.prepare("install");
    assert.equal(plan.status, "ready");
    item.setPortInUse(true);

    await assert.rejects(
      () => item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
        && error.code === "installer.service.conflict",
    );

    assert.equal(await exists(item.manager.plistPath), false);
    assert.equal(await exists(item.manager.receiptPath), false);
    assert.equal(
      item.commands.some((command) => ["bootstrap", "kickstart", "bootout"].includes(command[1]!)),
      false,
    );
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("owned repair and unhealthy restart detect an external listener before bootout", async () => {
  for (const state of ["needs_repair", "unhealthy"] as const) {
    const item = await fixture();
    try {
      const install = await item.manager.prepare("install");
      await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
      if (state === "needs_repair") await makeOwnedConfigNeedRepair(item);
      item.setEndpointProcessId(9999);
      item.setPortInUse(true);
      const mutationsBefore = item.commands.filter((command) =>
        ["bootstrap", "kickstart", "bootout"].includes(command[1]!),
      ).length;

      const plan = await item.manager.prepare(state === "needs_repair" ? "install" : "start");

      assert.equal(plan.status, "conflict");
      await assert.rejects(
        () => item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
        (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
          && error.code === "installer.service.conflict",
      );
      assert.equal(
        item.commands.filter((command) => ["bootstrap", "kickstart", "bootout"].includes(command[1]!)).length,
        mutationsBefore,
      );
      assert.equal(item.isLoaded(), true);
    } finally {
      await rm(item.directory, { recursive: true, force: true });
    }
  }
});

test("a loaded owned service with a missing plist is never stopped by automatic repair", async () => {
  const item = await fixture();
  try {
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    await rm(item.manager.plistPath);
    const mutationsBefore = item.commands.filter((command) =>
      ["bootstrap", "kickstart", "bootout"].includes(command[1]!),
    ).length;

    const detection = await item.manager.detect();
    const repair = await item.manager.prepare("install");

    assert.equal(detection.running, true);
    assert.equal(repair.status, "conflict");
    assert.equal(repair.message, zh("workbench.installer.error.stop-before-repair"));
    assert.equal(
      item.commands.filter((command) => ["bootstrap", "kickstart", "bootout"].includes(command[1]!)).length,
      mutationsBefore,
    );
    assert.equal(item.isLoaded(), true);
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("install rejects another process health response and rolls back only its own files", async () => {
  const item = await fixture();
  try {
    item.setEndpointProcessId(9999);
    const plan = await item.manager.prepare("install");

    await assert.rejects(
      () => item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
        && error.code === "installer.service.command_failed"
        && error.text_key === "workbench.installer.error.service-health"
        && error.text_args?.path === item.manager.stderrLog,
    );

    assert.ok(item.healthCheckExpectedProcessIds.some((processId) => processId === 4242));
    assert.equal(await exists(item.manager.plistPath), false);
    assert.equal(await exists(item.manager.receiptPath), false);
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("readiness follows the current LaunchAgent pid across a KeepAlive restart", async () => {
  const item = await fixture();
  try {
    item.setEndpointProcessId(9999);
    item.setHealthCheckHook((expectedProcessId, count) => {
      if (count !== 1 || expectedProcessId !== 4242) return;
      item.setPrintOutput("state = running\npid = 4343\n");
      item.setEndpointProcessId(4343);
    });
    const plan = await item.manager.prepare("install");

    const result = await item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" });

    assert.equal(result.status, "installed");
    assert.equal(result.detection.state, "running");
    assert.ok(item.healthCheckExpectedProcessIds.includes(4242));
    assert.ok(item.healthCheckExpectedProcessIds.includes(4343));
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("install does not report success when final owned-instance verification is lost", async () => {
  const item = await fixture();
  try {
    item.setHealthCheckHook((_expectedProcessId, count) => {
      if (count === 3) item.setEndpointProcessId(9999);
    });
    const plan = await item.manager.prepare("install");

    await assert.rejects(
      () => item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
        && error.code === "installer.service.command_failed"
        && error.text_key === "workbench.installer.error.service-not-ready",
    );

    assert.equal(await exists(item.manager.plistPath), false);
    assert.equal(await exists(item.manager.receiptPath), false);
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("needs_repair rejects restart and points to the configuration-writing install action", async () => {
  const item = await fixture();
  try {
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    await makeOwnedConfigNeedRepair(item);
    const mutationsBefore = item.commands.filter((command) =>
      ["bootstrap", "kickstart", "bootout"].includes(command[1]!),
    ).length;

    const restart = await item.manager.prepare("restart");

    assert.equal(restart.detection.state, "needs_repair");
    assert.equal(restart.status, "conflict");
    assert.equal(restart.next_action, "service_install");
    assert.deepEqual(restart.changes, []);
    const home = item.manager.homeDirectory;
    const repairArgs = { action: "restart", command: `'${join(home, "bin", "molis-work")}' service install --home '${home}' --confirm` };
    assert.equal(restart.message, zh("workbench.installer.error.repair-first", repairArgs));
    await assert.rejects(
      () => item.manager.confirm({ plan_id: restart.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
        && error.code === "installer.service.conflict"
        && error.text_key === "workbench.installer.error.repair-first"
        && error.text_args?.action === repairArgs.action
        && error.text_args?.command === repairArgs.command,
    );
    assert.equal(
      item.commands.filter((command) => ["bootstrap", "kickstart", "bootout"].includes(command[1]!)).length,
      mutationsBefore,
    );

    const repair = await item.manager.prepare("install");
    assert.equal(repair.status, "ready");
    assert.equal(repair.message, "准备修复旧配置并重新加载 Molis Work Web 常驻服务");
    assert.equal(repair.confirmation, "确认更新旧配置并重新加载 macOS 用户级常驻 Web 服务");
    assert.equal(repair.next_action, null);
    assert.equal((await item.manager.confirm({ plan_id: repair.plan_id, decision: "confirmed" })).detection.state, "running");
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("a failed owned repair restores the prior files and running state", async () => {
  for (const previouslyRunning of [false, true]) {
    const item = await fixture();
    try {
      const firstInstall = await item.manager.prepare("install");
      await item.manager.confirm({ plan_id: firstInstall.plan_id, decision: "confirmed" });
      if (!previouslyRunning) {
        const stop = await item.manager.prepare("stop");
        await item.manager.confirm({ plan_id: stop.plan_id, decision: "confirmed" });
      }

      const { outdatedPlist, outdatedReceiptText } = await makeOwnedConfigNeedRepair(item);
      const projectSentinel = join(item.home, "projects", "keep.txt");
      const logSentinel = join(item.home, "logs", "web-service.log");
      await mkdir(dirname(projectSentinel), { recursive: true });
      await mkdir(dirname(logSentinel), { recursive: true });
      await writeFile(projectSentinel, "project data stays\n");
      await writeFile(logSentinel, "existing log stays\n");
      assert.equal((await item.manager.detect()).state, "needs_repair");

      item.setBootstrapFailureCount(1);
      const repair = await item.manager.prepare("install");
      await assert.rejects(
        () => item.manager.confirm({ plan_id: repair.plan_id, decision: "confirmed" }),
        (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
          && error.code === "installer.service.command_failed",
      );

      assert.equal(await readFile(item.manager.plistPath, "utf8"), outdatedPlist);
      assert.equal(await readFile(item.manager.receiptPath, "utf8"), outdatedReceiptText);
      assert.equal(item.isLoaded(), previouslyRunning);
      assert.equal(await readFile(projectSentinel, "utf8"), "project data stays\n");
      assert.equal(await readFile(logSentinel, "utf8"), "existing log stays\n");
    } finally {
      await rm(item.directory, { recursive: true, force: true });
    }
  }
});

test("failed start and restart restore the prior launchctl running state", async () => {
  for (const failure of ["bootstrap", "health"] as const) {
    for (const previouslyRunning of [false, true]) {
      const item = await fixture();
      try {
        const install = await item.manager.prepare("install");
        await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
        if (!previouslyRunning) {
          const stop = await item.manager.prepare("stop");
          await item.manager.confirm({ plan_id: stop.plan_id, decision: "confirmed" });
        }
        if (failure === "bootstrap") item.setBootstrapFailureCount(1);
        else item.setEndpointProcessId(9999);

        const action = await item.manager.prepare(previouslyRunning ? "restart" : "start");
        await assert.rejects(
          () => item.manager.confirm({ plan_id: action.plan_id, decision: "confirmed" }),
          (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code))
            && error.code === "installer.service.command_failed",
        );

        assert.equal(item.isLoaded(), previouslyRunning, `${failure}/${previouslyRunning}`);
      } finally {
        await rm(item.directory, { recursive: true, force: true });
      }
    }
  }
});

test("service status reports a running process with an unavailable page as unhealthy and start repairs it", async () => {
  const item = await fixture();
  try {
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });

    item.setHealthCheckFailures(1);
    const start = await item.manager.prepare("start");
    assert.equal(start.detection.state, "unhealthy");
    assert.deepEqual(start.changes.map(change => change.operation), ["restart"]);
    assert.equal(start.confirmation, zh("workbench.installer.service.confirm-restart"));
    assert.equal(start.message, zh("workbench.installer.service.plan-restart"));
    assert.equal(start.status, "ready");
    assert.equal(start.detection.message, zh("workbench.installer.error.service-unhealthy"));

    const started = await item.manager.confirm({ plan_id: start.plan_id, decision: "confirmed" });
    assert.equal(started.status, "started");
    assert.equal(started.detection.state, "running");
    assert.equal(started.message, zh("workbench.installer.service.result-restarted"));
    assert.ok(item.commands.some((command) => command[1] === "bootout"));
    assert.ok(item.commands.some((command) => command[1] === "bootstrap"));
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("IMETA-05 stop, start, restart, and remove keep their owned behavior independently of unsupported installation metadata", async () => {
  const item = await fixture();
  try {
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });

    const installationPath = join(item.home, "config", "installation.json");
    await mkdir(dirname(installationPath), { recursive: true });
    const unsupported = JSON.stringify({ schema_version: 4, installer: "molis-work-home-install-v1", release_path: "releases/old" });
    await writeFile(installationPath, unsupported);
    assert.equal(JSON.parse(await readFile(item.manager.receiptPath, "utf8")).schema_version, 1);

    const stop = await item.manager.prepare("stop");
    assert.equal((await item.manager.confirm({ plan_id: stop.plan_id, decision: "confirmed" })).status, "stopped");
    assert.equal((await item.manager.detect()).state, "stopped");
    assert.ok((await stat(item.manager.plistPath)).isFile());

    const start = await item.manager.prepare("start");
    assert.equal((await item.manager.confirm({ plan_id: start.plan_id, decision: "confirmed" })).status, "started");
    const bootstrapCountBeforeRestart = item.commands.filter((command) => command[1] === "bootstrap").length;
    const restart = await item.manager.prepare("restart");
    assert.equal(restart.next_action, null);
    item.setBootoutTransitionPrintCount(4);
    item.setBootstrapInProgressCount(8);
    assert.equal((await item.manager.confirm({ plan_id: restart.plan_id, decision: "confirmed" })).status, "restarted");
    assert.equal(
      item.commands.filter((command) => command[1] === "bootstrap").length - bootstrapCountBeforeRestart,
      9,
    );
    assert.equal(item.commands.filter((command) => command[1] === "kickstart").length, 0);

    const remove = await item.manager.prepare("remove");
    const removed = await item.manager.confirm({ plan_id: remove.plan_id, decision: "confirmed" });
    assert.equal(removed.status, "removed");
    assert.equal(removed.detection.state, "absent");
    await assert.rejects(stat(item.manager.plistPath), { code: "ENOENT" });
    await assert.rejects(stat(item.manager.receiptPath), { code: "ENOENT" });
    assert.ok(item.commands.some((command) => command.includes("bootout")));
    assert.equal(await readFile(installationPath, "utf8"), unsupported);
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("an owned service can be removed safely after its launcher disappears", async () => {
  const item = await fixture();
  try {
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    await rm(join(item.home, "bin", "molis-work-web"));

    const detection = await item.manager.detect();
    assert.equal(detection.state, "unavailable");
    assert.equal(detection.owned, true);
    assert.equal((await item.manager.prepare("install")).status, "conflict");

    const remove = await item.manager.prepare("remove");
    assert.equal(remove.status, "ready");
    assert.equal((await item.manager.confirm({ plan_id: remove.plan_id, decision: "confirmed" })).status, "removed");
    await assert.rejects(stat(item.manager.plistPath), { code: "ENOENT" });
    await assert.rejects(stat(item.manager.receiptPath), { code: "ENOENT" });
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("remove is already complete when neither service files nor launcher remain", async () => {
  const item = await fixture();
  try {
    await rm(join(item.home, "bin", "molis-work-web"));
    const detection = await item.manager.detect();
    assert.equal(detection.state, "unavailable");
    assert.equal(detection.owned, false);
    const remove = await item.manager.prepare("remove");
    assert.equal(remove.status, "no_change");
    assert.equal((await item.manager.confirm({ plan_id: remove.plan_id, decision: "confirmed" })).status, "unchanged");
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("unknown or changed LaunchAgents are never overwritten or removed", async () => {
  const item = await fixture();
  try {
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    await writeFile(item.manager.plistPath, "user changed this plist\n");
    assert.equal((await item.manager.detect()).state, "conflict");
    const remove = await item.manager.prepare("remove");
    assert.equal(remove.status, "conflict");
    await assert.rejects(
      () => item.manager.confirm({ plan_id: remove.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code)) && error.code === "installer.service.conflict",
    );
    assert.equal(await readFile(item.manager.plistPath, "utf8"), "user changed this plist\n");
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("stale plans and failed launchctl installs leave no owned service files", async () => {
  const item = await fixture();
  try {
    const stale = await item.manager.prepare("install");
    await mkdir(join(item.userHome, "Library", "LaunchAgents"), { recursive: true });
    await writeFile(item.manager.plistPath, "external plist\n");
    await assert.rejects(
      () => item.manager.confirm({ plan_id: stale.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code)) && error.code === "installer.service.plan_stale",
    );
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }

  const failed = await fixture();
  try {
    const manager = hostInstaller.webService({
      homeDirectory: failed.home,
      userHomeDirectory: failed.userHome,
      platform: "darwin",
      uid: 501,
      async portCheck() { return false; },
      async runCommand() { return { code: 1, stdout: "", stderr: "injected launch failure" }; },
    });
    const plan = await manager.prepare("install");
    await assert.rejects(
      () => manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }),
      (error: unknown) => (error instanceof ActionError && ["installer.service.unsupported","installer.service.conflict","installer.service.plan_missing","installer.service.plan_stale","installer.service.command_failed"].includes(error.code)) && error.code === "installer.service.command_failed",
    );
    await assert.rejects(stat(manager.plistPath), { code: "ENOENT" });
    await assert.rejects(stat(manager.receiptPath), { code: "ENOENT" });
  } finally {
    await rm(failed.directory, { recursive: true, force: true });
  }
});

test("non-macOS reports unsupported without pretending to install", async () => {
  const item = await fixture();
  try {
    const manager = hostInstaller.webService({
      homeDirectory: item.home,
      userHomeDirectory: item.userHome,
      platform: "linux",
    });
    const detection = await manager.detect();
    assert.equal(detection.state, "unsupported");
    assert.equal((await manager.prepare("install")).status, "unsupported");
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("service status uses the CLI language for the installer’s own explanation in JSON", async t => {
  const item = await fixture();
  // An unowned file makes detection independent of open ports and leaves launchctl out of this read.
  await mkdir(dirname(item.manager.plistPath), { recursive: true });
  await writeFile(item.manager.plistPath, "unowned");
  const previous = process.env.MOLIS_WORK_LOCALE;
  const output: string[] = [];
  t.mock.method(console, "log", (line: string) => output.push(line));
  try {
    for (const locale of ["en", "ja", "zh"] as const) {
      process.env.MOLIS_WORK_LOCALE = locale;
      const code = await runLocalCli(["service", "status", "--home", item.home, "--json"], {
        defaultSourceDirectory: () => item.directory,
        withCatalog: async () => assert.fail("unused"),
        runPlugin: async () => assert.fail("unused"),
      });
      const result = JSON.parse(output.shift()!);
      const supported = process.platform === "darwin";
      assert.equal(code, supported ? 0 : 1);
      assert.equal(result.state, supported ? "conflict" : "unsupported");
      assert.equal(result.message, pageText(locale)(supported
        ? "workbench.installer.error.service-unowned" : "workbench.installer.error.service-unsupported"));
    }
  } finally {
    if (previous === undefined) delete process.env.MOLIS_WORK_LOCALE;
    else process.env.MOLIS_WORK_LOCALE = previous;
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("public CLI service install previews without writing until --confirm", async () => {
  const item = await fixture();
  try {
    const result = spawnSync(
      process.execPath,
      [join(process.cwd(), "dist", "cli", "main.js"), "service", "install", "--home", item.home, "--json"],
      { encoding: "utf8" },
    );
    assert.ok(
      process.platform === "darwin" ? result.status === 0 || result.status === 1 : result.status === 1,
      result.stderr,
    );
    const plan = JSON.parse(result.stdout) as { action: string; status: string; changes: unknown[] };
    assert.equal(plan.action, "install");
    if (process.platform === "darwin") {
      assert.ok(plan.status === "ready" || plan.status === "conflict");
      assert.equal(result.status, plan.status === "ready" ? 0 : 1);
    } else {
      assert.equal(plan.status, "unsupported");
    }
    assert.equal(await exists(item.manager.plistPath), false);
  } finally {
    await rm(item.directory, { recursive: true, force: true });
  }
});

test("BLIND-15 service start, stop and restart execute on the first CLI call while install and remove keep their preview", async t => {
  const item = await fixture();
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  // Run the public CLI against the fixture's real service manager and its isolated launchd.
  const managers = Object.getPrototypeOf(item.manager) as MolisWorkWebServiceManager;
  t.mock.method(managers, "prepare", item.manager.prepare.bind(item.manager));
  t.mock.method(managers, "confirm", item.manager.confirm.bind(item.manager));
  let output = "";
  t.mock.method(console, "log", (value: string) => { output = value; });
  const unused = () => assert.fail("service reached an unrelated CLI command");
  const run = async (action: string, flags: string[] = [], expectedExit = 0) => {
    output = "";
    assert.equal(await runLocalCli(["service", action, "--home", item.home, "--json", ...flags],
      { defaultSourceDirectory: unused, withCatalog: unused, runPlugin: unused }), expectedExit);
    return JSON.parse(output).status;
  };

  assert.equal(await run("start", [], 1), "conflict");
  assert.equal(await run("install"), "ready");
  assert.equal(await exists(item.manager.plistPath), false);
  assert.equal(await run("install", ["--confirm"]), "installed");
  assert.equal(await run("stop"), "stopped");
  assert.equal(item.isLoaded(), false);
  assert.equal(await run("start"), "started");
  assert.equal(item.isLoaded(), true);
  item.commands.length = 0;
  assert.equal(await run("restart"), "restarted");
  assert.ok(item.commands.some(([, operation]) => operation === "bootout"));
  assert.ok(item.commands.some(([, operation]) => operation === "bootstrap"));
  assert.equal(await run("remove"), "ready");
  assert.equal(item.isLoaded(), true);
  assert.equal(await run("remove", ["--confirm"]), "removed");
  assert.equal(await exists(item.manager.plistPath), false);
});

async function exists(filePath: string): Promise<boolean> {
  try { await stat(filePath); return true; } catch { return false; }
}


test("ASR an installation confirm withdrawn at the real port await neither writes nor consumes the shared plan", async t => {
  const item = await fixture(); t.after(() => rm(item.directory, { recursive: true, force: true }));
  const plan = await item.manager.prepare("install"); assert.equal(plan.status, "ready");
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  item.setPortCheckHook(async () => { entered.resolve(); await release.promise; });
  let withdrawn = false; const cancelled = new Error("old service confirmation withdrawn");
  const pending = item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }, () => { if (withdrawn) throw cancelled; });
  const rejected = assert.rejects(pending, error => error === cancelled);
  t.after(async () => { release.resolve(); await pending.catch(() => undefined); });
  await entered.promise; withdrawn = true; release.resolve(); await rejected;
  assert.deepEqual(item.commands.filter(command => command[1] !== "print"), [], "withdrawal cannot trigger compensating bootout/bootstrap either");
  await assert.rejects(readFile(item.manager.plistPath), { code: "ENOENT" });
  await assert.rejects(readFile(item.manager.receiptPath), { code: "ENOENT" });
  item.setPortCheckHook(null);
  assert.equal((await item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" })).status, "installed", "the current owner can still confirm the same unconsumed plan");
});

test("ASR withdrawal after an authorized bootstrap performs zero post-withdrawal OS transitions or file writes (C-09 A2)", async t => {
  const item = await fixture(); t.after(() => rm(item.directory, { recursive: true, force: true }));
  const plan = await item.manager.prepare("install");
  let withdrawn = false; const cancelled = new Error("service lease replaced");
  let plistBeforeWithdrawal: Awaited<ReturnType<typeof stat>> | undefined;
  let receiptBeforeWithdrawal: Awaited<ReturnType<typeof stat>> | undefined;
  item.setHealthCheckHook(async () => {
    plistBeforeWithdrawal = await stat(item.manager.plistPath);
    receiptBeforeWithdrawal = await stat(item.manager.receiptPath);
    withdrawn = true;
  });
  await assert.rejects(item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }, () => { if (withdrawn) throw cancelled; }), error => error === cancelled);
  assert.deepEqual(item.commands.filter(command => command[1] !== "print").map(command => command[1]), ["bootstrap"], "only the originally authorized OS effect ran; cancellation adds no OS compensation");
  // User 2026-12-08 A2 ruling (strict C-09 zero-write): files written before withdrawal stay untouched (no post-withdrawal delete/restore).
  assert.ok(plistBeforeWithdrawal && receiptBeforeWithdrawal);
  const plistAfter = await stat(item.manager.plistPath);
  const receiptAfter = await stat(item.manager.receiptPath);
  assert.equal(plistAfter.ino, plistBeforeWithdrawal.ino);
  assert.equal(plistAfter.mtimeMs, plistBeforeWithdrawal.mtimeMs);
  assert.equal(receiptAfter.ino, receiptBeforeWithdrawal.ino);
  assert.equal(receiptAfter.mtimeMs, receiptBeforeWithdrawal.mtimeMs);
});

test("F-host-subsystems-w2-03 remove succeeds when the plist is already missing and only the receipt remains", async t => {
  for (const running of [false, true]) {
    const item = await fixture();
    t.after(() => rm(item.directory, { recursive: true, force: true }));
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    if (!running) {
      const stop = await item.manager.prepare("stop");
      await item.manager.confirm({ plan_id: stop.plan_id, decision: "confirmed" });
    }
    await rm(item.manager.plistPath);
    const detection = await item.manager.detect();
    assert.equal(detection.owned, true);
    assert.equal(detection.state, running ? "conflict" : "needs_repair");
    const plan = await item.manager.prepare("remove");
    assert.equal(plan.status, "ready");
    const removed = await item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" });
    assert.equal(removed.status, "removed");
    assert.equal(removed.detection.state, "absent");
    assert.equal(item.isLoaded(), false);
    await assert.rejects(stat(item.manager.plistPath), { code: "ENOENT" });
    await assert.rejects(stat(item.manager.receiptPath), { code: "ENOENT" });
  }
});

test("a start preview ceases to be a no-op if the running service stops", async t => {
  const item = await fixture();
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  const install = await item.manager.prepare("install");
  await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
  const plan = await item.manager.prepare("start");
  assert.equal(plan.status, "no_change");
  item.commands.length = 0;
  item.setLoaded(false);
  await assert.rejects(item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" }), {
    code: "installer.service.plan_stale", text_key: "workbench.installer.error.service-plan-stale",
  });
  assert.equal(item.commands.some(command => command[1] !== "print"), false);
});

test("service preview edits cannot replace the prepared action", async t => {
  const item = await fixture();
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  const plan = await item.manager.prepare("remove");
  assert.equal(plan.status, "no_change");
  plan.action = "install";
  plan.status = "ready";
  const result = await item.manager.confirm({ plan_id: plan.plan_id, decision: "confirmed" });
  assert.deepEqual([result.action, result.status, item.isLoaded()], ["remove", "unchanged", false]);
  assert.equal(await exists(item.manager.plistPath), false);
  assert.equal(await exists(item.manager.receiptPath), false);
});

for (const web of [false, true]) {
  test(`service confirmation keeps the original decision while queued (${web ? "Web" : "CLI"})`, async t => {
    const item = await fixture();
    t.after(() => rm(item.directory, { recursive: true, force: true }));
    const plan = await item.manager.prepare("install");
    const request: Parameters<typeof item.manager.confirm>[0] = { plan_id: plan.plan_id, decision: "declined" };
    const pending = web ? item.manager.confirmFromWeb(request, 4242).then(reply => reply.result) : item.manager.confirm(request);
    request.decision = "confirmed";
    assert.equal((await pending).status, "declined");
    assert.equal(item.commands.some(command => command[1] !== "print"), false);
    assert.equal(await exists(item.manager.plistPath), false);
    assert.equal(await exists(item.manager.receiptPath), false);
  });
}

test("service confirmation uses the current language for both the unchanged result and its reason", async t => {
  const item = await fixture();
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  const plan = await runWithLocale("zh", () => item.manager.prepare("remove"));
  assert.equal(plan.status, "no_change");
  const { result } = await runWithLocale("ja", () => item.manager.confirmFromWeb({ plan_id: plan.plan_id, decision: "confirmed" }, 4242));
  assert.equal(result.status, "unchanged");
  const words = pageText("ja");
  assert.equal(result.detection.message, words("workbench.installer.service-absent"));
  assert.equal(result.message, words("workbench.installer.service.no-change", { detail: result.detection.message }));
});

test("when starting requires a restart, the serving process answers before restarting itself", async t => {
  const item = await fixture();
  t.after(() => rm(item.directory, { recursive: true, force: true }));
  const install = await item.manager.prepare("install");
  await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
  item.commands.length = 0;
  item.setHealthCheckFailures(1);
  const plan = await item.manager.prepare("start");
  assert.equal(plan.detection.state, "unhealthy");
  const pending = await item.manager.confirmFromWeb({ plan_id: plan.plan_id, decision: "confirmed" }, 4242);
  assert.equal(pending.result.status, "restarting");
  assert.equal(item.commands.some(c => c[1] !== "print"), false);
  assert.ok(pending.afterResponse);
  await pending.afterResponse();
  assert.deepEqual(item.commands.filter(c => c[1] !== "print").map(c => c[1]), ["kickstart"]);
});

for (const mode of ["start", "restart", "withdrawn", "closing"] as const) {
  test(`Web service self-restart after a real HTTP response respects the original account and host (${mode})`, async t => {
    const item = await fixture();
    t.after(() => rm(item.directory, { recursive: true, force: true }));
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    item.setPrintOutput(`state = running\npid = ${process.pid}\n`);
    item.setEndpointProcessId(process.pid);
    if (mode === "start") item.setHealthCheckFailures(1);
    const plan = await item.manager.prepare(mode === "start" ? "start" : "restart");
    assert.equal(plan.detection.state, mode === "start" ? "unhealthy" : "running");
    item.commands.length = 0;
    const runtime = hostInstaller.runtimeIntegrations({ homeDirectory: item.home, userHomeDirectory: item.userHome, pathEnvironment: "" });
    const settled = Promise.withResolvers<unknown>();
    const original = item.manager.confirmFromWeb.bind(item.manager);
    let finished = false;
    item.manager.confirmFromWeb = async (...args) => {
      const reply = await original(...args);
      const dispatch = reply.afterResponse;
      assert.ok(dispatch);
      return { ...reply, afterResponse: async () => {
        try { await dispatch(); settled.resolve(undefined); }
        catch (error) { settled.resolve(error); }
      } };
    };
    const server = createServer((request, response) => {
      response.once("finish", () => {
        assert.ok(!item.commands.some(c => c[1] !== "print"));
        finished = true;
      });
      const current = () => {
        if (finished && mode === "withdrawn") throw new ActionError("space.changed", "Account changed", { text_key: "common.error.cancelled" });
      };
      void handleLocalRuntimeSettingsHttp(request, response, new URL(request.url!, "http://localhost"), runtime, item.manager, current, {
        lifecycle: () => finished && mode === "closing" ? "closing" : "running",
      }).catch(error => response.destroy(error));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server[Symbol.asyncDispose]());
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const reply = await fetch(`http://127.0.0.1:${address.port}/api/settings/web-service/confirm`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ plan_id: plan.plan_id, decision: "confirmed" }),
    });
    assert.equal(reply.status, 202);
    assert.equal((await reply.json()).status, "restarting");
    const error = await settled.promise;
    assert.equal(finished, true);
    const effects = item.commands.filter(c => c[1] !== "print").map(c => c[1]);
    if (mode === "withdrawn" || mode === "closing") {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, mode === "withdrawn" ? "space.changed" : "actions.host_closed");
      assert.deepEqual(effects, []);
    } else {
      assert.equal(error, undefined);
      assert.deepEqual(effects, ["kickstart"]);
    }
  });
}

for (const change of ["process", "receipt"] as const) {
  test(`a pending Web restart cannot replace a different service after the ${change} changes`, async t => {
    const item = await fixture();
    t.after(() => rm(item.directory, { recursive: true, force: true }));
    const install = await item.manager.prepare("install");
    await item.manager.confirm({ plan_id: install.plan_id, decision: "confirmed" });
    item.commands.length = 0;
    const plan = await item.manager.prepare("restart");
    const pending = await item.manager.confirmFromWeb({ plan_id: plan.plan_id, decision: "confirmed" }, 4242);
    assert.ok(pending.afterResponse);
    if (change === "process") item.setPrintOutput("state = running\npid = 4243\n");
    else await writeFile(item.manager.receiptPath, "changed");
    await assert.rejects(pending.afterResponse(), { code: "installer.service.plan_stale" });
    assert.deepEqual(item.commands.filter(c => c[1] !== "print"), []);
  });
}
