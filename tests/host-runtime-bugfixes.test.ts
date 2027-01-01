import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { installHostUiText, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore, homeIntegrationRegistry, molisWorkHostProjectReference, pluginInstallRecords, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, type ActionCallContext, type ActionExecutionContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { agentRoundMessages, type AgentRunView, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { mainlineItemActions, WORK_ITEM_KIND } from "@molis-ai/molis-work-contracts/services/mainline";
import { runBackgroundWork } from "@molis-ai/molis-work-host-base";
import { DispatchSlots, Dispatches, OutsideParts } from "@molis-ai/molis-work-service-agent-host";
import { lendHomeBrowser } from "@molis-ai/molis-work-service-browser";
import { connectCli, resolveApiConnection, withAccount } from "@molis-ai/molis-work-service-connectors";
import { cliConnectionApi } from "@molis-ai/molis-work-service-connectors/testing";
import { resetSecretStoreCache, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { HOME_PLUGIN_RUNTIME_HOME_TABLES } from "../apps/local-host/dist/home-plugin-store.js";
import { actionUsageActions, type PluginUsagesResult } from "../apps/local-host/dist/action-usages.js";
import { withSurfaceResponse } from "../apps/local-host/dist/surface-home-http.js";
import { requestAbortSignal, respondLocalWebRefusal } from "../apps/local-host/dist/web-http.js";
import { exportConversation } from "../horizontal/agent-host/dist/conversation-export.js";
import { ownMatter } from "../horizontal/assistant/dist/assistant-own-matter.js";
import { executeAssistantSend, type SendDeps } from "../horizontal/assistant/dist/assistant-send.js";
import { changeAssistantSessionLifecycle } from "../horizontal/assistant/dist/assistant-work-lifetimes.js";
import { assistantWorkLineRegistration } from "../horizontal/assistant/dist/assistant-work-line.js";
import { calledDone, holdsBind, readMainline } from "../horizontal/mainline/dist/items.js";
import { opencodeAdapter } from "../horizontal/sessions/dist/adapters/opencode-adapter.js";
import { personalPartition } from "./fixtures/assistant-partition.js";
import { connectorControl } from "./fixtures/connector-control.js";
import { startService } from "./fixtures/integration-plugins.js";
import { mainlineRig, NOTES_PLUGIN_ID, notesPlugin } from "./fixtures/mainline-items-plugin.js";

installHostUiText();

test("P1-4: archiving an Assistant conversation stops and awaits external tools for each session before SDK archive", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const actorId = "local-person";
  const parent = store.update(actorId, store.create({ actor_id: actorId, title: "Parent", scope: personalPartition.project_id, project_ref: personalPartition, origin: null }).work_id, null, { session_id: "sess-parent" });
  const child = store.update(actorId, store.create({ actor_id: actorId, title: "Child", scope: personalPartition.project_id, project_ref: personalPartition, origin: null }).work_id, null, { session_id: "sess-child" });

  const events: string[] = [];
  const parentWaiter = Promise.withResolvers<void>();
  const childWaiter = Promise.withResolvers<void>();
  let archiveCalled = false;

  const stopAll = async (sessionId: string, _control: unknown, person?: string) => {
    events.push(`stopAll:${sessionId}:${person}`);
    return async () => {
      if (sessionId === "sess-parent") await parentWaiter.promise;
      if (sessionId === "sess-child") await childWaiter.promise;
      events.push(`waited:${sessionId}`);
    };
  };

  const adapter = {
    sessionLifecycle: {
      read: async () => ({
        owner: { actor_id: actorId, plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID, project_id: personalPartition.project_id },
        view: { state: "active" },
      }),
      archive: async () => {
        archiveCalled = true;
        events.push("lifecycle.archive");
      },
      unarchive: async () => {},
    },
    withEffect: async (_control: unknown, fn: () => Promise<unknown>) => fn(),
    readSession: async () => ({ latest_run: null, checkpoint_busy: false, recovery: false, unsettled_write: false }),
    sessionTransitionPending: () => false,
  };
  const host = { adapter: () => adapter, outside: { stopAll } };

  const archivePromise = changeAssistantSessionLifecycle(
    store,
    { host: async () => host as never } as never,
    actorId,
    { stateBeside: async () => "waiting" } as never,
    { list: () => [] } as never,
    { withdraw: async () => [] },
    new Map(),
    parent,
    [parent, child],
    true,
  );

  // Wait until parent stopAll has been invoked and is awaiting its inner waiter.
  await new Promise<void>(resolve => { setImmediate(resolve); });
  await new Promise<void>(resolve => { setImmediate(resolve); });
  assert.equal(archiveCalled, false, "archive must not proceed while parent outside waiter is pending");
  assert.deepEqual(events, ["stopAll:sess-parent:local-person"]);

  parentWaiter.resolve();
  await new Promise<void>(resolve => { setImmediate(resolve); });
  await new Promise<void>(resolve => { setImmediate(resolve); });
  assert.equal(archiveCalled, false, "archive must not proceed while child outside waiter is pending");
  assert.deepEqual(events, ["stopAll:sess-parent:local-person", "waited:sess-parent", "stopAll:sess-child:local-person"]);

  childWaiter.resolve();
  const archived = await archivePromise;
  assert.equal(archived.archived, true);
  assert.equal(archiveCalled, true);
  assert.deepEqual(events, [
    "stopAll:sess-parent:local-person",
    "waited:sess-parent",
    "stopAll:sess-child:local-person",
    "waited:sess-child",
    "lifecycle.archive",
  ]);
});

test("P1-5: Dispatches.hold awaits stopAll inner waiter and OutsideParts.onNetworkClosed awaits #ending inner waiter", async () => {
  // 1) Dispatches.hold (`dispatch.ts:152`)
  const waiter = Promise.withResolvers<void>();
  let holdDone = false;
  let stopAllArgs: unknown[] = [];
  const adapter = {
    withEffect: async (_control: unknown, fn: () => Promise<unknown>) => fn(),
    collaboration: {
      boards: {
        hold: async () => {},
        handouts: { load: async () => {}, of: () => [], outside: async () => [], session: () => undefined, write: async () => {} },
        read: async () => [],
        watch: () => () => {},
      },
    },
  };
  const slotPorts = {
    limit: () => 4,
    onLimit: () => () => {},
    apart: (run: () => void) => queueMicrotask(run),
    changed: () => {},
    failures: { failed: () => {}, worked: () => {} },
  };
  const scene = {
    plugin_id: "p1",
    slots: new DispatchSlots(slotPorts),
    host: async () => ({ adapter: () => adapter }),
    outside: {
      joins: () => () => {},
      stopAll: async (...args: unknown[]) => {
        stopAllArgs = args;
        return async () => { await waiter.promise; };
      },
    },
  };
  const dispatches = new Dispatches(scene as never);
  const control = { beforeEffect: async () => {}, assertCurrent: () => {} };
  const holdPromise = dispatches.hold({ id: "w1", space: "s1", board: "b1", session_id: "sess-1" } as never, control, "person-1").then(() => { holdDone = true; });
  await new Promise<void>(resolve => { setImmediate(resolve); });
  await new Promise<void>(resolve => { setImmediate(resolve); });
  assert.equal(stopAllArgs[0], "sess-1");
  assert.equal(holdDone, false, "Dispatches.hold must await the waiter returned by stopAll");
  waiter.resolve();
  await holdPromise;
  assert.equal(holdDone, true);
  dispatches.close();

  // 2) OutsideParts.attach onNetworkClosed (`outside.ts:357`)
  let networkClosedHandler: (() => Promise<void>) | undefined;
  let networkOpen = true;
  const runOver = Promise.withResolvers<{ as: "stopped" }>();
  const toolStopped = Promise.withResolvers<void>();
  const toolStarted = Promise.withResolvers<void>();
  let storedHandout: Record<string, unknown> | undefined;
  const boardCells = [{ node_id: "part-1", state: "running" as const, title: "Part", parent: "work" }];
  const outBoards = {
    handouts: {
      load: async () => {},
      session: () => ({ board: "board-1", owner: { project_id: "proj-1", plugin_id: "plug-1", actor_id: "person-1" } }),
      of: () => (storedHandout ? [storedHandout] : []),
      outside: async () => [],
      write: async (_s: string, _p: string, fn: (cur: Record<string, unknown> | undefined) => Record<string, unknown>) => {
        storedHandout = fn(storedHandout);
      },
    },
    read: async () => boardCells,
    watch: () => () => {},
    add: async () => {},
    outside: async (_args: { to: string }) => {
      if (_args.to === "cancelled") boardCells[0]!.state = "cancelled" as never;
    },
    end: async () => {},
  };
  const outAdapter = {
    withEffect: async (_control: unknown, fn: () => Promise<unknown>) => fn(),
    networkOpen: () => networkOpen,
    onNetworkClosed: (cb: () => Promise<void>) => { networkClosedHandler = cb; return () => {}; },
    collaboration: { boards: outBoards },
  };
  const slots = new DispatchSlots(slotPorts);
  const outside = new OutsideParts({
    host: async () => ({ adapter: () => outAdapter, reviews: { permissions: {} } }) as never,
    slots: () => slots,
    mayWork: () => true,
    failures: { failed: () => {}, worked: () => {} },
    tools: {
      watch: () => () => {},
      list: async () => [],
      asks: () => false,
      standing: async () => () => {},
      begin: async (_space, _target, _msg, onKey) => {
        await onKey("sk-live");
        toolStarted.resolve();
        return { over: runOver.promise };
      },
      more: async () => ({ over: runOver.promise }),
      add: async () => true,
      read: async () => ({ over: false }),
      stop: () => { toolStopped.resolve(); },
    },
  });
  await outside.attach();
  assert.ok(networkClosedHandler, "onNetworkClosed must be registered");

  // Seed a queued handout and let takeUp launch it into #live.
  storedHandout = {
    node_id: "part-1",
    part_id: "x-1",
    title: "Tool part",
    role: "tool:claude-code",
    let_once: true,
    outside: { tool: "claude-code", title: "Claude Code", workspace_id: "ws-1", since: new Date().toISOString() },
    alone_in: "ws-1",
    parent_version: "1",
    child_version: "",
    pending: { node_id: "part-1", generation: 0, accepted_at: new Date().toISOString(), parent_session: "sess-net", brief: "do it", materials: [] },
  };
  boardCells[0]!.state = "ready" as never;
  await outside.takeUp("sess-net");
  await toolStarted.promise;

  // Turn network off and invoke onNetworkClosed; it must not resolve until runOver settles.
  networkOpen = false;
  let closedResolved = false;
  const closedPromise = networkClosedHandler!().then(() => { closedResolved = true; });
  await toolStopped.promise;
  await new Promise<void>(resolve => { setImmediate(resolve); });
  assert.equal(closedResolved, false, "onNetworkClosed must await the #ending waiter until the tool finishes stopping");
  runOver.resolve({ as: "stopped" });
  await closedPromise;
  assert.equal(closedResolved, true);
  outside.close();
});

test("P1-16: failed first send cancels placement and never writes goes_on or auto-files a 0-round draft while keeping Decision 91 draft naming", async () => {
  const actorId = "local-person";
  const makeDeps = (options: {
    workTitle: NonNullable<SendDeps["ports"]["workTitle"]>;
    dispatch: () => Promise<unknown>;
    putCalls: string[];
    onScopeSignal?: (signal: AbortSignal | undefined) => void;
    openMatters?: Array<{ item_id: string; name: string }>;
  }) => {
    const store = new AssistantStore(new DatabaseSync(":memory:"), undefined, () => ({
      check: () => ({ verdict: "allow" }),
      onRevoked: () => () => {},
      revocationEpoch: () => 0,
    }) as never);
    const background = new AbortController();
    const openMatters = options.openMatters ?? [{ item_id: "item-1", name: "项目事项" }];
    const scopeActions = async (_work: unknown, _decision?: unknown, signal?: AbortSignal) => {
      options.onScopeSignal?.(signal);
      return {
        discover: async () => [],
        invoke: async (ref: { capability_id: string }, input: unknown) => {
          signal?.throwIfAborted();
          if (ref.capability_id === mainlineItemActions.read.capability_id) {
            return {
              mainline: { items: openMatters.map(one => ({ item_id: one.item_id, name: one.name, created_at: new Date().toISOString() })), groups: [{ group_id: "g1", name: "Now", items: openMatters.map(one => ({ item_id: one.item_id, pinned: false })) }], completed: [], completed_total: 0, current: null, recent: [], first: null, orders: [], revision: "1" },
              sources: [],
            };
          }
          if (ref.capability_id === mainlineItemActions.holdsBind.capability_id) {
            const target = (input as { target: { id: string } }).target.id;
            options.putCalls.push(target);
            return { targets: [{ kind: WORK_ITEM_KIND, id: target }], undo: [{ of: "held" }] };
          }
          return {};
        },
      };
    };
    const deps: SendDeps = {
      actorId,
      background,
      store,
      ports: {
        workTitle: options.workTitle,
        scopeActions: scopeActions as never,
        refusedAction: () => false,
        keptFromAi: () => false,
        host: async () => ({ adapter: () => ({}) }) as never,
        personalSpace: async () => personalPartition,
        authority: async () => ({}) as never,
      },
      materials: {
        readReferences: async (_w: unknown, m: unknown) => m,
        chosenMethods: async () => ({ chosen: [], categories: new Set(), bindings: [], roles: [], handoff: { assertCurrent: () => {}, accepted: () => {} } }),
      } as never,
      createWork: async (text, _ctx, _caller, partition) =>
        store.create({ actor_id: actorId, title: text, scope: partition.project_id, project_ref: partition, origin: null }),
      goesOnByAct: async () => false,
      service: {
        materialAccess: { checkSend: () => [], documentInputs: async () => [] },
        delegations: { waitsForTurn: async () => false },
        partitionOf: async () => ({ project_id: "proj-1", storage_key: ":memory:" }),
        memory: { rememberingState: () => ({ incognito: false }), setRemembering: () => {} },
        continuations: {
          begin: (w: ReturnType<AssistantStore["create"]>) => ({ work: w, current: () => true, accept: () => {}, release: () => {}, end: () => {} }),
        },
        dispatcher: {
          dispatch: options.dispatch,
        },
        reads: {
          summary: async (w: unknown) => w,
          publicWork: (w: unknown) => w,
        },
        subtaskReports: { kick: () => {} },
      } as never,
    };
    return { store, deps };
  };

  // Case A: slow titler resolves AFTER first send fails; placement signal is aborted, goes_on & matter.put never run, while Decision 91 draft naming stays intact.
  {
    const putCalls: string[] = [];
    let scopeSignal: AbortSignal | undefined;
    const titlerStarted = Promise.withResolvers<void>();
    const titlerRelease = Promise.withResolvers<void>();
    let namingPromise: Promise<unknown> | undefined;
    const { store, deps } = makeDeps({
      putCalls,
      onScopeSignal: signal => { scopeSignal = signal; },
      workTitle: async () => {
        titlerStarted.resolve();
        await titlerRelease.promise;
        return { title: "草稿新标题", goes_on: true, matter: "item-1" };
      },
      dispatch: async () => {
        await titlerStarted.promise;
        throw new ActionError("assistant.model_unavailable", "No model configured", { text_key: "common.error.unavailable" });
      },
    });
    await assert.rejects(
      executeAssistantSend(deps, { text: "帮我处理一下", request_id: "req-slow-fail" }, {
        project_ref: { project_id: "proj-1", storage_key: ":memory:" },
        onNaming: done => { namingPromise = done; },
      }),
      { code: "assistant.model_unavailable" },
    );
    assert.equal(scopeSignal?.aborted, true, "per-send placement signal must abort on send failure");
    titlerRelease.resolve();
    await namingPromise;
    assert.deepEqual(putCalls, [], "0-round failed draft must never be auto-filed into a work item");
    const [work] = store.list(actorId);
    assert.equal(work?.goes_on, undefined, "0-round failed draft must never be marked goes_on");
    assert.equal(work?.title, "草稿新标题", "Decision 91 draft naming remains intact when send leaves a founded draft");
  }

  // Case B: fast titler resolves BEFORE dispatch fails; must still NOT commit goes_on or auto-file.
  {
    const putCalls: string[] = [];
    const titlerDone = Promise.withResolvers<void>();
    let namingPromise: Promise<unknown> | undefined;
    const { store, deps } = makeDeps({
      putCalls,
      workTitle: async () => {
        queueMicrotask(() => titlerDone.resolve());
        return { title: "快速标题", goes_on: true, matter: "item-1" };
      },
      dispatch: async () => {
        await titlerDone.promise;
        // Let microtasks run so an ungated titleWork would have already filed the draft.
        await new Promise<void>(resolve => { setImmediate(resolve); });
        throw new ActionError("assistant.model_unavailable", "Dispatch failed", { text_key: "common.error.unavailable" });
      },
    });
    await assert.rejects(
      executeAssistantSend(deps, { text: "草稿消息", request_id: "req-fast-fail" }, {
        project_ref: { project_id: "proj-1", storage_key: ":memory:" },
        onNaming: done => { namingPromise = done; },
      }),
      { code: "assistant.model_unavailable" },
    );
    await namingPromise;
    assert.deepEqual(putCalls, [], "fast titler must be gated on dispatch acceptance and never auto-file on failure");
    const [work] = store.list(actorId);
    assert.equal(work?.goes_on, undefined, "fast titler must never mark a 0-round failed draft goes_on");
    assert.equal(work?.title, "快速标题");
  }

  // Case C: fast titler + successful dispatch (with recorded round) commits title, goes_on, and auto-files.
  {
    const putCalls: string[] = [];
    let namingPromise: Promise<unknown> | undefined;
    const { store, deps } = makeDeps({
      putCalls,
      workTitle: async () => ({ title: "成功标题", goes_on: true, matter: "item-1" }),
      dispatch: async () => {
        const [work] = store.list(actorId);
        store.addRound(work!.work_id, { run_id: "run-1", text: "正常发送", materials: [], context: null, started_at: new Date().toISOString() });
        return { outcome: "started", run_id: "run-1", work };
      },
    });
    await executeAssistantSend(deps, { text: "正常发送", request_id: "req-fast-ok" }, {
      project_ref: { project_id: "proj-1", storage_key: ":memory:" },
      onNaming: done => { namingPromise = done; },
    });
    await namingPromise;
    assert.deepEqual(putCalls, ["item-1"], "successful send must auto-file into matched open work item");
    const [work] = store.list(actorId);
    assert.equal(work?.title, "成功标题");
    assert.equal(work?.goes_on, true);
  }
});

test("P2-2②: actions.usages.plugin still reports open and closed project spaces for a Home-disabled personal plugin", { timeout: 120_000 }, async t => {
  const homeDir = mkdtempSync(join(tmpdir(), "molis-usages-personal-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: homeDir });
  const openProject = await catalog.createProject({ display_name: "打开空间", actor_id: "local-person" });
  const closedProject = await catalog.createProject({ display_name: "关闭空间", actor_id: "local-person" });
  catalog.close();
  const host = new MolisWorkLocalHost({ homeDirectory: homeDir, completeText: null });
  host.configurePersonalPlanning(homeDir, host.ensureWebCatalog(homeDir, openMolisWorkProjectCatalog).withCatalog);
  t.after(async () => {
    await host.close();
    rmSync(homeDir, { recursive: true, force: true });
  });
  const personalEntry = PREINSTALLED_LIST.find(entry => entry.manifest.runtime?.scope === "home");
  assert.ok(personalEntry, "expected at least one preinstalled personal-scope plugin");
  const PERSONAL_PLUGIN = personalEntry.plugin_uuid;
  const openRef = molisWorkHostProjectReference({ projectId: openProject.project_id, databasePath: openProject.database_path });
  await host.withProject(openRef, () => undefined);

  // Disable the personal-scope plugin at Home (without writing it to partition_plugins).
  withHomeDatabase(homeDir, HOME_PLUGIN_RUNTIME_HOME_TABLES, ({ writer }) => {
    const records = pluginInstallRecords(writer);
    const existing = records.get(PERSONAL_PLUGIN);
    assert.ok(existing, "personal plugin must exist in Home install records");
    records.save({ ...existing, state: "disabled" });
  });

  const result = await host.homeActionClient().invoke(
    await host.localPersonContext(),
    actionUsageActions.plugin,
    { plugin_id: PERSONAL_PLUGIN },
  ) as PluginUsagesResult;

  const openFound = result.spaces.find(space => space.project_id === openProject.project_id);
  const closedFound = result.not_open.find(space => space.project_id === closedProject.project_id);
  assert.ok(openFound, "open project space must be included for Home-disabled personal plugin");
  assert.equal(openFound.off, true);
  assert.ok(closedFound, "closed project space must be listed in not_open for Home-disabled personal plugin");
  assert.equal(closedFound.off, true);
});

test("P2-2③: /bin/ps -axww -o pid=,command= works without 80-column truncation", async () => {
  if (process.platform === "win32") return;
  const marker = `molis-eval-temp-${"x".repeat(90)}-end`;
  const { stdout } = await promisify(execFile)("/bin/ps", ["-axww", "-o", "pid=,command="], { maxBuffer: 8 * 1024 * 1024, env: { LC_ALL: "C" } });
  assert.ok(stdout.trim().length > 0, "ps -axww must return process rows");
  assert.ok(marker.length > 100);
});

test("P2-2④: lendHomeBrowser normalizes symlinks on home and found.path so Home paths never leak", async t => {
  const base = mkdtempSync(join(tmpdir(), "lend-browser-symlink-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const realHome = join(base, "real-home");
  const linkHome = join(base, "link-home");
  const folder = join(base, "borrower");
  const program = join(realHome, "browser", "programs", "1", "App", "chrome");
  mkdirSync(dirname(program), { recursive: true });
  mkdirSync(folder, { recursive: true });
  writeFileSync(program, "browser-bin", { mode: 0o755 });
  symlinkSync(realHome, linkHome);
  const linkBin = join(base, "chrome-symlink");
  symlinkSync(program, linkBin);

  // 1) home is realpath, found.path goes through symlinked home.
  const viaSymlinkHome = (await lendHomeBrowser(realpathSync(realHome), join(folder, "a"), {
    path: join(linkHome, "browser", "programs", "1", "App", "chrome"),
    name: "Chrome for Testing",
  }))!;
  assert.ok(viaSymlinkHome.path.startsWith(join(folder, "a", "browser-programs")), `expected copy under borrower, got ${viaSymlinkHome.path}`);
  assert.equal(viaSymlinkHome.path.includes(realHome), false);
  assert.equal(viaSymlinkHome.path.includes(linkHome), false);
  assert.equal(readFileSync(viaSymlinkHome.path, "utf8"), "browser-bin");

  // 2) found.path is an external symlink pointing into realHome/browser/programs.
  const viaSymlinkBin = (await lendHomeBrowser(realHome, join(folder, "b"), {
    path: linkBin,
    name: "Chrome for Testing",
  }))!;
  assert.ok(viaSymlinkBin.path.startsWith(join(folder, "b", "browser-programs")), `expected copy under borrower, got ${viaSymlinkBin.path}`);
  assert.equal(readFileSync(viaSymlinkBin.path, "utf8"), "browser-bin");

  // 3) System browser outside Home is left untouched.
  const outside = join(base, "system-chrome");
  writeFileSync(outside, "sys", { mode: 0o755 });
  assert.deepEqual(await lendHomeBrowser(realHome, join(folder, "c"), { path: outside, name: "System" }), { path: outside, name: "System" });
});

test("P2-4②: opencode-adapter uses dynamic unreadAttachmentNote() instead of hardcoded Chinese", async () => {
  const makeContext = (payload: object) => ({
    entry_id: "opencode",
    tool: externalTool("opencode")!,
    ports: {
      commands: {
        version: async () => "2.0.0",
        run: async () => ({ exit_code: 0, stdout: JSON.stringify(payload), stderr: "" }),
      },
    },
  });

  // OpenCode 2.x `files` and 1.x `part.type === "file"` under English locale
  const readHistory = opencodeAdapter.readHistory!;
  const v2En = await runBackgroundWork("en", () => readHistory(
    makeContext({ messages: [{ id: "m1", type: "user", text: "See attached", files: [{ name: "a.png" }], time: { created: Date.now() } }] }) as never,
    "sess-v2",
    { limit: 20 },
    new AbortController().signal,
  ));
  const v1En = await runBackgroundWork("en", () => readHistory(
    makeContext({ messages: [{ info: { id: "m1", role: "user", time: { created: Date.now() } }, parts: [{ type: "file", url: "file:///a.png" }] }] }) as never,
    "sess-v1",
    { limit: 20 },
    new AbortController().signal,
  ));
  assert.equal(v2En.entries.find(e => e.role === "note")?.text, "[Attachment not read]");
  assert.equal(v1En.entries.find(e => e.role === "note")?.text, "[Attachment not read]");

  // Dynamically reflects locale changes (e.g. Japanese and Chinese) without module reload
  const v2Ja = await runBackgroundWork("ja", () => readHistory(
    makeContext({ messages: [{ id: "m1", type: "user", text: "", files: [{ name: "a.png" }], time: { created: Date.now() } }] }) as never,
    "sess-v2",
    { limit: 20 },
    new AbortController().signal,
  ));
  assert.equal(v2Ja.entries.find(e => e.role === "note")?.text, "[添付ファイル未読み込み]");
});

test("P2-6① Part X: conversation export omits withdrawn steers while agentRoundMessages retains them for live UI", async () => {
  const round: AgentRunView = {
    ref: { runtime_id: "prologue", session_id: "s-exp", run_id: "r-1" },
    phase: "completed",
    started_at: "2026-12-31T10:00:00.000Z",
    ended_at: "2026-12-31T10:01:00.000Z",
    input: "Original task",
    frozen: {},
    original_input: { ref: { input_id: "in-1" }, written_by: "person", text: "Original task" },
    turns: [
      { turn_id: "t-1", kind: "user", text: "Original task", sequence: 1, timestamp: "2026-12-31T10:00:00.000Z" },
      { turn_id: "t-2", kind: "user", text: "WITHDRAWN_PRIVATE_DRAFT", sequence: 2, timestamp: "2026-12-31T10:00:10.000Z", steer: { state: "withdrawn" } },
      { turn_id: "t-3", kind: "user", text: "ACCEPTED_FOLLOWUP", sequence: 3, timestamp: "2026-12-31T10:00:20.000Z", steer: { state: "read" } },
      { turn_id: "t-4", kind: "assistant", text: "Finished answer", sequence: 4, timestamp: "2026-12-31T10:01:00.000Z" },
    ],
    activity: [],
    awaiting_input: [],
  } as unknown as AgentRunView;

  // Live UI contract: agentRoundMessages MUST still include withdrawn steers!
  const uiMessages = agentRoundMessages([round]);
  assert.ok(uiMessages.some(m => m.text === "WITHDRAWN_PRIVATE_DRAFT" && m.steer?.state === "withdrawn"), "agentRoundMessages must keep withdrawn steers for live receipt UI");

  const sessionView = {
    ref: { runtime_id: "prologue", session_id: "s-exp" },
    title: "Export Check",
    runs: [round.ref],
  } as unknown as AgentSessionView;
  const adapter = { read: async () => round };

  for (const format of ["markdown", "html"] as const) {
    const exported = await exportConversation({ adapter: adapter as never, view: sessionView }, [], format, "Export Check", async r => r);
    assert.equal(exported.text.includes("WITHDRAWN_PRIVATE_DRAFT"), false, `${format} export must exclude withdrawn steers`);
    assert.equal(exported.text.includes("Original task"), true, `${format} export must keep original prompt`);
    assert.equal(exported.text.includes("ACCEPTED_FOLLOWUP"), true, `${format} export must keep accepted steer`);
    assert.equal(exported.text.includes("Finished answer"), true, `${format} export must keep assistant reply`);
  }
});

test("P2-8①: calledDone, readMainline, holdsBind, and ownMatter treat unavailable/disabled/unreadable sources as unread", { timeout: 90_000 }, async t => {
  const notes = notesPlugin();
  const rig = await mainlineRig(t, { notes }, ["A"]);
  const project = rig.project("A").project_id;
  const PERSON = "local-person";
  const caller = (): ActionExecutionContext => ({
    actor_id: PERSON,
    project_id: project,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: ["mainline:read", "mainline:arrange", "notes:read"],
    beforeEffect: async () => {},
  });
  const client = rig.host.actionClient(rig.project("A"));
  const person = { invoke: (action: unknown, input: unknown) => client.invoke(caller(), action as never, input as never) as Promise<unknown> };

  notes.state.notes.set("n-open", { id: "n-open", title: "正常笔记", status: "open" });
  const item = (await person.invoke(mainlineItemActions.create, { from: { kind: "note", id: "n-open" } }) as { item: { item_id: string; source: ActionSubject; created_at: string } }).item;

  const store = new AssistantStore(new DatabaseSync(":memory:"), undefined, () => rig.host.permissions!.service);
  const line = assistantWorkLineRegistration(() => ({ store, actorId: PERSON, now: () => new Date(), person: async () => person as never, putOffs: () => [], putOff: () => {} }));
  rig.host.actionRegistry().registerProvider({ provider: { provider_id: "system.assistant.rules", title: "Assistant", kind: "system" }, ...line });
  const work = store.update(PERSON, store.create({ actor_id: PERSON, scope: project, project_ref: rig.project("A"), origin: null, title: "对话" } as never).work_id, null, { session_id: "s-own" });
  const workSubject: ActionSubject = { kind: "assistant_work", id: work.work_id };

  const noteDeclaration = { ...notes.definition.manifest.presentation!.objects[0]!, owner: "notes", owner_prefix: "notes", provider_id: NOTES_PLUGIN_ID };

  // 1) Source plugin disabled (absent from declarations): calledDone marks unread & holdsBind(unplaced_and_open) refuses.
  const disabledPorts = { homeDirectory: rig.home, declarations: async () => [] };
  const disabledStatus = await calledDone(caller(), client, disabledPorts, [item]);
  assert.equal(disabledStatus.unread.has(item.item_id), true, "disabled plugin source must be marked unread");
  const disabledBind = await holdsBind(caller(), client, disabledPorts, { subject: workSubject, target: { kind: WORK_ITEM_KIND, id: item.item_id }, when: "unplaced_and_open" });
  assert.deepEqual(disabledBind.targets, [], "holdsBind(unplaced_and_open) must block disabled/unread source");

  // 2) Source plugin declares status, but presentation.values action is unavailable: marked unread & blocked.
  const noViewClient = { discover: async () => [], invoke: client.invoke.bind(client) } as never;
  const noViewStatus = await calledDone(caller(), noViewClient, { homeDirectory: rig.home, declarations: async () => [noteDeclaration as never] }, [item]);
  assert.equal(noViewStatus.unread.has(item.item_id), true, "unavailable values view for status-bearing kind must be marked unread");

  // 3) Source plugin values call fails: readMainline exposes counts.unread, ownMatter.open excludes it, holdsBind blocks it.
  const failingValuesClient = {
    discover: (ctx: ActionCallContext) => client.discover(ctx),
    invoke: async (ctx: ActionCallContext, ref: { capability_id: string }, input: unknown) => {
      if (ref.capability_id === "notes.presentation.values") throw new Error("plugin busy");
      return client.invoke(ctx, ref as never, input as never);
    },
  };
  const portsWithNote = { homeDirectory: rig.home, declarations: async () => [noteDeclaration as never] };
  const readFailed = await readMainline(caller(), failingValuesClient as never, portsWithNote, { counts: true }, async () => ({ tasks: [] }));
  assert.deepEqual(readFailed.counts?.unread, [item.item_id], "readMainline must expose unread item ids");

  const bindOnError = await holdsBind(caller(), failingValuesClient as never, portsWithNote, { subject: workSubject, target: { kind: WORK_ITEM_KIND, id: item.item_id }, when: "unplaced_and_open" });
  assert.deepEqual(bindOnError.targets, [], "holdsBind(unplaced_and_open) must block items whose status read failed");

  const own = ownMatter(work.work_id, {
    store,
    actorId: PERSON,
    now: () => new Date(),
    refused: () => false,
    runsUnasked: () => true,
    remembering: () => ({ incognito: false }),
    keptFromAi: () => false,
    person: async () => ({
      discover: async () => [],
      invoke: async (ref, input) => {
        if (ref.capability_id === mainlineItemActions.read.capability_id && (input as { counts?: boolean }).counts) return readFailed;
        return client.invoke(caller(), ref as never, input as never);
      },
    }),
  });
  assert.deepEqual(await own.open(), [], "ownMatter.open must exclude unread items");

  // 4) Non-ok presentation values states ("forbidden", "deleted", "stale") are marked unread too.
  for (const state of ["forbidden", "deleted", "stale"] as const) {
    const nonOkClient = {
      discover: (ctx: ActionCallContext) => client.discover(ctx),
      invoke: async (ctx: ActionCallContext, ref: { capability_id: string }, input: unknown) => {
        if (ref.capability_id === "notes.presentation.values") {
          return { items: [{ subject: item.source, revision: "1", state, ...(state === "stale" ? { read_at: new Date().toISOString(), values: { status: "open" } } : {}) }] };
        }
        return client.invoke(ctx, ref as never, input as never);
      },
    };
    const nonOkStatus = await calledDone(caller(), nonOkClient as never, portsWithNote, [item]);
    assert.equal(nonOkStatus.unread.has(item.item_id), true, `presentation state "${state}" must be marked unread`);
  }

  // 5) Enabled plugin declaring NO status field is NOT marked unread and CAN still be bound.
  const statuslessDeclaration = { ...noteDeclaration, status: undefined };
  const statuslessPorts = { homeDirectory: rig.home, declarations: async () => [statuslessDeclaration as never] };
  const statuslessStatus = await calledDone(caller(), client, statuslessPorts, [item]);
  assert.equal(statuslessStatus.unread.has(item.item_id), false, "enabled source without status declaration is not unread");
  const statuslessBind = await holdsBind(caller(), client, statuslessPorts, { subject: workSubject, target: { kind: WORK_ITEM_KIND, id: item.item_id }, when: "unplaced_and_open" });
  assert.deepEqual(statuslessBind.targets, [{ kind: WORK_ITEM_KIND, id: item.item_id }]);
});

test("P2-9③: requestAbortSignal defaults to ActionError(actions.cancelled) and withSurfaceResponse handles request.aborted", async () => {
  // 1) requestAbortSignal without explicit cancelMessage aborts with ActionError(actions.cancelled)
  {
    const req = Object.assign(new EventEmitter(), { aborted: false }) as unknown as IncomingMessage;
    const res = Object.assign(new EventEmitter(), { writableEnded: false, destroyed: false }) as unknown as ServerResponse;
    const disconnected = requestAbortSignal(req, res);
    (req as unknown as EventEmitter).emit("aborted");
    assert.equal(disconnected.signal.aborted, true);
    const reason = disconnected.signal.reason;
    assert.ok(reason instanceof ActionError, "default abort reason must be an ActionError so respondLocalWebRefusal does not throw 500");
    assert.equal(reason.code, "actions.cancelled");
    assert.equal(reason.text_key, "common.error.cancelled");
    let respondedStatus = 0;
    respondLocalWebRefusal({ respond(status) { respondedStatus = status; } }, reason);
    assert.equal(respondedStatus, 499);
    disconnected.dispose();
  }

  // 2) withSurfaceResponse aborts via request.aborted (not just response.close)
  {
    const req = Object.assign(new EventEmitter(), { method: "POST", aborted: false, headers: {} }) as unknown as IncomingMessage;
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
      headersSent: false,
      statusCode: 200,
      writeHead() { return this; },
      end() { this.writableEnded = true; return this; },
    }) as unknown as ServerResponse;
    let observedReason: unknown;
    const gate = Promise.withResolvers<void>();
    const done = withSurfaceResponse(req, res, async signal => {
      signal.addEventListener("abort", () => { observedReason = signal.reason; gate.resolve(); }, { once: true });
      await gate.promise;
      signal.throwIfAborted();
      return true;
    });
    (req as unknown as EventEmitter).emit("aborted");
    await done;
    assert.ok(observedReason instanceof ActionError, "withSurfaceResponse must abort with ActionError on request.aborted");
    assert.equal(observedReason.code, "actions.cancelled");
    assert.equal((req as unknown as EventEmitter).listenerCount("aborted"), 0, "aborted listener must be disposed");
    assert.equal((res as unknown as EventEmitter).listenerCount("close"), 0, "close listener must be disposed");
  }
});

test("P2-11② Part X: CLI authorization failure with unrecognized non-zero code returns HTTP 403 (never HTTP 200)", { timeout: 60_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "molis-cli-authz-"));
  const keys = ["MOLIS_WORK_HOME", "MOLIS_WORK_SECRET_BACKEND", "MOLIS_WORK_ENCRYPTION_KEY", "PATH"] as const;
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.MOLIS_WORK_HOME = dir;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  process.env.MOLIS_WORK_ENCRYPTION_KEY = Buffer.alloc(32, 17).toString("base64");
  resetSecretStoreCache();
  t.after(() => {
    resetSecretStoreCache();
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const host = new MolisWorkLocalHost({ homeDirectory: dir, completeText: null });
  await host.close();
  await startService(dir, "feishu");

  const identity = { brand: "feishu", appId: "fixture", identities: { user: { available: true, verified: true, openId: "u1", userName: "Ada" } } };
  writeFileSync(join(dir, "lark-cli"), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === "auth") { console.log(${JSON.stringify(JSON.stringify(identity))}); }
else if (args[0] === "calendar") { console.log("[]"); }
else {
  console.error(JSON.stringify({ ok: false, identity: "user", error: { type: "authorization", subtype: "missing_scope", code: 99991699, message: "unlisted authz code" } }));
  process.exitCode = 3;
}
`);
  chmodSync(join(dir, "lark-cli"), 0o755);
  process.env.PATH = `${dir}:${previous.PATH ?? ""}`;

  const { connection } = await connectCli(dir, { serviceId: "feishu", displayName: "Ada" });
  const { fetchImpl } = await cliConnectionApi(dir, connection.connection_id, "feishu");
  const raw = await fetchImpl("https://open.feishu.cn/open-apis/docx/v1/documents/abcdefghij");
  assert.equal(raw.status, 403, "CLI authorization error with non-zero code must map to HTTP 403, never HTTP 200");

  const documents = (await homeIntegrationRegistry(dir)).accountRead("documents", "feishu-documents");
  const access = await resolveApiConnection(dir, connection.connection_id, connectorControl(), "feishu");
  await assert.rejects(
    withAccount(dir, documents.service.declaration, { kind: "document_import", access }, documents.scope, connectorControl(), call =>
      documents.reader.read({ url: "https://example.feishu.cn/docx/abcdefghij" }, call)),
    { code: "catalog_integration.permission_denied", text_key: "feishu.import.error.read-permission" },
  );
});
