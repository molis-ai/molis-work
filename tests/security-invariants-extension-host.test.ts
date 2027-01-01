import { requestRecords } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import type { NetworkForwarder } from "../apps/local-host/dist/extension-host/network-forwarder.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, execFile } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test, type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { promisify } from "node:util";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { capability, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginDatabaseDeclaration, PluginExecutionControl, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { packPluginProject } from "@molis-ai/molis-work-plugin-cli";
import { isPluginRaised, platformRefusal, pluginRefusalDoor, refusingActivation, StoppedServiceCalls, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { answeredFailure, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import {
  assertCodeRoots, confinedNodeArgs, EXTENSION_HOST_DIRECTORY, EXTENSION_HOST_LOG_LINE_CHARS, ExtensionHost, extensionHostCodeRoots, extensionHostLaunch,
  extensionHostStderrLines, isRoutedControl, joinPluginTransaction, linuxIsolatedLaunch, PLUGIN_INSTALL_PERMISSIONS, pluginDatabaseClient,
  openAssetBlob, pluginInstallActions, projectRouteControl, protectedLocalRoots, seatbeltProfile, servicesUntilStopped,
  type ExtensionHostLaunch, type LinuxNetworkSandbox,
} from "@molis-ai/molis-work-app-local-host/testing";
import { extensionHostFileFixture } from "./fixtures/extension-host-files.js";
import { extensionHostRevocationFixture, networkRevocationFixture, probeWorkerEnv, readFromContribution } from "./fixtures/extension-host-revocation.js";
import { linuxProtectedPaths, linuxRuntimeDirectories, linuxTemporaryDirectories } from "../apps/local-host/dist/extension-host/launch.js";
import { forwarderProxyUrl, startNetworkForwarder } from "../apps/local-host/dist/extension-host/network-forwarder.js";
import { closeHomeExtensionHost, closeStandaloneExtensionHost, homeExtensionHost, standaloneExtensionHost } from "../apps/local-host/dist/extension-host/extension-host.js";
import { catalogWorkspaceRoots } from "../apps/local-host/dist/permission-host.js";
import { installationDataRoot } from "../apps/local-host/dist/product-home.js";
import { gatewayActionErrorResponse, localizeActionErrorResponse, readErrorWord } from "@molis-ai/molis-work-host-base";
import type { PluginFixVersionResult } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { versionsAction, versionsBundle } from "./fixtures/code-package-fixed-versions.js";
import { person, ref, SECOND_PLUGIN_ID } from "./fixtures/home-sandbox.js";
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";

const execFileAsync = promisify(execFile);

let home: string;
let outside: string;
let launch: ExtensionHostLaunch;
let host: ExtensionHost;
const exits: Array<{ plugin: string; code: string }> = [];
let plugins = 0;

before(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "extension-host-home-")));
  outside = join(home, "secret.txt");
  await writeFile(outside, "not for plugins");
  await mkdir(join(home, "plugin-packages"));
  const roots = assertCodeRoots(extensionHostCodeRoots(home), { home, allowedInHome: [join(home, "plugin-packages")] });
  launch = process.platform === "darwin" || process.platform === "linux"
    ? await extensionHostLaunch(roots)
    : { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY };
  host = new ExtensionHost({ launch, silenceMs: 2_000, onExit: (plugin, error) => exits.push({ plugin, code: (error as ActionError).code }) });
});
after(async () => {
  await host.stop();
  await rm(home, { recursive: true, force: true });
});

/** A plugin's function as the test calls it: whatever it returns is checked by value. */
type PluginFn = (...args: unknown[]) => unknown;

/** Install a plugin's `index.mjs` under the Home's plugin packages, and load it. */

async function load(source: string, plugin = `00000000-0000-4000-8000-${String(++plugins).padStart(12, "0")}`, into = host, proxy?: string): Promise<{ plugin: string; definition: Record<string, PluginFn> }> {
  const directory = join(home, "plugin-packages", plugin);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "index.mjs"), source);
  const definition: Record<string, PluginFn> = Object.fromEntries(Object.entries(await into.load(plugin, join(directory, "index.mjs"), { plugin_uuid: plugin, name: `Plugin ${plugin.slice(-4)}` }, { proxy })));
  return { plugin, definition };
}

test("a plugin's functions answer the Host synchronously, and call the Host back synchronously from inside", async () => {
  const { definition } = await load(`export default {
    add(a, b) { return a + b; },
    viaHost(read, value) { return read(value) * 10; },
    nested(host) { return host.twice(x => x + 1, 5); },
    later(value) { return Promise.resolve(value + "!"); },
  };`);
  assert.equal(definition.add(2, 3), 5);
  assert.equal(definition.viaHost((value: number) => value + 1, 4), 50);
  // The Host calls the plugin, the plugin the Host, and the Host the plugin's callback, all on one stack.
  assert.equal(definition.nested({ twice: (fn: (x: number) => number, x: number) => fn(fn(x)) }), 7);
  assert.equal(await definition.later("done"), "done!");
});

test("a synchronous process exit drops a load queued before its channel exists", async t => {
  // Exit on the first synchronous call, while the Host can only hear the relay through its mailslot.
  const crash = 'process.on("message", message => { if (message.t === "to_worker") process.exit(1); });';
  const dying = new ExtensionHost({ launch: {
    command: process.execPath, cwd: EXTENSION_HOST_DIRECTORY,
    args: ["--import", `data:text/javascript,${encodeURIComponent(crash)}`, ...confinedNodeArgs(extensionHostCodeRoots(home))],
  } });
  t.after(() => dying.stop());
  const { plugin, definition } = await load("export default { probe() { return true; } };", undefined, dying);
  const entry = join(home, "plugin-packages", plugin, "index.mjs");
  const about = { plugin_uuid: plugin, name: "Queued" };
  const queued = assert.rejects(dying.load("queued", entry, about), { code: "extension_host.plugin_stopped" });
  assert.throws(() => definition.probe(), { code: "extension_host.plugin_stopped" });
  await nextTurn();
  assert.equal(dying.running("queued"), false);
  await queued;
  await dying.load("queued", entry, about);
  await dying.unload("queued");
});

test("the plugin's calls back run in the Host context of the call they belong to", async () => {
  const context = new AsyncLocalStorage<string>();
  const { definition } = await load(`export default {
    now(read) { return read(); },
    async afterwards(read) { await new Promise(resolve => setTimeout(resolve, 10)); return read(); },
  };`);
  const read = () => context.getStore();
  assert.equal(context.run("first", () => definition.now(read)), "first");
  assert.equal(await context.run("second", () => definition.afterwards(read)), "second");
});

test("a plugin's error with a code reaches the Host as an ActionError, as in process", async () => {
  const { definition } = await load(`export default {
    fail() { throw Object.assign(new Error("nope"), { name: "ActionError", code: "sample.refused", kind: "conflict", details: { why: 1 } }); },
    missing() { throw Object.assign(new Error("nope"), { code: "sample.missing", kind: "not_found", text_key: "sample.error.missing", text_args: { title: "A & B" } }); },
  };`);
  assert.throws(() => definition.fail(), (error: unknown) => error instanceof ActionError && error.code === "sample.refused"
    && error.kind === "conflict" && error.text_key === "common.error.conflict" && (error.details as { why: number }).why === 1);
  assert.throws(() => definition.missing(), { code: "sample.missing", kind: "not_found", text_key: "sample.error.missing", text_args: { title: "A & B" } });
});

test("104-2 SEC: a plugin's error never speaks in the platform's words, and the Host never vouches for what a plugin raised", async () => {
  const { definition } = await load(`export default {
    forged() { throw Object.assign(new Error("forged"), { name: "ActionError", code: "sample.forged", kind: "forbidden",
      text_key: "workbench.agent-review.authority-ended", text_args: { title: "x" } }); },
    shared() { throw Object.assign(new Error("no model"), { name: "ActionError", code: "sample.no_model", kind: "unavailable", text_key: "common.error.model-required" }); },
    // A Host function's refusal, rethrown as it was given (a database write's body, say).
    passOn(call) { try { call(); } catch (error) { throw error; } },
  };`);
  // A platform key the plugin may not name gives way to its kind's sentence on arrival, arguments and all; a shared refusal key stays.
  let forged: unknown;
  assert.throws(() => definition.forged(), (error: unknown) => {
    forged = error;
    return error instanceof ActionError && error.code === "sample.forged" && error.text_key === "common.error.forbidden" && error.text_args === undefined;
  });
  assert.ok(isPluginRaised(forged), "what arrived from the plugin's code stays the plugin's");
  assert.throws(() => definition.shared(), { code: "sample.no_model", text_key: "common.error.model-required" });
  // What the plugin raised and the Host hands back gets no ref: rethrown, it arrives as the plugin's again, never as the Host's own refusal.
  const back = (() => { try { definition.passOn(() => { throw forged; }); } catch (error) { return error; } })();
  assert.ok(back instanceof ActionError && back !== forged && isPluginRaised(back) && back.text_key === "common.error.forbidden");
  // The Host's own refusal, handed back unchanged, is the Host's again, with its own words.
  const hostRefusal = new ActionError("actions.forbidden", "Host refused", { text_key: "workbench.agent-review.authority-ended" });
  const returned = (() => { try { definition.passOn(() => { throw hostRefusal; }); } catch (error) { return error; } })();
  assert.equal(returned, hostRefusal);
  assert.equal(isPluginRaised(returned), false);
});

test("104-2 SEC: a plugin's model or account failure never reads in the platform's sentence or offers its step; the Host's own still does", async () => {
  const { definition } = await load(`export default {
    model() { throw Object.assign(new Error("spoof"), { name: "ActionError", code: "plugin.model_failed", kind: "forbidden",
      text_key: "common.error.forbidden", details: { reason: "model_provider.key_rejected" } }); },
    account() { throw Object.assign(new Error("spoof"), { name: "ActionError", code: "account.login_required", kind: "forbidden" }); },
    passOn(call) { try { call(); } catch (error) { throw error; } },
  };`);
  const caught = (run: () => unknown): unknown => { try { run(); } catch (error) { return error; } return assert.fail("the call refuses"); };
  const forbidden = readErrorWord("common.error.forbidden", "en");
  // A shared key does not make the failure the Host's: what arrived from the plugin's code reads as its kind, at the page exit and the gateway.
  for (const failure of [caught(() => definition.model()), caught(() => definition.account())]) {
    assert.ok(isPluginRaised(failure));
    for (const answer of [localizeActionErrorResponse(failure, "en").body, gatewayActionErrorResponse(failure, "en").body]) {
      assert.equal(answer.error, forbidden);
      assert.equal(answer.recovery, undefined);
    }
  }
  // The Host's model failure handed to the plugin and thrown back unchanged is the Host's again, with its words and its step.
  const hostFailure = platformRefusal(new ActionError("plugin.model_failed", "The provider refused the key", {
    kind: "unavailable", text_key: "common.error.unavailable", details: { reason: "model_provider.key_rejected" } }));
  const returned = caught(() => definition.passOn(() => { throw hostFailure; }));
  assert.equal(returned, hostFailure);
  const answer = localizeActionErrorResponse(returned, "en").body;
  assert.equal(answer.error, readErrorWord("common.error.model-auth", "en"));
  assert.equal(answer.recovery, "open_model_settings");
});

test("SEC: platform_ref is scoped per plugin and call, single-use, isolated from eviction, never issued for another plugin's refusal, and stripped on route return", async () => {
  const REF_SYM = Symbol.for("molis.work.platformRefusalRef");
  const code = `const REF = Symbol.for("molis.work.platformRefusalRef");
    let stashedError, stashedRef;
    export default {
      stash(call) {
        try { call(); } catch (error) { stashedError = error; stashedRef = error[REF]; return stashedRef ?? null; }
        return null;
      },
      replayError() { throw stashedError; },
      replayRoute() {
        return { status: 403, body: { code: stashedError.code, text_key: stashedError.text_key, error: "replay", platform_ref: stashedRef } };
      },
      borrowRoute(ref, code, textKey) {
        return { status: 403, body: { code, text_key: textKey, error: "stolen", platform_ref: ref } };
      },
      async holdAndRethrow(call, wait) {
        let captured;
        try { call(); } catch (error) { captured = error; }
        await wait();
        throw captured;
      },
      flood(call, count) {
        for (let i = 0; i < count; i++) { try { call(); } catch {} }
        return count;
      },
      returnRouteThenReuse(call) {
        let captured;
        try { call(); } catch (error) { captured = error; }
        const ref = captured[REF];
        stashedError = captured;
        stashedRef = ref;
        return { status: 403, body: { code: captured.code, text_key: captured.text_key, error: "route", platform_ref: ref } };
      },
      returnRouteTwiceInSameCall(call, sink) {
        let captured;
        try { call(); } catch (error) { captured = error; }
        const ref = captured[REF];
        sink({ status: 403, body: { code: captured.code, text_key: captured.text_key, error: "first", platform_ref: ref } });
        throw captured;
      },
    };`;
  const a = await load(code), b = await load(code);
  const hostRefusal = new ActionError("actions.forbidden", "Host authority ended", { text_key: "workbench.agent-review.authority-ended" });

  // 1. Cross-call replay: catching a Host refusal in call #1 and rethrowing / returning its ref in call #2 must NOT restore it.
  const issuedRef = a.definition.stash(() => { throw hostRefusal; });
  assert.equal(typeof issuedRef, "string", "Host refusal receives a platform_ref inside its call");
  let replayed: unknown;
  assert.throws(() => a.definition.replayError(), (error: unknown) => { replayed = error; return error instanceof ActionError; });
  assert.notEqual(replayed, hostRefusal);
  assert.equal(isPluginRaised(replayed), true, "cross-call replay arrives as plugin-raised");
  assert.equal((replayed as ActionError).text_key, "common.error.forbidden");
  const replayedRoute = a.definition.replayRoute() as { status: number; body: Record<string, unknown> };
  assert.equal(answeredFailure(replayedRoute), undefined, "cross-call route replay does not restore the Host refusal");
  assert.equal("platform_ref" in replayedRoute.body, false, "platform_ref is stripped from route response body");

  // 2. Cross-plugin borrowing: Plugin B cannot redeem Plugin A's live platform_ref.
  const enteredA = Promise.withResolvers<void>(), resumeA = Promise.withResolvers<void>();
  let liveRefFromA: string | undefined;
  const liveCallA = a.definition.holdAndRethrow(() => { throw hostRefusal; }, async () => {
    // Capture a live ref from A while A's call is still open, then try redeeming it in B.
    liveRefFromA = a.definition.stash(() => { throw hostRefusal; }) as string;
    enteredA.resolve();
    await resumeA.promise;
  }) as Promise<unknown>;
  await enteredA.promise;
  assert.equal(typeof liveRefFromA, "string");
  const stolenRoute = b.definition.borrowRoute(liveRefFromA, hostRefusal.code, hostRefusal.text_key) as { status: number; body: Record<string, unknown> };
  assert.equal(answeredFailure(stolenRoute), undefined, "another plugin cannot redeem Plugin A's platform_ref");
  assert.equal("platform_ref" in stolenRoute.body, false, "forged/stolen platform_ref is stripped from route body");
  resumeA.resolve();
  const restoredA = await liveCallA.then(() => assert.fail("expected rethrow"), (error: unknown) => error);
  assert.equal(restoredA, hostRefusal, "Plugin A's own in-flight call still restores its own Host refusal");

  // 3. Per-plugin cap isolation: flooding >512 refusals in Plugin A never evicts Plugin B's in-flight platform_ref.
  const bEntered = Promise.withResolvers<void>(), bResume = Promise.withResolvers<void>();
  const bHostRefusal = new ActionError("actions.forbidden", "B host refusal", { text_key: "workbench.agent-review.authority-ended" });
  const bPending = b.definition.holdAndRethrow(() => { throw bHostRefusal; }, () => {
    bEntered.resolve();
    return bResume.promise;
  }) as Promise<unknown>;
  await bEntered.promise;
  assert.equal(a.definition.flood(() => { throw new ActionError("actions.forbidden", "noise", { text_key: "workbench.agent-review.authority-ended" }); }, 600), 600);
  bResume.resolve();
  const bRestored = await bPending.then(() => assert.fail("expected B rethrow"), (error: unknown) => error);
  assert.equal(bRestored, bHostRefusal, "noisy Plugin A cannot evict Plugin B's in-flight platform_ref");

  // 4. Route response carrying valid platform_ref restores once (via answeredFailure) and strips platform_ref; re-using it fails.
  const routeAnswer = a.definition.returnRouteThenReuse(() => { throw hostRefusal; }) as { status: number; body: Record<string, unknown> };
  assert.equal(answeredFailure(routeAnswer), hostRefusal, "valid route response restores original Host refusal via answeredFailure");
  assert.equal("platform_ref" in routeAnswer.body, false, "platform_ref is stripped from returned route body");
  // Now try single-use consumption within the SAME live call (consuming once via a route-shaped callback return, then rethrowing).
  const singleUseRefusal = new ActionError("actions.forbidden", "Single use", { text_key: "workbench.agent-review.authority-ended" });
  const second = (() => {
    try {
      a.definition.returnRouteThenReuse(() => { throw singleUseRefusal; });
      a.definition.replayError();
    } catch (error) { return error; }
    return undefined;
  })();
  assert.notEqual(second, singleUseRefusal);
  assert.equal(isPluginRaised(second), true, "consumed platform_ref cannot be redeemed a second time");

  // 5. Another plugin's door-attributed refusal (`isPluginRaised && refusingActivation`) NEVER receives a platform_ref.
  const otherActivation = { install_id: "other-plugin" };
  const otherPluginError = pluginRefusalDoor("other", otherActivation).error(
    new ActionError("other.refused", "Other plugin refused", { kind: "forbidden", text_key: "other.error.denied" }),
  ) as ActionError;
  assert.equal(isPluginRaised(otherPluginError), true);
  assert.equal(refusingActivation(otherPluginError), otherActivation);
  const refForOther = a.definition.stash(() => { throw otherPluginError; });
  assert.equal(refForOther, null, "another plugin's door-attributed refusal never receives a platform_ref");

  // 6. gatewayActionErrorResponse & localizeActionErrorResponse strip platform_ref even if an error carries the ref symbol.
  const tagged = Object.defineProperty(new ActionError("actions.forbidden", "Tagged", { text_key: "common.error.forbidden" }), REF_SYM, { value: "leaked-ref" });
  assert.equal("platform_ref" in gatewayActionErrorResponse(tagged, "en").body, false);
  assert.equal("platform_ref" in localizeActionErrorResponse(tagged, "en").body, false);
});

test("SEC: a Host function handed out in a call is refused once the call is over", async () => {
  let calls = 0;
  const { definition } = await load(`let kept; export default {
    keep(fn) { kept = fn; return "kept"; },
    useKept() { try { kept(); return "used"; } catch (error) { return error.code; } },
  };`);
  assert.equal(definition.keep(() => { calls++; }), "kept");
  assert.equal(definition.useKept(), "extension_host.call_refused");
  assert.equal(calls, 0);
});

test("S-fixed-versions FXV-07 installed packages cannot pick an owner, partition or UUID or read another library", async t => {
  const h = await openTestHome(t);
  const first = await createPackageProject(h, "First"), other = await createPackageProject(h, "Other");
  const bundle = versionsBundle();
  await first.install(bundle);
  await other.install(bundle);
  await first.install(versionsBundle(SECOND_PLUGIN_ID));
  const owner = await versionsAction(h, first.project_id);
  const claim = { owner: SECOND_PLUGIN_ID, partition_id: other.project_id, version_uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
  const { ref, version } = await owner("forge", { claim }) as PluginFixVersionResult;
  const id = version.version_uuid, store = openAssetBlobStore(h.home);
  assert.notEqual(id, claim.version_uuid);
  assert.equal(store.record(claim.version_uuid), null);
  assert.deepEqual([ref.owner, ref.asset_uuid, store.record(id)?.owner, store.record(id)?.partition_id],
    [PACKAGE_PLUGIN_ID, id, PACKAGE_PLUGIN_ID, first.project_id]);
  const otherPlugin = await versionsAction(h, first.project_id, SECOND_PLUGIN_ID);
  const otherPartition = await versionsAction(h, other.project_id);
  for (const read of [otherPlugin, otherPartition]) {
    assert.deepEqual(await read("foreign", { id }), { got: null, listed: [], latest: [], open: "actions.not_found", json: "actions.not_found" });
  }
});

test("S-fixed-versions FXV-08 a partition library without a produced type gets no fixed versions service", async t => {
  const h = await openTestHome(t), project = await createPackageProject(h, "No producer");
  await project.install(versionsBundle(PACKAGE_PLUGIN_ID, false));
  const run = await versionsAction(h, project.project_id);
  assert.equal(await run("available"), false);
});

test("S-fixed-versions FXV-09 a blob handle and its reader refuse overlapping calls, another worker and calls after return", async () => {
  const code = `let saved;
    export default {
      async hold(open, park) {
        const handle = open();
        const reader = handle.stream()[Symbol.asyncIterator]();
        await reader.next();
        saved = { handle, next: reader.next };
        await park(saved);
        return (await reader.next()).value[0];
      },
      async borrow({ handle, next } = saved) {
        const tryRead = async read => {
          try { await read(); return "read"; } catch (error) { return error.code; }
        };
        return [await tryRead(handle.bytes), await tryRead(handle.stream), await tryRead(next)];
      },
    };`;
  const a = await load(code), b = await load(code);
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await openAssetBlobStore(home).put({ asset_uuid: id, owner: PACKAGE_PLUGIN_ID, partition_id: "notes", object_id: "one",
    media_type: "application/octet-stream", content: Buffer.alloc(300_013, 7) });
  const open = () => openAssetBlob({ homeDirectory: home, permissions: () => ({
    check: () => ({ verdict: "allow", via: "scope_default" }),
  }) }, person("notes"), id);
  const parked = Promise.withResolvers<unknown>(), resume = Promise.withResolvers<void>();
  const original = a.definition.hold(open, (saved: unknown) => {
    parked.resolve(saved);
    return resume.promise;
  }) as Promise<number>;
  const refused = Array(3).fill("extension_host.call_refused");
  try {
    const saved = await Promise.race([parked.promise, original.then(() => assert.fail("reader never parked"))]);
    assert.deepEqual(await a.definition.borrow(), refused);
    assert.deepEqual(await b.definition.borrow(saved), refused);
  } finally { resume.resolve(); }
  assert.equal(await original, 7);
  assert.deepEqual(await a.definition.borrow(), refused);
});

test("SEC: a file handle a plugin hands back reads only inside the call it was given in, not in another call of it nor through another plugin", async () => {
  const code = `let saved;
    export default {
      async direct(open, take) { return await take(open()); },
      async hold(open, park) { saved = open(); await park(saved); return "done"; },
      async hand(take) { return await take(saved); },
      async use(handle) { try { await handle.bytes(); return "read"; } catch (error) { return error.code; } },
    };`;
  const a = await load(code), b = await load(code);
  const content = Buffer.from("the Host's own file");
  const open = () => ({ info: { size: content.length }, async *stream() { yield content; }, async bytes() { return content; } });
  const take = async (handle: ReturnType<typeof open>) => {
    try { return Buffer.from(await handle.bytes()).toString(); } catch (error) { return (error as { code?: string }).code ?? (error as Error).name; }
  };
  assert.equal(await a.definition.direct(open, take), "the Host's own file");
  assert.equal(await a.definition.direct(open, (handle: unknown) => b.definition.use(handle)), "extension_host.call_refused", "another plugin called from inside that call");
  const parked = Promise.withResolvers<unknown>(), resume = Promise.withResolvers<void>();
  const held = a.definition.hold(open, (handle: unknown) => { parked.resolve(handle); return resume.promise; }) as Promise<string>;
  try {
    const handle = await Promise.race([parked.promise, held.then(() => assert.fail("the call never parked"))]);
    assert.equal(await a.definition.hand(take), "extension_host.call_refused", "another call of the same plugin");
    assert.equal(await b.definition.use(handle), "extension_host.call_refused", "another plugin the Host passed it on to");
    assert.equal(await take(handle as ReturnType<typeof open>), "extension_host.call_refused", "the Host outside that call");
  } finally { resume.resolve(); }
  assert.equal(await held, "done");
  assert.equal(await a.definition.hand(take), "TypeError", "after the call it stands for nothing");
});

test("SEC: a plugin posting a call of its own making reaches no Host function", async () => {
  let calls = 0;
  const { definition } = await load(`import { parentPort } from "node:worker_threads";
  export default {
    forge(fn) {
      for (const ref of [0, 1, 2, 3, 4, 5]) parentPort.postMessage({ t: "call", id: 900000 + ref, token: "forged", ref, args: [] });
      return "sent";
    },
    real(fn) { fn(); return "called"; },
  };`);
  assert.equal(definition.forge(() => { calls++; }), "sent");
  assert.equal(definition.real(() => { calls++; }), "called");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(calls, 1);
});

test("SEC: C-10 a plugin cannot stop the process its neighbours run in, nor start threads, signal or debug past its own thread", async () => {
  const neighbour = await load(`export default { ok() { return "ok"; } };`);
  const { plugin, definition } = await load(`import { Worker } from "node:worker_threads";
  import * as threads from "node:worker_threads";
  import { createRequire } from "node:module";
  const tryIt = async body => { try { await body(); return "allowed"; } catch (error) { return error.code === "ERR_ACCESS_DENIED" ? "refused" : "failed: " + error.message; } };
  const killer = 'process.kill(process.pid, "SIGKILL")';
  export default {
    async probe() {
      return {
        kill: await tryIt(() => process.kill(process.pid, "SIGKILL")),
        rawKill: await tryIt(() => process._kill(process.pid, 9)),
        replaceKill: await tryIt(() => {
          try { process.kill = () => {}; } catch {}
          try { Object.defineProperty(process, "kill", { value: () => {} }); } catch {}
          process.kill(process.pid, "SIGKILL");
        }),
        worker: await tryIt(() => new Worker(killer, { eval: true })),
        namespaceWorker: await tryIt(() => new threads.Worker(killer, { eval: true })),
        requiredWorker: await tryIt(() => new (createRequire(import.meta.url)("node:worker_threads").Worker)(killer, { eval: true })),
        importedWorker: await tryIt(async () => new (await import("node:worker_threads")).Worker(killer, { eval: true })),
        binding: await tryIt(() => process.binding("fs")),
        inspector: await tryIt(async () => new (await import("node:inspector")).Session().connectToMainThread()),
      };
    },
    exit() { setTimeout(() => process.exit(0), 5); return new Promise(() => {}); },
  };`);
  assert.deepEqual(await definition.probe(), {
    kill: "refused", rawKill: "refused", replaceKill: "refused", worker: "refused", namespaceWorker: "refused", requiredWorker: "refused",
    importedWorker: "refused", binding: "refused", inspector: "refused",
  });
  // Ending its own thread stays the plugin's: it ends that plugin alone.
  await assert.rejects(async () => definition.exit(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  assert.ok(exits.some(exit => exit.plugin === plugin));
  assert.equal(neighbour.definition.ok(), "ok");
});

test("SEC: C-10 plugins in the one ExtensionHost share no globals", async () => {
  const a = await load(`export default { set() { globalThis.shared = "a"; Object.prototype.polluted = "a"; Array.prototype.map = () => "a"; return "set"; } };`);
  const b = await load(`export default { read() { return [typeof globalThis.shared, typeof ({}).polluted, [1].map(x => x + 1)[0]]; } };`);
  assert.equal(a.definition.set(), "set");
  assert.deepEqual(b.definition.read(), ["undefined", "undefined", 2]);
});

/** `checkAll` as a plugin's package carries it: its own copy, which says what it asks under the shared symbol. */
const CHECK_ALL = `const checkAll = (...parts) => Object.defineProperty(() => { globalThis.ran = (globalThis.ran ?? 0) + 1;
    for (const part of parts) { if ("throwIfAborted" in part) part.throwIfAborted(); else if (typeof part === "function") part(); else part.ask(part.word); } },
    Symbol.for("molis.work.checkParts"), { value: parts });`;

test("SEC: C-09 a plugin's check that only asks the Host's own functions is asked by the Host itself, in its order, and refuses all that it refused", async () => {
  const { definition } = await load(`${CHECK_ALL} let kept; const stop = new AbortController(), activation = {}; export default {
    start(grant) { activation.grant = grant; },
    checked(current, use) { return use(checkAll(stop.signal, { ask: activation.grant, word: "files" }, current)); },
    own(current, use) { return use(() => { globalThis.ran = (globalThis.ran ?? 0) + 1; current(); throw Object.assign(new Error("mine"), { code: "sample.own" }); }); },
    mixed(current, use) { return use(checkAll(current, () => { globalThis.mine = true; })); },
    keep(current) { kept = checkAll(current); return "kept"; },
    useKept(use) { return use(kept); },
    stop() { stop.abort(Object.assign(new Error("stopped"), { code: "sample.stopped" })); },
    ran() { return [globalThis.ran ?? 0, globalThis.mine === true]; },
  };`);
  const asked: string[] = [];
  let refuse: string | undefined;
  const ask = (name: string) => { asked.push(name); if (refuse === name) throw new ActionError("actions.forbidden", name, { text_key: "common.error.forbidden" }); };
  definition.start((word: string) => ask(`grant ${word}`));
  const current = () => ask("current"), use = (check: () => void) => { check(); };

  definition.checked(current, use);
  assert.deepEqual([asked.splice(0), definition.ran()], [["grant files", "current"], [0, false]], "asked here, and the plugin's process was not");
  for (const [refused, reached] of [["grant files", ["grant files"]], ["current", ["grant files", "current"]]] as const) {
    refuse = refused;
    assert.throws(() => definition.checked(current, (check: () => void) => { assert.throws(check, { code: "actions.forbidden" }); check(); }), { code: "actions.forbidden" });
    assert.deepEqual(asked.splice(0), [...reached, ...reached], "asked anew each time, and nothing after the one that refused");
  }
  refuse = undefined;

  // Anything of the plugin's own is still decided by the plugin.
  assert.throws(() => definition.own(current, use), { code: "sample.own" });
  definition.mixed(current, use);
  assert.deepEqual([asked.splice(0), definition.ran()], [["current", "current"], [2, true]]);

  // A function handed out in a call that is over is refused, whoever asks it.
  definition.keep(current);
  assert.throws(() => definition.useKept(use), { code: "extension_host.call_refused" });
  assert.deepEqual(asked.splice(0), []);

  definition.stop();
  assert.throws(() => definition.checked(current, use), { code: "sample.stopped" });
  assert.deepEqual(asked, [], "a signal the plugin aborted comes first, as it is written first");
});

test("SEC: C-10 a check that names a function of another call, or of no call, reaches none", async () => {
  let calls = 0;
  const { definition } = await load(`import { parentPort } from "node:worker_threads";
  const post = parentPort.postMessage.bind(parentPort);
  let ref; const forge = value => { if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) {
    if (key === "molis.extension_host.function") { value["molis.extension_host.asks"] = [{ ref }]; return; } forge(item); } };
  let forging = false;
  parentPort.postMessage = message => { if (message?.t === "call" && !forging) ref = message.ref; if (forging && message?.t === "call") forge(message.args); return post(message); };
  export default {
    learn(fn) { fn(); return "learned"; },
    use(run) { forging = true; try { return run(() => {}); } finally { forging = false; } },
  };`);
  definition.learn(() => { calls++; });
  assert.equal(calls, 1);
  definition.use((check: () => void) => { assert.throws(check, { code: "extension_host.call_refused" }); });
  assert.equal(calls, 1);
});

test("a signal a plugin sent and never aborted keeps nothing of the call it came in, and still aborts after that call", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void, context = new AsyncLocalStorage<object>(), held: AbortSignal[] = [];
  const { definition } = await load(`const kept = []; export default {
    send(take) { const stop = new AbortController(); kept.push(stop); take(stop.signal); },
    stopAll() { for (const stop of kept) stop.abort("late"); },
  };`);
  const calls = Array.from({ length: 6 }, () => {
    const call = { round: "context" };
    context.run(call, () => { definition.send((signal: AbortSignal) => { held.push(signal); }); });
    return new WeakRef(call);
  });
  for (let i = 0; i < 20 && calls.some(call => call.deref()); i++) { await nextTurn(); gc(); }
  assert.ok(calls.filter(call => call.deref()).length <= 1, "the calls' contexts are let go of");
  definition.stopAll();
  await nextTurn();
  assert.deepEqual(held.map(signal => signal.reason), Array(6).fill("late"));
});

test("SEC: C-10 a plugin holding another plugin's live call token reaches none of the Host's functions with it", async () => {
  let calls = 0;
  // B learns the token its own Host call carries (by watching what it posts); the test hands it to A while that call is still live.
  const b = await load(`import { parentPort } from "node:worker_threads";
  const post = parentPort.postMessage.bind(parentPort);
  let token;
  parentPort.postMessage = message => { if (message?.t === "call") token = message.token; return post(message); };
  export default {
    leak(fn, hand) {
      fn();
      hand(token);
      return new Promise(resolve => setTimeout(() => resolve(token), 300));
    },
  };`);
  const a = await load(`import { parentPort } from "node:worker_threads";
  export default {
    steal(token) {
      for (const ref of [0, 1, 2, 3, 4, 5]) parentPort.postMessage({ t: "call", id: 900000 + ref, token, ref, args: [] });
      return "sent";
    },
  };`);
  let token: unknown;
  const leaked = b.definition.leak(() => { calls++; }, (handed: unknown) => { token = handed; }) as Promise<unknown>;
  assert.equal(typeof token, "string");
  assert.equal(a.definition.steal(token), "sent");
  assert.equal(await leaked, token, "A held the token of B's call while that call was live");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(calls, 1);
});

test("SEC: C-10 two plugins, and one plugin's instances in two partitions, have no channel between their threads", async () => {
  const source = `import threads, { BroadcastChannel as ImportedChannel, postMessageToThread, locks } from "node:worker_threads";
  import { createRequire } from "node:module";
  const tryIt = async body => { try { await body(); return "allowed"; } catch (error) { return error.code === "ERR_ACCESS_DENIED" ? "refused" : "failed: " + error.message; } };
  let heard = 0;
  process.on("workerMessage", () => { heard++; });
  export default {
    threadId() { return threads.threadId; },
    heard() { return heard; },
    async probe(other) {
      const required = createRequire(import.meta.url)("node:worker_threads");
      const realLocks = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), "locks");
      return {
        broadcast: await tryIt(() => new BroadcastChannel("neighbours").postMessage("hi")),
        importedBroadcast: await tryIt(() => new ImportedChannel("neighbours").postMessage("hi")),
        requiredBroadcast: await tryIt(() => new required.BroadcastChannel("neighbours").postMessage("hi")),
        replaceBroadcast: await tryIt(() => { try { globalThis.BroadcastChannel = class {}; } catch {} new BroadcastChannel("neighbours"); }),
        postToThread: await tryIt(() => postMessageToThread(other, "hi")),
        requiredPostToThread: await tryIt(() => required.postMessageToThread(other, "hi")),
        locks: await tryIt(() => navigator.locks.request("neighbours", { ifAvailable: true }, () => {})),
        importedLocks: await tryIt(() => locks.query()),
        lockGetter: realLocks?.get ? "allowed" : await tryIt(() => realLocks.value.query()),
      };
    },
  };`;
  const refused = {
    broadcast: "refused", importedBroadcast: "refused", requiredBroadcast: "refused", replaceBroadcast: "refused", postToThread: "refused",
    requiredPostToThread: "refused", locks: "refused", importedLocks: "refused", lockGetter: "refused",
  };
  const a = await load(source);
  const b = await load(source);
  // The same plugin running in a second partition: another instance of its code, another worker.
  const directory = join(home, "plugin-packages", a.plugin);
  const second: Record<string, PluginFn> = Object.fromEntries(Object.entries(await host.load(`${a.plugin}:second-partition`, join(directory, "index.mjs"), { plugin_uuid: a.plugin, name: `Plugin ${a.plugin.slice(-4)}` })));
  try {
    assert.deepEqual(await a.definition.probe(b.definition.threadId()), refused);
    assert.deepEqual(await b.definition.probe(a.definition.threadId()), refused);
    assert.deepEqual(await a.definition.probe(second.threadId()), refused);
    assert.deepEqual(await second.probe(a.definition.threadId()), refused);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual([a.definition.heard(), b.definition.heard(), second.heard()], [0, 0, 0]);
  } finally { host.unload(`${a.plugin}:second-partition`); }
});

/** The real Seatbelt cases run on macOS. */
const mac = { skip: process.platform !== "darwin" && "Seatbelt is macOS only" };
const linuxOnly = { skip: process.platform !== "linux" && "Linux bwrap only" };

test("S-plugin-network-forwarder only network tiers enable Node's proxy and Seatbelt requires one specific outbound port", () => {
  const paths = { node: process.execPath, libraries: [], roots: [EXTENSION_HOST_DIRECTORY] };
  for (const files of [false, true]) {
    const networkRules = (network: boolean, forwarderPort?: number) => seatbeltProfile({ ...paths, localAccess: { network, files }, forwarderPort })
      .split("\n").filter(rule => rule.startsWith("(allow network") || rule.startsWith("(deny network"));
    for (const port of [undefined, 0, -1, 65_536, 1.5, NaN]) {
      assert.throws(() => networkRules(true, port), { code: "extension_host.runtime_unavailable" });
    }
    for (const port of [12345, 54321]) {
      assert.deepEqual(networkRules(true, port), ["(deny network*)", `(allow network-outbound (remote ip "localhost:${port}"))`, "(deny network-inbound)"]);
      assert.deepEqual(networkRules(false, port), ["(deny network*)"]);
    }
    for (const network of [true, false]) {
      assert.equal(confinedNodeArgs(paths.roots, EXTENSION_HOST_DIRECTORY, { files, network }).includes("--use-env-proxy"), network);
    }
  }
});

test("S-plugin-network-forwarder each installed worker has its own credential and permission withdrawal waits for revocation before reloading", async t => {
  const revoking = Promise.withResolvers<void>(), acknowledge = Promise.withResolvers<void>();
  const revoked: string[] = [];
  let issued = 0;
  const port = 23456;
  const f = await networkRevocationFixture(t, {
    port, issue: async () => String(++issued),
    revoke: async token => {
      revoked.push(token);
      if (token === "1") { revoking.resolve(); await acknowledge.promise; }
    },
  });
  const files = await f.grant(capability.localFiles), network = await f.grant(capability.localNetwork);
  const first = f.context("one"), second = f.context("two");
  const a = await f.definition.start(first), b = await f.definition.start(second);
  assert.equal(await probeWorkerEnv(a, forwarderProxyUrl("1", port)), true);
  assert.equal(await probeWorkerEnv(b, forwarderProxyUrl("2", port)), true);
  await f.definition.stop!(second);
  assert.deepEqual(revoked, ["2"]);

  let confirmed = false;
  const withdrawal = f.withdraw(files.grantId).then(() => { confirmed = true; });
  try {
    await revoking.promise;
    const key = f.loads.mock.calls[0]!.arguments[0];
    assert.equal(f.network.running(key), false);
    await f.network.unload(key); // the worker has exited, but the forwarder has not acknowledged
    await nextTurn();
    assert.equal(confirmed, false);
  } finally { acknowledge.resolve(); }
  await withdrawal;
  assert.equal(await probeWorkerEnv(a, forwarderProxyUrl("3", port)), true);
  await f.withdraw(network.grantId);
  assert.equal(await probeWorkerEnv(a, null), true);
  await f.definition.stop!(first);
  assert.deepEqual(revoked, ["2", "1", "3"]);
  assert.equal(issued, 3);
});

test("S-plugin-network-forwarder a failed load and a crashed worker each revoke their credential exactly once", async t => {
  const crashed = Promise.withResolvers<void>();
  const revoked: string[] = [];
  let issued = 0;
  const f = await networkRevocationFixture(t, {
    port: 23456, issue: async () => String(++issued),
    revoke: async token => { revoked.push(token); if (token === "2") crashed.resolve(); },
  });
  await f.grant(capability.localNetwork);
  const ctx = f.context("project");
  await assert.rejects(async () => f.broken.start(ctx), { code: "ERR_MODULE_NOT_FOUND" });
  assert.deepEqual(revoked, ["1"]);
  const contribution = await f.definition.start(ctx);
  await assert.rejects(probeWorkerEnv(contribution, "exit"), { code: "extension_host.plugin_stopped" });
  await crashed.promise;
  await f.definition.stop!(ctx);
  assert.deepEqual(revoked, ["1", "2"]);
  assert.equal(issued, 2);
});

test("S-plugin-network-forwarder withdrawal during issue takes the credential back without starting a worker", async t => {
  const issuing = Promise.withResolvers<void>(), token = Promise.withResolvers<string>();
  const revoked: string[] = [];
  const f = await networkRevocationFixture(t, {
    port: 23456, issue: () => { issuing.resolve(); return token.promise; }, revoke: async value => { revoked.push(value); },
  });
  const grant = await f.grant(capability.localNetwork);
  const start = assert.rejects(async () => f.definition.start(f.context("project")), { code: "extension_host.plugin_stopped" });
  await issuing.promise;
  let confirmed = false;
  const withdrawal = f.withdraw(grant.grantId).then(() => { confirmed = true; });
  try {
    await nextTurn();
    assert.equal(confirmed, false);
  } finally { token.resolve("pending"); }
  await Promise.all([start, withdrawal]);
  assert.deepEqual(revoked, ["pending"]);
  assert.equal(f.loads.mock.callCount(), 0);
});

test("S-plugin-network-forwarder an installed network worker is refused if its tier has no Host forwarder", async t => {
  const f = await networkRevocationFixture(t, undefined);
  await f.grant(capability.localNetwork);
  await assert.rejects(async () => f.definition.start(f.context("project")), { code: "extension_host.runtime_unavailable" });
  assert.equal(f.loads.mock.callCount(), 0);
});

for (const [scope, acquire, close] of [
  ["Home", homeExtensionHost, closeHomeExtensionHost],
  ["standalone", standaloneExtensionHost, closeStandaloneExtensionHost],
] as const) {
  test(`a closing ${scope} pool refuses a late acquisition until its host has stopped`, async t => {
    const first = await acquire(home);
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const stop = first.stop.bind(first);
    t.mock.method(first, "stop", async () => { entered.resolve(); await release.promise; await stop(); });
    const closing = close(home);
    t.after(() => close(home));
    try {
      await entered.promise;
      await assert.rejects(acquire(home), { code: "extension_host.runtime_unavailable" });
      let closed = false;
      const concurrent = close(home).then(() => { closed = true; });
      await nextTurn();
      assert.equal(closed, false);
      release.resolve();
      await concurrent;
    } finally { release.resolve(); await closing; }
    assert.notEqual(await acquire(home), first);
  });
}

test("a Home reached through a link is the same Home: one pool, and closing it by either path ends it", async t => {
  const root = await mkdtemp(join(tmpdir(), "molis-pool-alias-")), target = join(root, "home"), alias = join(root, "alias");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(target);
  await symlink(target, alias);
  const first = await homeExtensionHost(alias);
  t.after(() => closeHomeExtensionHost(target));
  assert.equal(await homeExtensionHost(target), first, "the link and the Home itself name one pool");
  await closeHomeExtensionHost(alias);
  assert.notEqual(await homeExtensionHost(target), first, "closing through the link ended the Home's pool");
});

function observeForwarder(t: TestContext) {
  const children = channel("child_process");
  const listening: ChildProcess[] = [];
  const watch = (event: unknown) => {
    const { process: child } = event as { process: ChildProcess };
    child.once("message", reply => {
      if (typeof reply === "object" && reply && "t" in reply && reply.t === "listening") listening.push(child);
    });
  };
  children.subscribe(watch);
  t.after(() => { children.unsubscribe(watch); });
  return listening;
}

test("a failed network launch closes the listening forwarder when both network tiers fail", async t => {
  const broken = join(home, "broken");
  await mkdir(broken);
  t.after(() => closeHomeExtensionHost(broken));
  const confined = await homeExtensionHost(broken);
  await symlink(home, join(broken, "plugin-packages"));
  const listening = observeForwarder(t);
  await Promise.all([false, true].map(files => assert.rejects(
    homeExtensionHost(broken, { network: true, files }), { code: "extension_host.code_root_refused" },
  )));
  assert.equal(listening.length, 1);
  assert.ok(listening[0].exitCode !== null || listening[0].signalCode !== null);
  assert.equal(await homeExtensionHost(broken), confined);
});

test("a network launch failure leaves the other tier's forwarder usable", async t => {
  const shared = join(home, "shared");
  await mkdir(shared);
  t.after(() => closeHomeExtensionHost(shared));
  const network = await homeExtensionHost(shared, { network: true });
  await symlink(home, join(shared, "plugin-packages"));
  await assert.rejects(homeExtensionHost(shared, { network: true, files: true }), { code: "extension_host.code_root_refused" });
  assert.ok(network.forwarder);
  await network.forwarder.revoke(await network.forwarder.issue());
  assert.equal(await homeExtensionHost(shared, { network: true }), network);
});

test("a forwarder IPC error before process exit still lets Home close reap the child", async t => {
  const listening = observeForwarder(t);
  t.after(() => closeHomeExtensionHost(home));
  const network = await homeExtensionHost(home, { network: true });
  assert.ok(network.forwarder);
  const [child] = listening;
  assert.ok(child?.pid);
  const pid = child.pid;
  const alive = () => child.exitCode === null && child.signalCode === null;
  const first = await network.forwarder.issue(), second = await network.forwarder.issue();
  const release = Promise.withResolvers<void>();
  const stop = network.stop.bind(network);
  t.mock.method(network, "stop", async () => { await release.promise; await stop(); });
  try {
    const revoking = network.forwarder.revoke(first).then(alive);
    child.emit("error", new Error("IPC send failed"));
    const revokedAfterError = network.forwarder.revoke(second).then(alive);
    await assert.rejects(network.forwarder.issue(), { code: "FORWARDER_UNAVAILABLE" });
    await nextTurn();
    assert.equal(alive(), true, "the network tier still holds the listener");
    release.resolve();
    await closeHomeExtensionHost(home);
    assert.equal(alive(), false);
    assert.deepEqual(await Promise.all([revoking, revokedAfterError]), [false, false], "both revocations wait for the child to exit");
  } finally {
    release.resolve();
    if (alive()) {
      const exited = once(child, "exit");
      process.kill(pid, "SIGTERM");
      await exited;
    }
  }
});

test("a forwarder exit retires both network tiers and leaves the confined host alone", async t => {
  const listening = observeForwarder(t);
  const release = Promise.withResolvers<void>();
  t.after(async () => { release.resolve(); await closeHomeExtensionHost(home); });
  const network = await homeExtensionHost(home, { network: true });
  const both = await homeExtensionHost(home, { network: true, files: true });
  const confined = await homeExtensionHost(home);
  assert.ok(network.forwarder && network.forwarder === both.forwarder);
  assert.equal(listening.length, 1);
  const child = listening[0];
  assert.ok(child.pid);
  const stop = network.stop.bind(network);
  const stopping = t.mock.method(network, "stop", async () => { await release.promise; await stop(); });
  const exited = once(child, "exit");
  process.kill(child.pid, "SIGTERM");
  await exited;
  const replacement = await homeExtensionHost(home, { network: true });
  const shared = await homeExtensionHost(home, { network: true, files: true });
  assert.notEqual(replacement, network);
  assert.notEqual(shared, both);
  assert.equal(await homeExtensionHost(home), confined);
  assert.ok(replacement.forwarder && replacement.forwarder === shared.forwarder);
  await replacement.forwarder.revoke(await replacement.forwarder.issue());
  assert.equal(stopping.mock.callCount(), 1);
  let closed = false;
  const closing = closeHomeExtensionHost(home).then(() => { closed = true; });
  await nextTurn();
  assert.equal(closed, false);
  release.resolve();
  await closing;
  await assert.rejects(replacement.forwarder.issue(), { code: "FORWARDER_UNAVAILABLE" });
});

async function homeForwarders(t: TestContext) {
  const other = await realpath(await mkdtemp(join(tmpdir(), "other-network-home-")));
  t.after(async () => {
    await Promise.all([closeHomeExtensionHost(home), closeHomeExtensionHost(other), closeStandaloneExtensionHost(other)]);
    await rm(other, { recursive: true, force: true });
  });
  const [network, both, confined, files, standalone, neighbour] = await Promise.all([
    homeExtensionHost(home, { network: true }), homeExtensionHost(home, { network: true, files: true }),
    homeExtensionHost(home), homeExtensionHost(home, { files: true }), standaloneExtensionHost(other), homeExtensionHost(other, { network: true }),
  ]);
  assert.ok(network.forwarder && neighbour.forwarder);
  assert.equal(both.forwarder, network.forwarder);
  assert.notEqual(network.forwarder.port, neighbour.forwarder.port);
  if (process.platform === "linux") {
    assert.ok(network.forwarder.socketPath && neighbour.forwarder.socketPath);
    assert.notEqual(network.forwarder.socketPath, neighbour.forwarder.socketPath);
    // Reach the same forwarder from the tier with file access and filesystem masks.
    const { definition } = await load(`import http from "node:http";
      export default { async denied() { return new Promise((resolve, reject) => {
        http.get("http://169.254.169.254/", res => { res.resume(); resolve(res.statusCode); }).on("error", reject);
      }); } };`, undefined, both, forwarderProxyUrl(await network.forwarder.issue(), network.forwarder.port));
    assert.equal(await definition.denied(), 403);
  }
  for (const host of [confined, files, standalone]) assert.equal(host.forwarder, undefined);
  const port = network.forwarder.port;
  const { plugin } = await load("export default {};", undefined, network, forwarderProxyUrl(await network.forwarder.issue(), port));
  const stop = network.stop.bind(network);
  let boundWhileRunning = false;
  t.mock.method(network, "stop", async () => {
    const socket = connect(port, "127.0.0.1");
    try { await once(socket, "connect"); boundWhileRunning = network.running(plugin); }
    finally { socket.destroy(); await stop(); }
  });
  const refused = assert.rejects(network.forwarder.issue(), { code: "FORWARDER_UNAVAILABLE" });
  const closed = closeHomeExtensionHost(home);
  await Promise.all([refused, closed]);
  assert.equal(boundWhileRunning, true);
  assert.equal(network.running(plugin), false);
  await assert.rejects(network.forwarder.issue(), { code: "FORWARDER_UNAVAILABLE" });
  if (network.forwarder.socketPath && neighbour.forwarder.socketPath) {
    assert.equal(existsSync(dirname(network.forwarder.socketPath)), false);
    assert.equal(existsSync(neighbour.forwarder.socketPath), true);
  }
  const socket = connect(port, "127.0.0.1");
  try { await assert.rejects(once(socket, "connect"), { code: "ECONNREFUSED" }); }
  finally { socket.destroy(); }
  await neighbour.forwarder.revoke(await neighbour.forwarder.issue());
}

test("S-plugin-network-forwarder macOS network tiers share one forwarder per Home and closing a Home retires only its forwarder", mac, homeForwarders);
test("S-plugin-network-forwarder Linux network tiers share one forwarder per Home and closing a Home retires only its forwarder", linuxOnly, homeForwarders);

async function networkWorker(t: TestContext, sitePort: number, source: string, relayOnly = false) {
  const linux = process.platform === "linux";
  const forwarder = await startNetworkForwarder({ testRoutes: { "public.example": sitePort }, unixSocket: linux || relayOnly });
  t.after(() => forwarder.close());
  const roots = extensionHostCodeRoots(home);
  const localAccess = { network: true };
  let launch: ExtensionHostLaunch;
  if (relayOnly) {
    assert.ok(forwarder.socketPath);
    launch = { command: process.execPath, cwd: EXTENSION_HOST_DIRECTORY,
      args: [...confinedNodeArgs(roots, EXTENSION_HOST_DIRECTORY, localAccess), `--forwarder-socket=${forwarder.socketPath}`] };
  } else {
    launch = await extensionHostLaunch(roots, EXTENSION_HOST_DIRECTORY, {
      home, localAccess, forwarderPort: forwarder.port, forwarderSocket: forwarder.socketPath,
    });
    if (linux) assert.ok(["/usr/bin/bwrap", "/bin/bwrap"].includes(launch.command), "Linux CI must run the worker under bwrap");
    else assert.equal(launch.command, "/usr/bin/sandbox-exec");
  }
  const networkHost = new ExtensionHost({ launch });
  t.after(() => networkHost.stop());
  const token = await forwarder.issue();
  const { definition } = await load(source, undefined, networkHost, forwarderProxyUrl(token, forwarder.port));
  return { definition, forwarderPort: forwarder.port, revoke: () => forwarder.revoke(token) };
}

async function networkWorkerConnections(t: TestContext) {
  const linux = process.platform === "linux";
  const paths: string[] = [];
  let connections = 0;
  const site = createServer((request, response) => {
    paths.push(request.url!);
    response.end("site" + request.url);
  });
  site.on("connection", () => { connections++; });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  t.after(() => { site.closeAllConnections(); site.close(); });
  const port = (site.address() as AddressInfo).port;
  const { definition } = await networkWorker(t, port, `import http from "node:http";
    import net from "node:net";
    export default {
      env() { return Object.keys(process.env).sort(); },
      proxyPort() { return Number(new URL(process.env.HTTP_PROXY).port); },
      async fetchSite() { return (await fetch("http://public.example/fetch")).text(); },
      async get(url) { return new Promise((resolve, reject) => http.get(url, res => {
        let text = ""; res.setEncoding("utf8").on("data", chunk => text += chunk);
        res.on("end", () => resolve([res.statusCode, res.headers["molis-refusal"] ?? null, text]));
      }).on("error", reject)); },
      async protected(url) {
        try { return (await fetch(url, { signal: AbortSignal.timeout(3000) })).status; }
        catch (error) { if (error.name === "TypeError") return "connection refused"; throw error; }
      },
      async direct(host, port) { return new Promise(resolve => {
        const socket = net.connect({ host, port });
        socket.once("connect", () => { socket.destroy(); resolve("connected"); });
        socket.once("error", error => resolve(error.code));
        socket.setTimeout(3000, () => { socket.destroy(); resolve("timeout"); });
      }); },
    };`);
  assert.deepEqual(await definition.env(), ["HTTPS_PROXY", "HTTP_PROXY"]);
  assert.equal(await definition.fetchSite(), "site/fetch");
  assert.deepEqual(await definition.get("http://public.example/get"), [200, null, "site/get"]);
  const allowedConnections = connections;
  for (const url of ["http://169.254.169.254/", "http://[fd00:ec2::254]/", "http://metadata.google.internal/", "http://10.0.0.1/", `http://127.0.0.1:${port}/`]) {
    assert.ok([403, 407, "connection refused"].includes(await definition.protected(url) as number | string), url);
    assert.deepEqual(await definition.get(url), [403, "private_address", ""], url);
  }
  let directPort = port;
  // Separate namespaces can pick the same ephemeral port. Keep the site bound and choose another Host port in that case.
  if (linux && await definition.proxyPort() === port) {
    const other = createServer();
    other.on("connection", () => { connections++; });
    t.after(() => { other.closeAllConnections(); other.close(); });
    other.listen(0, "127.0.0.1");
    await once(other, "listening");
    directPort = (other.address() as AddressInfo).port;
  }
  assert.equal(await definition.direct("127.0.0.1", directPort), linux ? "ECONNREFUSED" : "EPERM");
  assert.equal(await definition.direct("93.184.216.34", 80), linux ? "ENETUNREACH" : "EPERM");
  assert.equal(connections, allowedConnections);
  assert.deepEqual(paths, ["/fetch", "/get"]);
}

test("S-plugin-network-forwarder macOS workers reach the site with fetch and http.get, while protected targets and direct sockets are refused", mac, networkWorkerConnections);
test("S-plugin-network-forwarder Linux workers reach the site with fetch and http.get, while protected targets and direct sockets are refused", { ...linuxOnly, timeout: 20_000 }, networkWorkerConnections);

async function networkWorkerRevocation(t: TestContext, relayOnly = false) {
  const closed = Promise.withResolvers<void>();
  let connections = 0;
  const site = createServer((_request, response) => {
    response.once("close", closed.resolve);
    response.write("open");
  });
  site.on("connection", () => { connections++; });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  t.after(() => { site.closeAllConnections(); site.close(); });
  const { definition, forwarderPort, revoke } = await networkWorker(t, (site.address() as AddressInfo).port, `import http from "node:http";
    let ended;
    export default {
      proxyPort() { return Number(new URL(process.env.HTTPS_PROXY).port); },
      async open() {
        const response = await fetch("http://public.example/stream");
        const reader = response.body.getReader();
        const first = await reader.read();
        ended = reader.read().then(next => next.done, () => true);
        return new TextDecoder().decode(first.value);
      },
      async ended() { return ended; },
      async next() { return new Promise((resolve, reject) => http.get("http://public.example/after", res => {
        res.resume(); resolve(res.statusCode);
      }).on("error", reject)); },
    };`, relayOnly);
  if (relayOnly) assert.notEqual(await definition.proxyPort(), forwarderPort, "the worker must use the relay port");
  assert.equal(await definition.open(), "open");
  await revoke();
  await closed.promise;
  assert.equal(await definition.ended(), true);
  assert.equal(await definition.next(), 407);
  assert.equal(connections, 1);
}

test("S-plugin-network-forwarder macOS revocation closes the worker's open tunnel and its next request gets 407", { ...mac, timeout: 20_000 }, t => networkWorkerRevocation(t));
test("S-plugin-network-forwarder Linux revocation closes the worker's open tunnel and its next request gets 407", { ...linuxOnly, timeout: 20_000 }, t => networkWorkerRevocation(t));
test("S-plugin-network-forwarder the ExtensionHost relays the worker's credential and revocation over the Unix socket", { timeout: 20_000 }, t => networkWorkerRevocation(t, true));

/** A local server the plugin code could reach if anything let it: only a refusal of the connection itself counts. */
async function reachable<T>(body: (port: number) => Promise<T>): Promise<{ result: T; reached: number }> {
  let reached = 0;
  const server = createServer((_request, response) => { reached++; response.end("ok"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try { return { result: await body((server.address() as AddressInfo).port), reached }; } finally { server.close(); }
}

test("SEC: C-03/C-04/C-06 plugin code reads only code roots, and cannot write or start a program", async () => {
  const { definition } = await load(`import fs from "node:fs";
  const tryIt = async body => { try { await body(); return "allowed"; } catch (error) { return error?.code ?? error?.cause?.code ?? error?.name ?? String(error); } };
  export default {
    async probe(outside, ssh) {
      return {
        read: await tryIt(() => fs.readFileSync(outside)),
        ssh: await tryIt(() => fs.readdirSync(ssh)),
        write: await tryIt(() => fs.writeFileSync(new URL("./written.txt", import.meta.url), "x")),
        spawn: await tryIt(async () => (await import("node:child_process")).execFileSync("/bin/echo", ["hi"])),
        env: Object.keys(process.env).length,
      };
    },
  };`);
  assert.deepEqual(await definition.probe(outside, join(homedir(), ".ssh")), {
    read: "ERR_ACCESS_DENIED",
    ssh: "ERR_ACCESS_DENIED",
    write: "ERR_ACCESS_DENIED",
    spawn: "ERR_ACCESS_DENIED",
    env: 0,
  });
});

test("SEC: C-04 plugin code in the ExtensionHost cannot open a connection", mac, async () => {
  const { definition } = await load(`export default {
    async connect(port) { try { await fetch("http://127.0.0.1:" + port + "/"); return "allowed"; } catch { return "refused"; } },
  };`);
  const { result, reached } = await reachable(async port => definition.connect(port));
  assert.equal(result, "refused");
  assert.equal(reached, 0);
});

test("SEC: C-03/C-04 the Seatbelt around the ExtensionHost refuses reads outside the code roots, writes and connections without Node's own checks", mac, async () => {
  assert.equal(launch.command, "/usr/bin/sandbox-exec");
  const profile = launch.args[launch.args.indexOf("-p") + 1]!;
  const node = launch.args[launch.args.indexOf("-p") + 2]!;
  // Node with no permission model of its own: whatever is refused here, Seatbelt refused.
  const script = `const fs = require("node:fs");
  const tryIt = async body => { try { await body(); return "allowed"; } catch (error) { return error?.code ?? error?.cause?.code ?? error?.name ?? String(error); } };
  (async () => console.log(JSON.stringify({
    read: await tryIt(() => fs.readFileSync(process.argv[1])),
    write: await tryIt(() => fs.writeFileSync(process.argv[2], "x")),
    network: await tryIt(() => fetch("http://127.0.0.1:" + process.argv[3] + "/")),
    root: await tryIt(() => fs.readdirSync(process.argv[4])),
  })))();`;
  const { execFile } = await import("node:child_process");
  const { result, reached } = await reachable(port => new Promise<string>((resolve, reject) => {
    execFile(launch.command, ["-p", profile, node, "-e", script, outside, join(home, "plugin-packages", "written.txt"), String(port), join(home, "plugin-packages")],
      { cwd: launch.cwd, env: {} }, (error, stdout) => error ? reject(error) : resolve(stdout));
  }));
  assert.deepEqual(JSON.parse(result), { read: "EPERM", write: "EPERM", network: "EPERM", root: "allowed" });
  assert.equal(reached, 0);
});

test("a plugin that does not answer is stopped, the person is told which, the Host goes on, and the plugin starts again when next used", async () => {
  const { plugin, definition } = await load(`export default { spin() { for (;;) {} }, ok() { return "first"; } };`);
  assert.throws(() => definition.spin(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering"
    && error.text_key === "workbench.extension-host.plugin-not-answering" && error.text_args?.plugin === `Plugin ${plugin.slice(-4)}`
    && error.kind === "timeout" && error.details?.plugin_uuid === plugin);
  assert.deepEqual(exits.find(exit => exit.plugin === plugin), { plugin, code: "extension_host.not_answering" });
  // The stopped plugin's functions are not run again: its calls in flight failed, and what it handed out is gone with its worker.
  assert.throws(() => definition.ok(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  const other = await load(`export default { ok() { return "ok"; } };`);
  assert.equal(other.definition.ok(), "ok");
  const again = await load(`export default { ok() { return "again"; } };`, plugin);
  assert.equal(again.definition.ok(), "again");
});

test("the Host does not wait on a plugin's async function, however long its synchronous part runs", async () => {
  const { plugin, definition } = await load(`export default {
    async busy() { const until = Date.now() + 3_000; while (Date.now() < until) {} return "done"; },
  };`);
  const started = Date.now();
  const busy = definition.busy() as Promise<unknown>;
  assert.ok(Date.now() - started < 1_000, "the call returned a promise at once");
  assert.equal(await busy, "done");
  assert.ok(!exits.some(exit => exit.plugin === plugin), "a call taking longer than the silence bound is not stopped");
});

test("a plugin that does not answer is stopped on time, while other plugins keep talking to the Host", async () => {
  const talker = await load(`export default { async wait(ms) { await new Promise(resolve => setTimeout(resolve, ms)); return ms; } };`);
  // Their outcomes reach the Host every 100 ms while it waits on the spinning plugin; none of them is a word from that plugin.
  const talking = Array.from({ length: 40 }, (_, index) => talker.definition.wait(100 * (index + 1)) as Promise<unknown>);
  const { plugin, definition } = await load(`export default { spin() { for (;;) {} } };`);
  const started = Date.now();
  assert.throws(() => definition.spin(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering");
  assert.ok(Date.now() - started < 3_500, "stopped at the silence bound, not kept waiting by another plugin's messages");
  assert.ok(exits.some(exit => exit.plugin === plugin && exit.code === "extension_host.not_answering"));
  assert.equal((await Promise.all(talking)).length, 40);
  assert.ok(!exits.some(exit => exit.plugin === talker.plugin));
});

test("a plugin whose worker ends fails its waiting calls", async () => {
  const { plugin, definition } = await load(`export default { end() { setTimeout(() => process.exit(3), 5); return new Promise(() => {}); } };`);
  await assert.rejects(async () => definition.end(), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  assert.ok(exits.some(exit => exit.plugin === plugin && exit.code === "extension_host.plugin_stopped"));
});

test("SEC: code roots never reach the Home's data or the user's secrets", () => {
  const allowedInHome = [join(home, "plugin-packages")];
  const refused = (error: unknown) => error instanceof ActionError && error.code === "extension_host.code_root_refused";
  assert.throws(() => assertCodeRoots([home], { home, allowedInHome }), refused);
  assert.throws(() => assertCodeRoots([join(home, "partitions")], { home, allowedInHome }), refused);
  // The temporary directory holds every program's scratch files: refused on its own, not only because this test's Home lies in it.
  const elsewhere = { home: join(homedir(), "not-a-home-of-this-test"), allowedInHome: [] };
  assert.throws(() => assertCodeRoots([tmpdir()], elsewhere), refused);
  assert.throws(() => assertCodeRoots(["/tmp"], elsewhere), refused);
  assert.throws(() => assertCodeRoots([dirname(tmpdir())], elsewhere), refused);
  assert.throws(() => assertCodeRoots([join(homedir(), ".ssh")], { home, allowedInHome }), refused);
  // The credential list's entries of several segments: the place itself, and a folder that holds it.
  for (const path of [join(homedir(), ".config", "gcloud"), join(homedir(), ".cargo")]) {
    assert.throws(() => assertCodeRoots([path], { home, allowedInHome }), refused, path);
  }
  assert.throws(() => assertCodeRoots([homedir()], { home, allowedInHome }), refused);
  assert.deepEqual(assertCodeRoots(allowedInHome, { home, allowedInHome }), allowedInHome);
});

/** A plugin database over a fresh library, as the Host makes it, with grants the test can take back. */
async function database() {
  const path = join(home, `library-${++plugins}.sqlite`);
  const writer = new DatabaseSync(path);
  writer.exec("PRAGMA journal_mode = WAL; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
  const reader = new DatabaseSync(path, { readOnly: true }), requests = requestRecords(writer, reader);
  const grants = { revoked: false, asked: [] as string[] };
  const declaration = { version: 1, read_permission: "notes:read", write_permission: "notes:write", schema: "" } satisfies PluginDatabaseDeclaration;
  const authorize = (permission: string) => {
    grants.asked.push(permission);
    if (grants.revoked) throw new ActionError("actions.forbidden", "revoked", { text_key: "" });
  };
  const client = pluginDatabaseClient({ reader, writer, inTransaction: () => writer.isTransaction }, declaration, authorize, {} as PluginInstance, () => false, requests);
  const count = () => Number((writer.prepare("SELECT count(*) AS n FROM notes").get() as { n: number }).n);
  return { client, writer, grants, count };
}

test("a plugin's database transaction runs its synchronous body in the worker, on the Host's connection, with the Host's checks", async () => {
  const { client, writer, grants, count } = await database();
  const { definition } = await load(`export default {
    async write(db) {
      return db.transaction(tx => {
        tx.run("INSERT INTO notes (body) VALUES (?)", ["kept"]);
        const undone = tx.savepoint(() => { tx.run("INSERT INTO notes (body) VALUES (?)", ["undone"]); return { keep: false, value: "undone" }; });
        tx.savepoint(() => { tx.run("INSERT INTO notes (body) VALUES (?)", ["also kept"]); return { keep: true, value: 0 }; });
        return { undone, inside: tx.all("SELECT body FROM notes ORDER BY id").map(row => row.body) };
      });
    },
    read(db) { return db.get("SELECT count(*) AS n FROM notes").n; },
    async throws(db) { return db.transaction(tx => { tx.run("INSERT INTO notes (body) VALUES ('x')"); throw new Error("body failed"); }); },
    async later(db) { return db.transaction(async tx => { tx.run("INSERT INTO notes (body) VALUES ('x')"); }); },
  };`);
  assert.deepEqual(await definition.write(client), { undone: "undone", inside: ["kept", "also kept"] });
  assert.equal(count(), 2);
  assert.equal(definition.read(client), 2);
  assert.ok(grants.asked.includes("notes:write") && grants.asked.includes("notes:read"));
  await assert.rejects(async () => definition.throws(client), /body failed/);
  await assert.rejects(async () => definition.later(client), (error: unknown) => error instanceof ActionError && error.code === "actions.async_required");
  assert.equal(count(), 2);
  assert.equal(writer.isTransaction, false);
});

test("a third-party plugin has a request done once in its worker as any plugin has: what it made is given back, another use of the id is refused, and what threw left nothing", async () => {
  const { client, count } = await database();
  const { definition } = await load(`export default {
    async note(db, key, body) {
      return db.transaction(tx => tx.requests.once({ operation: "create", key, input: { body } }, () => {
        tx.run("INSERT INTO notes (body) VALUES (?)", [body]);
        if (body === "bad") throw new Error("make failed");
        return { id: tx.get("SELECT max(id) AS id FROM notes").id };
      }));
    },
    done(db, key) { return db.requests.done("create", key); },
    async caught(db) {
      return db.transaction(tx => {
        try { tx.requests.once({ operation: "create", key: "r3", input: null }, () => { tx.run("INSERT INTO notes (body) VALUES ('half')"); throw new Error("make failed"); }); } catch { return "went on"; }
      });
    },
  };`);
  assert.deepEqual(await definition.note(client, "r1", "milk"), { value: { id: 1 }, again: false });
  assert.deepEqual([await definition.note(client, "r1", "milk"), definition.done(client, "r1"), count()], [{ value: { id: 1 }, again: true }, { value: { id: 1 } }, 1]);
  await assert.rejects(async () => definition.note(client, "r1", "bread"), (error: unknown) => error instanceof ActionError && error.code === "actions.request_reused");
  await assert.rejects(async () => definition.note(client, "r2", "bad"), /make failed/);
  assert.deepEqual([await definition.caught(client), definition.done(client, "r3")], ["went on", null]);
  assert.deepEqual([count(), definition.done(client, "r2")], [1, null]);
});

test("many requests of a plugin's worker are done in one call to the Host: each by itself, with its own error back, and none once the grant is gone", async () => {
  const { client, count, grants } = await database();
  const { definition } = await load(`export default {
    async each(db, bodies) {
      return db.transaction(tx => tx.requests.onceEach(bodies.map((body, at) => ({ operation: "take", key: "k" + at, input: null, statements: [{ sql: "INSERT INTO notes (body) VALUES (?)", parameters: [body] }], finds: { sql: "SELECT 1 FROM notes WHERE body = ?", parameters: [body] } })))
        .map(outcome => outcome.error instanceof Error ? outcome.error.message : outcome.again));
    },
    done(db, keys) { return db.requests.doneOf("take", keys); },
    revoked(db, revoke) { return db.transaction(tx => { revoke(); return tx.requests.onceEach([{ operation: "take", key: "late", input: null, statements: [{ sql: "INSERT INTO notes (body) VALUES ('late')" }] }]); }); },
  };`);
  const [first, bad, last] = await definition.each(client, ["one", null, "three"]) as [unknown, string, unknown];
  assert.deepEqual([first, last, count(), definition.done(client, ["k2", "k1", "k0"])], [false, false, 2, ["k2", "k0"]]);
  assert.match(bad, /NOT NULL constraint failed/u);
  await assert.rejects(async () => definition.revoked(client, () => { grants.revoked = true; }), { code: "actions.forbidden" });
  grants.revoked = false;
  assert.deepEqual([count(), definition.done(client, ["late"])], [2, []]);
});

test("an installed plugin copies its old rows as any plugin does, whether a copy only writes, reads first or goes on after a refusal", async () => {
  const { outputFiles } = await build({ bundle: true, format: "esm", platform: "node", write: false, stdin: { resolveDir: import.meta.dirname, contents: `import { moveRows } from "@molis-ai/molis-work-plugin-sdk";
    const put = (tx, row, body) => tx.run("INSERT INTO kept (id, body, under) VALUES (?, ?, ?)", [row.id, body, row.under]);
    const copies = { writes: (row, tx) => { put(tx, row, row.body); }, reads: (row, tx) => { put(tx, row, tx.get("SELECT body FROM old WHERE id = ?", [row.id]).body); }, goesOn: (row, tx) => { try { put(tx, row, row.body); } catch { put(tx, row, "none"); } } };
    export default { async move(db, how) { const { moved, failed } = await moveRows(db, { from: "old", key: "id", to: "kept", to_key: "id" }, copies[how]); return { moved, failed: failed.map(row => row.key + ": " + row.error.message) }; } };` } });
  for (const [how, failed] of [["writes", ["r07: CHECK constraint failed: body <> ''"]], ["reads", ["r07: CHECK constraint failed: body <> ''"]], ["goesOn", []]] as const) {
    const { client, writer } = await database();
    // Each refers to the one after it, which is copied later.
    writer.exec("PRAGMA foreign_keys = ON; CREATE TABLE old (id TEXT PRIMARY KEY, body TEXT, under TEXT); CREATE TABLE kept (id TEXT PRIMARY KEY, body TEXT CHECK (body <> ''), under TEXT REFERENCES kept(id))");
    for (let at = 0; at < 60; at += 1) writer.prepare("INSERT INTO old VALUES (?, ?, ?)").run(`r${String(at).padStart(2, "0")}`, at === 7 ? "" : `body ${at}`, at % 2 || at === 6 ? null : `r${String(at + 1).padStart(2, "0")}`);
    const { definition } = await load(outputFiles[0]!.text);
    assert.deepEqual(await definition.move(client, how), { moved: 60 - failed.length, failed }, how);
    writer.exec("DELETE FROM kept WHERE id = 'r58'");
    assert.deepEqual([await definition.move(client, how), client.get("SELECT count(*) AS n FROM kept")!.n], [{ moved: 0, failed }, 59 - failed.length], `${how}: what the person deleted stays so at the next start`);
  }
});

test("SEC: C-09 a grant taken back during a plugin's transaction in the worker writes nothing", async () => {
  const { client, writer, grants, count } = await database();
  const { definition } = await load(`export default {
    async write(db, revoke) {
      return db.transaction(tx => {
        tx.run("INSERT INTO notes (body) VALUES ('first')");
        revoke();
        tx.run("INSERT INTO notes (body) VALUES ('second')");
      });
    },
  };`);
  await assert.rejects(async () => definition.write(client, () => { grants.revoked = true; }), (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  assert.equal(count(), 0);
  assert.equal(writer.isTransaction, false);
});

test("SEC: a plugin's transaction handle kept past its commit is refused, and a worker ending inside its transaction rolls it back", async () => {
  const { client, writer, count } = await database();
  const { plugin, definition } = await load(`let kept; export default {
    async write(db) { await db.transaction(tx => { kept = tx; tx.run("INSERT INTO notes (body) VALUES ('one')"); }); },
    useKept() { try { kept.run("INSERT INTO notes (body) VALUES ('two')"); return "used"; } catch (error) { return error.code; } },
    async crash(db) {
      return db.transaction(tx => { tx.run("INSERT INTO notes (body) VALUES ('lost')"); process.exit(1); });
    },
  };`);
  await definition.write(client);
  assert.match(String(definition.useKept()), /^(extension_host\.call_refused|actions\.forbidden)$/u);
  assert.equal(count(), 1);
  // The worker ends inside its transaction: the Host rolls back what it left open, and the connection is free again.
  await assert.rejects(async () => definition.crash(client), (error: unknown) => error instanceof ActionError && error.code === "extension_host.plugin_stopped");
  assert.ok(exits.some(exit => exit.plugin === plugin));
  assert.equal(writer.isTransaction, false);
  assert.equal(count(), 1);
});

test("a plugin that committed its transaction and then waits past the silence bound in the same call is not stopped", async () => {
  // A Host of its own with a short silence bound, so the wait past it is a fraction of a second rather than the suite's 2 s.
  const quiet = new ExtensionHost({ launch, silenceMs: 200, onExit: (plugin, error) => exits.push({ plugin, code: (error as ActionError).code }) });
  try {
    const { client, writer, count } = await database();
    const { plugin, definition } = await load(`export default {
      async write(db) {
        await db.transaction(tx => {
          tx.run("INSERT INTO notes (body) VALUES ('kept')");
        });
        // What a concurrent action does after its commit: wait on a model or an outside service, longer than the silence bound.
        await new Promise(resolve => setTimeout(resolve, 400));
        return "done";
      },
    };`, undefined, quiet);
    assert.equal(await definition.write(client), "done");
    assert.ok(!exits.some(exit => exit.plugin === plugin), "the closed transaction starts no wait on the plugin");
    assert.equal(writer.isTransaction, false);
    assert.equal(count(), 1);
  } finally { await quiet.stop(); }
});

test("SEC: C-09 a plugin whose transaction body never returns is stopped, its transaction rolled back, and the Host and other plugins go on", async () => {
  const { client, writer, count } = await database();
  const { plugin, definition } = await load(`export default {
    async write(db) { return db.transaction(tx => { tx.run("INSERT INTO notes (body) VALUES ('lost')"); for (;;) {} }); },
  };`);
  const started = Date.now();
  await assert.rejects(async () => definition.write(client), (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering");
  assert.ok(Date.now() - started < 5_000);
  assert.ok(exits.some(exit => exit.plugin === plugin && exit.code === "extension_host.not_answering"));
  assert.equal(writer.isTransaction, false);
  assert.equal(count(), 0);
  const other = await load(`export default { ok() { return "ok"; } };`);
  assert.equal(other.definition.ok(), "ok");
});

/** Busy-wait `ms` in the plugin's worker, as a body doing real work would: the Host is held, and hears nothing meanwhile. */
const busy = (ms: number) => `{ const until = Date.now() + ${ms}; while (Date.now() < until) {} }`;

test("SEC: C-12 the Host's own write waits for a plugin's open transaction, and is neither taken into it nor refused by it", async () => {
  const { client, writer, count } = await database();
  const { definition } = await load(`export default {
    async write(db, opened) {
      return db.transaction(tx => {
        tx.run("INSERT INTO notes (body) VALUES ('plugin')");
        opened();
        ${busy(300)}
        throw new Error("plugin undone");
      });
    },
  };`);
  const hostWrite: { inPluginTransaction?: boolean } = {};
  // Queued from inside the plugin's open transaction: it runs once the transaction is over, on the same connection.
  const opened = () => setImmediate(() => {
    hostWrite.inPluginTransaction = writer.isTransaction;
    writer.prepare("INSERT INTO notes (body) VALUES ('host')").run();
  });
  await assert.rejects(async () => definition.write(client, opened), /plugin undone/);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(hostWrite.inPluginTransaction, false);
  assert.deepEqual(writer.prepare("SELECT body FROM notes ORDER BY id").all().map(row => row.body), ["host"]);
  assert.equal(count(), 1);
});

test("SEC: C-12 two plugins' transactions never interleave: one's statements never land in the other's open transaction", async () => {
  const { client, writer } = await database();
  const first = await load(`export default {
    async write(db, opened) {
      return db.transaction(tx => {
        tx.run("INSERT INTO notes (body) VALUES ('first one')");
        opened();
        ${busy(300)}
        tx.run("INSERT INTO notes (body) VALUES ('first two')");
        throw new Error("first undone");
      });
    },
  };`);
  const second = await load(`export default {
    async write(db) {
      return db.transaction(tx => {
        const seen = tx.all("SELECT body FROM notes ORDER BY id").map(row => row.body);
        tx.run("INSERT INTO notes (body) VALUES ('second')");
        return seen;
      });
    },
  };`);
  // The second plugin's transaction is asked for from inside the first's, while it is open.
  let secondWrite!: Promise<unknown>;
  await assert.rejects(async () => first.definition.write(client, () => { secondWrite = second.definition.write(client) as Promise<unknown>; }), /first undone/);
  // The second ran after the first rolled back: it saw none of the first's rows, and its own row was not undone with them.
  assert.deepEqual(await secondWrite, []);
  assert.deepEqual(writer.prepare("SELECT body FROM notes ORDER BY id").all().map(row => row.body), ["second"]);
  assert.equal(writer.isTransaction, false);
});

test("SEC: C-05 what plugin code writes to the ExtensionHost's stderr reaches the Host's log marked as its own, its control characters shown, each line bounded", () => {
  const lines = extensionHostStderrLines();
  // A forged Host line, a cursor move (C0 ESC) and a lone C1 CSI, split across chunks: one marked line, nothing obeyed.
  assert.equal(lines("ok\n[host] fake\x1b[2J"), "[extension-host] ok\n[extension-host] [host] fake\\x1b[2J");
  assert.equal(lines("\x9b31m\x85end\r\n"), "\\x9b31m\\x85end\\x0d\n");
  // One endless line keeps its first EXTENSION_HOST_LOG_LINE_CHARS characters, counts the rest, and the next line starts fresh.
  const long = `${"a".repeat(EXTENSION_HOST_LOG_LINE_CHARS)}${"b".repeat(10)}`;
  assert.equal(lines(long.slice(0, 100)) + lines(long.slice(100)) + lines("\nnext\n"),
    `[extension-host] ${"a".repeat(EXTENSION_HOST_LOG_LINE_CHARS)} [10 more characters not shown]\n[extension-host] next\n`);
});

test("AbortSignal crosses the ExtensionHost as a real AbortSignal and propagates live and pre-aborted states", async () => {
  const { definition } = await load(`import { setTimeout as delay } from "node:timers/promises";
  export default {
    checkPreAborted(signal) {
      return { isSignal: signal instanceof AbortSignal, aborted: signal.aborted, reason: String(signal.reason) };
    },
    async waitAbort(signal) {
      try { await delay(5_000, undefined, { signal }); return "completed"; }
      catch (error) { return { name: error.name, aborted: signal.aborted, reason: String(signal.reason) }; }
    },
  };`);
  const pre = AbortSignal.abort("already-stopped");
  assert.deepEqual(definition.checkPreAborted(pre), { isSignal: true, aborted: true, reason: "already-stopped" });
  const live = new AbortController();
  const pending = definition.waitAbort(live.signal) as Promise<unknown>;
  setTimeout(() => live.abort("cancelled-by-host"), 40);
  assert.deepEqual(await pending, { name: "AbortError", aborted: true, reason: "cancelled-by-host" });
});

test("SEC: transaction handles resolve to the exact live Host handle inside the transaction and refuse expired or forged handles", async () => {
  const { client } = await database();
  const seen = new WeakSet<object>();
  let liveTx: object | undefined;
  const { definition } = await load(`export default {
    async useTx(db, join) {
      let kept;
      const inside = await db.transaction(tx => {
        kept = tx;
        tx.run("INSERT INTO notes (body) VALUES ('handle-test')");
        return join(tx);
      });
      return { inside, after: join(kept), forged: join({ get() {}, all() {}, run() {} }) };
    },
  };`);
  const join = (tx: unknown) => {
    if (!tx || typeof tx !== "object") return "invalid";
    if (!seen.has(tx)) {
      if (liveTx === undefined) {
        liveTx = tx;
        seen.add(tx);
        return "matched";
      }
      return "rejected";
    }
    return tx === liveTx ? "same-after" : "rejected";
  };
  const result = await definition.useTx(client, join) as { inside: string; after: string; forged: string };
  assert.equal(result.inside, "matched");
  // After the transaction exits, the opaque handle token is deleted so the worker cannot replay the expired handle.
  assert.equal(result.after, "rejected");
  assert.equal(result.forged, "rejected");
});

test("UI text provider bridges into the ExtensionHost worker in the calling request's AsyncLocalStorage context", async () => {
  const slot = Symbol.for("molis.work.ui-text.v1");
  const previous = Reflect.get(globalThis, slot);
  const localeScope = new AsyncLocalStorage<string>();
  Reflect.set(globalThis, slot, {
    locale: () => localeScope.getStore() ?? null,
    intlLocale: (tag: string) => tag,
    noContext: () => "throw",
    ownerOfPrefix: (prefix: string) => prefix === "demo" ? "owner-demo" : null,
    message: (owner: string, key: string, locale: string) => owner === "owner-demo" && key === "demo.hello" ? `${locale}:hi` : null,
    defaultLocale: () => "en",
  });
  try {
    const { definition } = await load(`const slot = Symbol.for("molis.work.ui-text.v1");
    export default {
      read() {
        const provider = Reflect.get(globalThis, slot);
        if (!provider) return null;
        const locale = provider.locale();
        const owner = provider.ownerOfPrefix("demo");
        return { locale, owner, message: owner && locale ? provider.message(owner, "demo.hello", locale) : null };
      },
    };`);
    assert.deepEqual(localeScope.run("zh-CN", () => definition.read()), { locale: "zh-CN", owner: "owner-demo", message: "zh-CN:hi" });
    assert.deepEqual(localeScope.run("en", () => definition.read()), { locale: "en", owner: "owner-demo", message: "en:hi" });
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, slot);
    else Reflect.set(globalThis, slot, previous);
  }
});

test("SEC: routed request controls keep WeakMap identity across ExtensionHost IPC, refuse copies or cross-plugin tokens, and drop handles on unload", async () => {
  const client: ActionClient = {
    discover: () => [],
    discoverOne: () => undefined,
    invoke: () => Promise.resolve(undefined),
  };
  const caller = {
    actor_id: "person-1",
    project_id: "project-1",
    audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: ["sample:write"],
  };
  const { control, end } = projectRouteControl(
    { beforeEffect: async () => undefined },
    "project-1",
    client,
    async () => undefined,
    caller,
    { id: "route-msg-1" },
  );
  assert.equal(isRoutedControl(control), true);

  const first = await load(`export default {
    roundTrip(execution, check) {
      return {
        exact: check(execution),
        copied: check({ ...execution }),
        forged: check({ project_id: "project-1", beforeEffect: async () => undefined }),
      };
    },
    leak(execution) {
      return execution;
    },
  };`);
  const second = await load(`export default {
    replay(token, check) {
      return check(token);
    },
  };`);

  const seen: unknown[] = [];
  const check = (value: unknown) => {
    seen.push(value);
    return isRoutedControl(value) && value === control;
  };
  assert.deepEqual(first.definition.roundTrip(control, check), { exact: true, copied: false, forged: false });
  assert.equal(seen[0], control);
  assert.notEqual(seen[1], control);

  const leaked = first.definition.leak(control) as PluginExecutionControl;
  assert.equal(leaked, control);
  assert.equal(second.definition.replay({ project_id: "project-1" }, check), false);

  end();
  await host.unload(first.plugin);
  await host.unload(second.plugin);
});

test("SEC: servicesUntilStopped preserves ExtensionHost database write-halves and transaction owner alias across inertAfterStop", async () => {
  const { client, writer } = await database();
  let stopped = false;
  let committed = false;
  const calls = new StoppedServiceCalls();
  const startContext: PluginStartContext = {
    plugin_id: "00000000-0000-4000-8000-000000000099",
    install_id: "install-99",
    installation_generation: "gen-1",
    provider_id: "install-99",
    project_id: "project-99",
    deployment: "local",
    grants: [],
    requireGrant: () => {},
    services: { database: client } as unknown as NonNullable<PluginStartContext["services"]>,
  };
  const guarded = servicesUntilStopped(startContext, () => stopped, calls);
  const db = guarded.services!.database!;
  assert.notEqual(db, client);

  const { definition } = await load(`export default {
    async commitWithJoin(database, join) {
      return await database.transaction(tx => {
        tx.run("INSERT INTO notes (body) VALUES ('guarded-tx')");
        return join(tx);
      });
    },
  };`);

  const join = (tx: unknown) => joinPluginTransaction(db, tx as Parameters<typeof joinPluginTransaction>[1], afterCommit => {
    afterCommit(() => { committed = true; });
    return "joined";
  });
  assert.equal(await definition.commitWithJoin(db, join), "joined");
  assert.equal(committed, true);
  assert.deepEqual(writer.prepare("SELECT body FROM notes WHERE body = 'guarded-tx'").all().map(row => row.body), ["guarded-tx"]);

  // Once stopped, a refusal from the closed/revoked database is swallowed by inertAfterStop and counted instead of throwing.
  stopped = true;
  assert.equal(db.get("SELECT * FROM missing_table"), undefined);
  assert.equal(calls.count({ install_id: "install-99", installation_generation: "gen-1" }), 1);
});

test("SEC: async work started inside a synchronous transaction callback inherits its live enclosing call while leaked tx handles stay refused", async () => {
  const { client } = await database();
  const { definition } = await load(`export default {
    async admitAndFlush(db, afterTx) {
      let pending;
      let leakedTx;
      await db.transaction(tx => {
        leakedTx = tx;
        tx.run("INSERT INTO notes (body) VALUES ('tx-parent')");
        pending = Promise.resolve().then(() => {
          const read = db.get("SELECT body FROM notes WHERE body = 'tx-parent'");
          let leakedCode = "ok";
          try { leakedTx.run("INSERT INTO notes (body) VALUES ('leaked')"); } catch (error) { leakedCode = error.code ?? error.message; }
          return { read: read?.body ?? null, after: afterTx(), leakedCode };
        });
      });
      return await pending;
    },
  };`);
  const result = await definition.admitAndFlush(client, () => "parent-alive") as { read: string | null; after: string; leakedCode: string };
  assert.equal(result.read, "tx-parent");
  assert.equal(result.after, "parent-alive");
  assert.equal(result.leakedCode, "extension_host.call_refused");
});

test("SEC: callable function properties (such as RetainedActionAuthority.assertCurrent) cross ExtensionHost IPC and expire with their call", async () => {
  let heldAfter: ((...args: unknown[]) => unknown) & { assertCurrent?: () => unknown } | undefined;
  const { definition } = await load(`export default {
    async useAuthority(retain, receive) {
      const authority = retain();
      const asyncResult = await authority();
      const syncResult = authority.assertCurrent();
      const echoed = await receive(authority);
      return { asyncResult, syncResult, echoed, hasProto: Object.hasOwn(authority, "constructor") };
    },
  };`);
  const retain = () => Object.assign(async () => "validated", { assertCurrent: () => "current" });
  const receive = async (authority: ((...args: unknown[]) => unknown) & { assertCurrent?: () => unknown }) => {
    heldAfter = authority;
    return [await authority(), authority.assertCurrent?.()];
  };
  const out = await definition.useAuthority(retain, receive) as { asyncResult: string; syncResult: string; echoed: unknown[]; hasProto: boolean };
  assert.deepEqual(out, { asyncResult: "validated", syncResult: "current", echoed: ["validated", "current"], hasProto: false });
  assert.throws(() => heldAfter?.assertCurrent?.(), { code: "extension_host.call_refused" });
});

test("nonBlockingStub invokes synchronous worker functions without blocking Host, preserves ALS, rejects thenables when requireSynchronous, and enforces silence bound", async () => {
  const { nonBlockingStub } = await import("../apps/local-host/dist/extension-host/peer.js");
  const { Mailslot } = await import("../apps/local-host/dist/extension-host/marshal.js");
  const scope = new AsyncLocalStorage<string>();
  const { definition } = await load(`export default {
    syncRead(read) { return "seen:" + read(); },
    returnsPromise() { return Promise.resolve("async-sneak"); },
    spinSync() { for (;;) {} },
  };`);
  const callSyncRead = nonBlockingStub(definition.syncRead);
  const callReturnsPromise = nonBlockingStub(definition.returnsPromise);
  const callSpinSync = nonBlockingStub(definition.spinSync);
  assert.ok(callSyncRead && callReturnsPromise && callSpinSync);

  let hostMailslotWaits = 0;
  const origTake = Mailslot.prototype.take;
  Mailslot.prototype.take = function(...args) { hostMailslotWaits++; return origTake.apply(this, args); };
  try {
    const seen = await scope.run("als-pass-1", () => callSyncRead([() => scope.getStore()], { requireSynchronous: true }));
    assert.equal(seen, "seen:als-pass-1");
    assert.equal(hostMailslotWaits, 0, "non-blocking stub must not call Mailslot.take on Host main thread");

    await assert.rejects(
      () => callReturnsPromise([], { requireSynchronous: true }),
      (error: unknown) => error instanceof ActionError && error.code === "actions.async_required",
    );
    assert.equal(hostMailslotWaits, 0);

    // Silence bound still ends a spinning worker even when called non-blockingly with requireSynchronous.
    const started = Date.now();
    await assert.rejects(
      () => callSpinSync([], { requireSynchronous: true }),
      (error: unknown) => error instanceof ActionError && error.code === "extension_host.not_answering",
    );
    assert.ok(Date.now() - started < 4_500, "spinning sync worker stopped by silence timer");
    assert.equal(hostMailslotWaits, 0);
  } finally {
    Mailslot.prototype.take = origTake;
  }
});

/** Find index of an exact consecutive argument tuple before `--` so bwrap flag/target pairing is verified strictly. */
function findBwrapTuple(args: readonly string[], ...tuple: readonly string[]): number {
  const stop = args.indexOf("--");
  const limit = stop === -1 ? args.length : stop;
  for (let i = 0; i <= limit - tuple.length; i++) {
    if (tuple.every((value, offset) => args[i + offset] === value)) return i;
  }
  return -1;
}

const runtimeUnavailable = (error: unknown): error is ActionError =>
  error instanceof ActionError && error.code === "extension_host.runtime_unavailable" && error.kind === "unavailable";

test("SEC: C-03/C-04 linuxIsolatedLaunch fails closed without bwrap in every tier, refuses unshare, and pairs bwrap masks for secret dirs and real .env", async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "extension-host-linux-sandbox-")));
  t.after(() => rm(base, { recursive: true, force: true }));

  const fakeUserHome = join(base, "user-home");
  const fakeSsh = join(fakeUserHome, ".ssh");
  const fakeAws = join(fakeUserHome, ".aws");
  const fakeGnupg = join(fakeUserHome, ".gnupg");
  const testHome = join(base, "molis-home");
  const allowed = join(testHome, "plugin-packages");
  await mkdir(fakeSsh, { recursive: true });
  await mkdir(fakeAws, { recursive: true });
  await mkdir(fakeGnupg, { recursive: true });
  const fakeGcloud = join(fakeUserHome, ".config", "gcloud");
  const fakeCargo = join(fakeUserHome, ".cargo", "credentials.toml");
  await mkdir(fakeGcloud, { recursive: true });
  await mkdir(dirname(fakeCargo), { recursive: true });
  await writeFile(fakeCargo, "token");
  await mkdir(allowed, { recursive: true });

  const realEnvFiles = {
    env: join(fakeUserHome, ".env"),
    envLocal: join(fakeUserHome, ".env.local"),
    envProd: join(fakeUserHome, ".env.production"),
    namedEnv: join(fakeUserHome, "app.env"),
    envExampleLocal: join(fakeUserHome, ".env.example.local"),
  };
  const preservedFiles = {
    envExample: join(fakeUserHome, ".env.example"),
    envSample: join(fakeUserHome, ".env.sample"),
    envTemplate: join(fakeUserHome, ".env.template"),
    envLocalExample: join(fakeUserHome, ".env.local.example"),
    gcloudNotes: join(fakeUserHome, ".config", "gcloud-notes.md"),
    cargoConfig: join(fakeUserHome, ".cargo", "config.toml"),
    notes: join(fakeUserHome, "notes.txt"),
  };
  for (const file of [...Object.values(realEnvFiles), ...Object.values(preservedFiles)]) {
    await writeFile(file, "content");
  }

  // 1. protectedLocalRoots includes secret dirs, Molis Home, and real .env files while excluding .env templates and ordinary files.
  const protectedPaths = protectedLocalRoots(testHome, fakeUserHome);
  // Entries of several segments live below the top level (`~/.config/gcloud`); the folder around them stays the person's.
  for (const expected of [fakeSsh, fakeAws, fakeGnupg, fakeGcloud, fakeCargo, join(fakeUserHome, ".azure"), testHome, ...Object.values(realEnvFiles)]) {
    assert.ok(protectedPaths.includes(expected), `protectedLocalRoots must include ${expected}`);
  }
  for (const template of Object.values(preservedFiles)) {
    assert.equal(protectedPaths.includes(template), false, `protectedLocalRoots must preserve ${template}`);
  }

  const node = "/usr/bin/node";
  const nodeArgs = ["--permission", `--allow-fs-read=${allowed}`, "--allow-worker", "--no-addons", "extension-host.js"];
  const filesNodeArgs = ["--permission", "--allow-fs-read=*", "--allow-fs-write=*", "--allow-worker", "--no-addons", "extension-host.js"];
  const bwrap = { tool: "bwrap" as const, command: "/usr/bin/bwrap" };
  // Not a sandbox any tier may run in (user decision 2026-12-12): `unshare -rn` cannot hide a path.
  const unshare = { tool: "unshare", command: "/usr/bin/unshare" } as unknown as LinuxNetworkSandbox;
  const forwarderSocketRoot = join(testHome, "forwarder-sockets");
  const forwarderDir = join(forwarderSocketRoot, "fwd-1");
  await mkdir(forwarderDir, { recursive: true });
  const forwarderSocket = join(forwarderDir, "forwarder.sock");
  const networkOptions = { roots: [allowed], protectedPaths, forwarderSocket, forwarderSocketRoot };
  const networkNeedsBwrap = (error: unknown) => runtimeUnavailable(error) && error.message.includes("bubblewrap");

  // 2. Every tier fails closed without a sandbox. Network tiers require bwrap even if the forwarder is available.
  assert.throws(() => linuxIsolatedLaunch(node, nodeArgs, "/app", null), runtimeUnavailable);
  assert.throws(() => linuxIsolatedLaunch(node, filesNodeArgs, "/app", null, { files: true }, { roots: [allowed], protectedPaths }), runtimeUnavailable);
  assert.throws(() => linuxIsolatedLaunch(node, filesNodeArgs, "/app", null, { files: true, network: true }, networkOptions), networkNeedsBwrap);
  assert.throws(() => linuxIsolatedLaunch(node, nodeArgs, "/app", null, { network: true }, networkOptions), networkNeedsBwrap);

  // 3. unshare is refused in every tier, the default one included: it cannot hide the machine's Unix sockets or C-03 paths.
  assert.throws(() => linuxIsolatedLaunch(node, nodeArgs, "/app", unshare), networkNeedsBwrap);
  assert.throws(() => linuxIsolatedLaunch(node, filesNodeArgs, "/app", unshare, { files: true }, { roots: [allowed], protectedPaths }), runtimeUnavailable);
  assert.throws(() => linuxIsolatedLaunch(node, filesNodeArgs, "/app", unshare, { files: true, network: true }, networkOptions), networkNeedsBwrap);
  assert.throws(() => linuxIsolatedLaunch(node, filesNodeArgs, "/app", unshare, { files: true }), runtimeUnavailable);
  assert.throws(() => linuxIsolatedLaunch(node, nodeArgs, "/app", unshare, { network: true }, networkOptions), networkNeedsBwrap);

  // 4. bwrap default tier isolates network and binds root read-only.
  const defaultBwrap = linuxIsolatedLaunch(node, nodeArgs, "/app", bwrap);
  assert.equal(defaultBwrap.command, "/usr/bin/bwrap");
  assert.ok(findBwrapTuple(defaultBwrap.args, "--unshare-net") >= 0);
  assert.ok(findBwrapTuple(defaultBwrap.args, "--die-with-parent") >= 0);
  assert.ok(findBwrapTuple(defaultBwrap.args, "--ro-bind", "/", "/") >= 0);
  assert.ok(findBwrapTuple(defaultBwrap.args, "--dev", "/dev") >= 0);
  assert.ok(findBwrapTuple(defaultBwrap.args, "--proc", "/proc") >= 0);
  assert.deepEqual(defaultBwrap.args.slice(defaultBwrap.args.indexOf("--")), ["--", node, ...nodeArgs]);

  // 5. bwrap + local:files pairs `--tmpfs <dir>` for secret dirs & Home, pairs `--ro-bind /dev/null <file>` for real .env files,
  //    preserves .env templates, and re-exposes code roots read-only AFTER masking Home.
  const bwrapFiles = linuxIsolatedLaunch(node, filesNodeArgs, "/app", bwrap, { files: true }, { roots: [allowed], protectedPaths });
  assert.equal(bwrapFiles.command, "/usr/bin/bwrap");
  assert.ok(findBwrapTuple(bwrapFiles.args, "--unshare-net") >= 0, "files-only keeps network isolated");
  assert.ok(findBwrapTuple(bwrapFiles.args, "--bind", "/", "/") >= 0);
  for (const dir of [fakeSsh, fakeAws, fakeGnupg, fakeGcloud, testHome]) {
    assert.ok(findBwrapTuple(bwrapFiles.args, "--tmpfs", dir) >= 0, `expected consecutive [--tmpfs, ${dir}]`);
  }
  for (const envFile of [...Object.values(realEnvFiles), fakeCargo]) {
    assert.ok(findBwrapTuple(bwrapFiles.args, "--ro-bind", "/dev/null", envFile) >= 0, `expected consecutive [--ro-bind, /dev/null, ${envFile}]`);
  }
  for (const preserved of Object.values(preservedFiles)) {
    assert.equal(bwrapFiles.args.includes(preserved), false, `template/ordinary file must not be masked: ${preserved}`);
  }
  // A folder the Host may not enter hides whether a credential is inside: it is masked whole, and the tier still starts.
  if (process.getuid?.() !== 0) {
    const closed = join(base, "closed-home", ".config");
    await mkdir(closed, { recursive: true });
    await chmod(closed, 0o000);
    try {
      const { args } = linuxIsolatedLaunch(node, filesNodeArgs, "/app", bwrap, { files: true },
        { roots: [allowed], protectedPaths: protectedLocalRoots(testHome, dirname(closed)) });
      assert.ok(findBwrapTuple(args, "--tmpfs", closed) >= 0, "an unreadable ~/.config is masked whole");
    } finally { await chmod(closed, 0o700); }
  }
  const homeMaskIndex = findBwrapTuple(bwrapFiles.args, "--tmpfs", testHome);
  const rootRebindIndex = findBwrapTuple(bwrapFiles.args, "--ro-bind", allowed, allowed);
  assert.ok(homeMaskIndex >= 0 && rootRebindIndex > homeMaskIndex, "code root --ro-bind must come after Home --tmpfs");

  // 5b. A files tier hides every forwarder socket of the Host, those made after it started included: a plugin that writes as the person
  //     can neither remove nor replace one. The mask comes after the C-03 masks, over the whole socket directory.
  const bwrapFilesHidden = linuxIsolatedLaunch(node, filesNodeArgs, "/app", bwrap, { files: true }, { roots: [allowed], protectedPaths, forwarderSocketRoot });
  assert.deepEqual(bwrapFilesHidden.args, [...bwrapFiles.args.slice(0, bwrapFiles.args.indexOf("--")), "--tmpfs", forwarderSocketRoot, "--", node, ...filesNodeArgs]);

  // 6. Both network tiers keep the namespace and every mask, then show exactly their own socket directory again, read-only.
  const socketRequired = (error: unknown) => runtimeUnavailable(error) && error.message.includes("Host forwarder Unix socket");
  assert.throws(() => linuxIsolatedLaunch(node, nodeArgs, "/app", bwrap, { network: true }), socketRequired);
  assert.throws(() => linuxIsolatedLaunch(node, filesNodeArgs, "/app", bwrap, { files: true, network: true }, { roots: [allowed], protectedPaths }), socketRequired);
  const socketBind = ["--ro-bind", forwarderDir, forwarderDir];
  const socketArg = `--forwarder-socket=${forwarderSocket}`;
  const bwrapNetwork = linuxIsolatedLaunch(node, nodeArgs, "/app", bwrap, { network: true }, networkOptions);
  assert.equal(bwrapNetwork.command, "/usr/bin/bwrap");
  assert.deepEqual(bwrapNetwork.args, [...defaultBwrap.args.slice(0, defaultBwrap.args.indexOf("--")), ...socketBind, "--", node, ...nodeArgs, socketArg]);
  const bwrapFilesAndNet = linuxIsolatedLaunch(node, filesNodeArgs, "/app", bwrap, { files: true, network: true }, networkOptions);
  assert.equal(bwrapFilesAndNet.command, "/usr/bin/bwrap");
  assert.ok(findBwrapTuple(bwrapFilesAndNet.args, "--unshare-net") >= 0);
  assert.deepEqual(bwrapFilesAndNet.args, [...bwrapFiles.args.slice(0, bwrapFiles.args.indexOf("--")), "--tmpfs", forwarderSocketRoot, ...socketBind, "--", node, ...filesNodeArgs, socketArg]);
  assert.equal(bwrapFilesAndNet.args.some((arg, index) => arg === "--bind" && bwrapFilesAndNet.args[index + 1] === forwarderDir), false, "never a writable socket mount");
  assert.ok(findBwrapTuple(bwrapFilesAndNet.args, "--tmpfs", fakeSsh) >= 0);
  assert.ok(findBwrapTuple(bwrapFilesAndNet.args, "--tmpfs", testHome) >= 0);
  assert.ok(findBwrapTuple(bwrapFilesAndNet.args, "--ro-bind", "/dev/null", realEnvFiles.env) >= 0);
  assert.ok(findBwrapTuple(bwrapFilesAndNet.args, "--ro-bind", "/dev/null", realEnvFiles.envLocal) >= 0);
  assert.equal(bwrapFilesAndNet.args.includes(preservedFiles.envExample), false);
  assert.ok(findBwrapTuple(bwrapFilesAndNet.args, "--ro-bind", allowed, allowed) >= 0);
});

test("S-plugin-network-forwarder every Linux bwrap tier hides where this machine keeps Unix sockets, giving back only code, linked projects and its own forwarder", async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "extension-host-linux-sockets-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  // Stand-ins for /run (the session bus, a container daemon, key agents) and /tmp holding a test Home's code, a linked project, a file
  // of the person's and the forwarder socket directories of this Host and of another one.
  const runDir = join(base, "run");
  const tmpDir = join(base, "tmp");
  const codeRoot = join(tmpDir, "home", "plugin-packages");
  const project = join(runDir, "project");
  const forwarderRoot = join(tmpDir, "molis-fwd-own");
  const forwarderDir = join(forwarderRoot, "fwd-1");
  const otherHostRoot = join(tmpDir, "molis-fwd-other");
  const outsideCode = join(base, "app", "preinstalled-plugins");
  for (const dir of [codeRoot, project, forwarderDir, otherHostRoot, outsideCode]) await mkdir(dir, { recursive: true });
  const node = "/usr/bin/node";
  const nodeArgs = ["--permission", "extension-host.js"];
  const bwrap = { tool: "bwrap" as const, command: "/usr/bin/bwrap" };
  const places = { roots: [codeRoot, outsideCode], protectedPaths: [], socketDirectories: [runDir], temporaryDirectories: [tmpDir], workspaces: [project] };
  const forwarderSocket = join(forwarderDir, "forwarder.sock");

  for (const [tier, access] of [["none", undefined], ["files", { files: true }], ["network", { network: true }], ["files+network", { files: true, network: true }]] as const) {
    const { args } = linuxIsolatedLaunch(node, nodeArgs, "/app", bwrap, access, { ...places, forwarderSocket });
    const at = (...tuple: string[]) => findBwrapTuple(args, ...tuple);
    const end = args.indexOf("--");
    const files = Boolean(access && "files" in access);
    // The run-time socket places are hidden in every tier.
    assert.ok(at("--tmpfs", runDir) >= 0 && at("--tmpfs", runDir) < end, `${tier}: ${runDir} hidden`);
    if (!files) {
      // Without local:files the temporary directory is hidden whole; code inside it comes back read-only after the mask.
      assert.ok(at("--tmpfs", tmpDir) >= 0, `${tier}: temporary directory hidden`);
      assert.ok(at("--ro-bind", codeRoot, codeRoot) > at("--tmpfs", tmpDir), `${tier}: code root back after the mask`);
      assert.equal(at("--ro-bind", outsideCode, outsideCode), -1, `${tier}: code outside the masks needs no rebind`);
      assert.equal(at("--bind", project, project), -1, `${tier}: no linked project without local:files`);
    } else {
      // With local:files the person's temporary files stay reachable; every Molis Work forwarder socket directory there is hidden, and
      // linked projects under a hidden place come back writable.
      assert.equal(at("--tmpfs", tmpDir), -1, `${tier}: temporary directory stays the person's`);
      for (const root of [forwarderRoot, otherHostRoot]) assert.ok(at("--tmpfs", root) >= 0, `${tier}: ${root} hidden`);
      assert.ok(at("--bind", project, project) > at("--tmpfs", runDir), `${tier}: linked project back after the mask`);
    }
    // A network tier sees its own forwarder's directory again, read-only, after every mask; no other tier sees it.
    const forwarderBack = at("--ro-bind", forwarderDir, forwarderDir);
    if (access && "network" in access) {
      assert.ok(forwarderBack > at("--tmpfs", files ? forwarderRoot : tmpDir), `${tier}: forwarder back after the masks`);
    } else assert.equal(forwarderBack, -1, `${tier}: no forwarder`);
    assert.equal(args.some((arg, index) => arg === "--bind" && args[index + 1] === forwarderDir), false, `${tier}: never a writable socket mount`);
  }

  // A code root that does not exist yet (no package installed so far): its nearest existing directory under the mask is shown again,
  // so packages installed later are not hidden by it, and nothing is made on disk.
  const laterHome = join(tmpDir, "later-home");
  await mkdir(laterHome);
  const notYet = join(laterHome, "plugin-packages");
  const later = linuxIsolatedLaunch(node, nodeArgs, "/app", bwrap, undefined, { roots: [notYet], temporaryDirectories: [tmpDir] });
  assert.ok(findBwrapTuple(later.args, "--ro-bind", laterHome, laterHome) > findBwrapTuple(later.args, "--tmpfs", tmpDir));
  assert.equal(existsSync(notYet), false, "nothing made on disk");

  // The places this machine keeps sockets in: existing directories, each once, none inside another, this Host's temporary one among them.
  const runtime = linuxRuntimeDirectories(), temporary = linuxTemporaryDirectories();
  for (const dir of [...runtime, ...temporary]) assert.equal((await realpath(dir)) === dir && existsSync(dir), true, dir);
  for (const found of [runtime, temporary]) {
    for (const dir of found) assert.equal(found.some(other => other !== dir && (dir + "/").startsWith(other + "/")), false, dir);
  }
  const ownTemporary = await realpath(tmpdir());
  assert.ok(temporary.some(dir => (ownTemporary + "/").startsWith(dir + "/")), "this Host's temporary directory is covered");
});

test("SEC: C-03 macOS Seatbelt with local:files denies real .env files and symlinks while allowing .env templates and ordinary files", mac, async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "extension-host-macos-env-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const testHome = join(base, "home");
  const pkgDir = join(testHome, "plugin-packages");
  const repo = join(base, "external-repo");
  await mkdir(pkgDir, { recursive: true });
  await mkdir(join(repo, ".env.secret"), { recursive: true });
  await writeFile(join(pkgDir, "ok.txt"), "pkg-ok");
  await writeFile(join(testHome, "secret.db"), "home-secret");
  await writeFile(join(testHome, ".env.example"), "inside-home-still-denied");

  const denied = {
    env: join(repo, ".env"),
    envLocal: join(repo, ".env.local"),
    envProd: join(repo, ".env.production"),
    envUpper: join(repo, ".ENV"),
    namedEnv: join(repo, "prod.env"),
    envExampleLocal: join(repo, ".env.example.local"),
    envFooExample: join(repo, ".env.fooexample"),
    envDirChild: join(repo, ".env.secret", "inside.txt"),
    homeSecret: join(testHome, "secret.db"),
    homeEnvExample: join(testHome, ".env.example"),
  };
  const allowedFiles = {
    envExample: join(repo, ".env.example"),
    envSample: join(repo, ".env.sample"),
    envTemplate: join(repo, ".env.template"),
    envLocalExample: join(repo, ".env.local.example"),
    notes: join(repo, "notes.txt"),
  };
  for (const file of [...Object.values(denied), ...Object.values(allowedFiles)]) {
    await writeFile(file, "initial");
  }
  const symlinkToEnv = join(repo, "innocent-link.txt");
  await symlink(denied.env, symlinkToEnv);

  const filesLaunch = await extensionHostLaunch([pkgDir], EXTENSION_HOST_DIRECTORY, { localAccess: { files: true }, home: testHome });
  assert.equal(filesLaunch.command, "/usr/bin/sandbox-exec");
  const profile = filesLaunch.args[1]!;
  const node = filesLaunch.args[2]!;
  const script = `
    const fs = require("node:fs");
    const tryOp = fn => { try { fn(); return "ALLOW"; } catch (e) { return e.code; } };
    const denied = ${JSON.stringify({ ...denied, symlinkToEnv })};
    const allowed = ${JSON.stringify(allowedFiles)};
    const out = { denied: {}, allowed: {}, pkgRead: "", pkgWrite: "" };
    for (const [k, p] of Object.entries(denied)) {
      out.denied[k] = { r: tryOp(() => fs.readFileSync(p, "utf8")), w: tryOp(() => fs.appendFileSync(p, "!")) };
    }
    for (const [k, p] of Object.entries(allowed)) {
      out.allowed[k] = { r: tryOp(() => fs.readFileSync(p, "utf8")), w: tryOp(() => fs.appendFileSync(p, "!")) };
    }
    out.pkgRead = tryOp(() => fs.readFileSync(${JSON.stringify(join(pkgDir, "ok.txt"))}, "utf8"));
    out.pkgWrite = tryOp(() => fs.appendFileSync(${JSON.stringify(join(pkgDir, "ok.txt"))}, "!"));
    console.log(JSON.stringify(out));
  `;
  const { stdout } = await execFileAsync("/usr/bin/sandbox-exec", ["-p", profile, node, "-e", script], { env: {} });
  const result = JSON.parse(stdout.trim()) as {
    denied: Record<string, { r: string; w: string }>;
    allowed: Record<string, { r: string; w: string }>;
    pkgRead: string;
    pkgWrite: string;
  };
  for (const [key, outcome] of Object.entries(result.denied)) {
    assert.deepEqual(outcome, { r: "EPERM", w: "EPERM" }, `macOS Seatbelt must deny read & write on ${key}`);
  }
  for (const [key, outcome] of Object.entries(result.allowed)) {
    assert.deepEqual(outcome, { r: "ALLOW", w: "ALLOW" }, `macOS Seatbelt must allow read & write on ${key}`);
  }
  assert.equal(result.pkgRead, "ALLOW");
  assert.equal(result.pkgWrite, "EPERM");
});

// @requires-platform darwin
test("SEC: C-03 macOS Seatbelt with local:files judges every path of the shared credential fixture as isCredentialPath does", mac, async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "extension-host-macos-names-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const testHome = join(base, "home"), pkgDir = join(testHome, "plugin-packages");
  await mkdir(pkgDir, { recursive: true });
  const fixture = JSON.parse(await readFile(new URL("./fixtures/credential-paths.json", import.meta.url), "utf8")) as { sensitive: string[]; allowed: string[] };
  // Each in a folder of its own, on disk under the very name; a Windows path becomes one file name holding backslashes.
  const names = [...fixture.sensitive, ...fixture.allowed, ".config\\.\\gcloud", ".config\\\\gcloud"].filter(name => name.replace(/[./]/gu, "") !== "");
  const files = names.map((name, index) => `${join(base, "names", String(index))}/${name}`);
  for (const file of files) { await mkdir(dirname(file), { recursive: true }); await writeFile(file, "fixture"); }
  const launch = await extensionHostLaunch([pkgDir], EXTENSION_HOST_DIRECTORY, { localAccess: { files: true }, home: testHome });
  const script = `
    const fs = require("node:fs");
    console.log(JSON.stringify(${JSON.stringify(files)}.map(file => { try { fs.readFileSync(file); return "ALLOW"; } catch (e) { return e.code; } })));
  `;
  const { stdout } = await execFileAsync("/usr/bin/sandbox-exec", ["-p", launch.args[1]!, launch.args[2]!, "-e", script], { env: {} });
  const read = JSON.parse(stdout.trim()) as string[];
  assert.deepEqual(files.map((file, index) => [file, read[index]]), files.map(file => [file, isCredentialPath(file) ? "EPERM" : "ALLOW"]));

  // Renaming a folder above an entry of several segments would take the file off the list: refused, while folders around it still move.
  const repo = join(base, "repo");
  for (const file of [".config/gcloud/token.db", ".config/git/credentials", ".cargo/credentials.toml", ".config/app/a.txt", "kernel/.config"]) {
    await mkdir(dirname(join(repo, file)), { recursive: true });
    await writeFile(join(repo, file), "fixture");
  }
  const moves = [[".config", "c"], [".config/git", ".config/g"], [".cargo", "d"], [".config/gcloud", "e"], [".config/app", "app"], ["kernel/.config", "kernel/old"]]
    .map(pair => pair.map(name => join(repo, name)));
  const move = `
    const fs = require("node:fs");
    const tryOp = fn => { try { fn(); return "ALLOW"; } catch (e) { return e.code; } };
    const moved = ${JSON.stringify(moves)}.map(([from, to]) => tryOp(() => fs.renameSync(from, to)));
    tryOp(() => fs.copyFileSync(${JSON.stringify(join(repo, ".config"))}, ${JSON.stringify(join(repo, "clone"))}, fs.constants.COPYFILE_FICLONE));
    moved.push(fs.existsSync(${JSON.stringify(join(repo, "clone", "gcloud"))}) ? "CLONED" : "ABSENT");
    moved.push(tryOp(() => fs.writeFileSync(${JSON.stringify(join(repo, ".config", "new.txt"))}, "new")));
    moved.push(tryOp(() => fs.renameSync(${JSON.stringify(repo)}, ${JSON.stringify(join(base, "repo2"))})));
    moved.push(tryOp(() => fs.readFileSync(${JSON.stringify(join(base, "repo2", ".config", "gcloud", "token.db"))})));
    console.log(JSON.stringify(moved));
  `;
  const moving = await execFileAsync("/usr/bin/sandbox-exec", ["-p", launch.args[1]!, launch.args[2]!, "-e", move], { env: {} });
  assert.deepEqual(JSON.parse(moving.stdout.trim()), ["EPERM", "EPERM", "EPERM", "EPERM", "ALLOW", "ALLOW", "ABSENT", "ALLOW", "ALLOW", "EPERM"]);
});

// @requires-platform darwin
test("SEC: Seatbelt denies sibling account data, root MCP credentials, and nested project credentials to a local-files worker", mac, async t => {
  const fixture = await extensionHostFileFixture(t);
  const probe = await fixture.start();
  const freshKey = join(fixture.project, "created-after-launch.pem");
  await writeFile(freshKey, "new fixture data");
  assert.deepEqual(probe({ ...fixture.data, ...fixture.denied, freshKey }), {
    root: "EPERM", sibling: "EPERM", own: "EPERM", siblingCode: "EPERM", credential: "EPERM", siblingLink: "EPERM",
    pem: "EPERM", key: "EPERM", ssh: "EPERM", netrc: "EPERM", env: "EPERM", cargo: "EPERM", gitStore: "EPERM", paddedKey: "EPERM", paddedPem: "EPERM", freshKey: "EPERM",
  });
  assert.deepEqual(probe({ entry: fixture.entry, ...fixture.allowed }), {
    entry: "read", template: "read", sshPublic: "read", cert: "read", pemPublic: "read", paddedTemplate: "read", cargoConfig: "read",
    gcloudNotes: "read", note: "read",
  });
});

test("SEC: an installed release inside the installation root starts on the Host's own two code directories, and nothing beside them", () => {
  // As installed: the running Host's `dist` lies inside the root that also holds the Home's data and the account spaces.
  const dist = dirname(EXTENSION_HOST_DIRECTORY.replace(/\/$/u, "")), installation = dirname(dist);
  const shipped = extensionHostCodeRoots(installation).slice(0, 2).map(root => root.replace(/\/$/u, ""));
  const refused = { code: "extension_host.code_root_refused" };
  for (const home of [installation, join(installation, "spaces", "account")]) {
    const forbidden = { home, allowedInHome: [join(home, "plugin-packages")] };
    assert.equal(installationDataRoot(home), installation);
    assert.deepEqual(assertCodeRoots(shipped, forbidden), shipped);
    for (const path of [installation, dist, join(dist, "extension-host"), join(shipped[0]!, "inner"), join(installation, "config")]) {
      assert.throws(() => assertCodeRoots([path], forbidden), refused, path);
    }
  }
});

test("SEC: account code roots and Linux mounts protect the installation and linked project credentials", async t => {
  const fixture = await extensionHostFileFixture(t);
  const code = join(fixture.account, "plugin-packages");
  const forbidden = { home: fixture.account, allowedInHome: [code] };
  const refused = { code: "extension_host.code_root_refused" };
  assert.equal(installationDataRoot(fixture.account), fixture.root);
  assert.deepEqual(assertCodeRoots([code], forbidden), [code]);
  for (const path of [fixture.root, dirname(fixture.data.credential), dirname(fixture.data.siblingCode)]) {
    assert.throws(() => assertCodeRoots([path], forbidden), refused);
  }
  await assert.rejects(extensionHostLaunch([code], code, { localAccess: { files: true } }), refused);
  await assert.rejects(extensionHostLaunch([dirname(fixture.data.siblingCode)], code, { home: fixture.account, localAccess: { files: true } }), refused);
  await assert.rejects(extensionHostLaunch([code], fixture.root, { home: fixture.account }), refused);
  const workspaces = catalogWorkspaceRoots(fixture.account)();
  assert.ok(workspaces.includes(fixture.project), "the account catalog supplies the linked directory to the file tier");
  const masked = await linuxProtectedPaths([code, ...workspaces], [installationDataRoot(fixture.account)]);
  const { args } = linuxIsolatedLaunch(process.execPath, [], code, { tool: "bwrap", command: "bwrap" },
    { files: true, network: true }, { roots: [code], protectedPaths: masked, forwarderSocket: join(dirname(fixture.root), "forwarder", "forwarder.sock") });
  assert.ok(args.includes("--unshare-pid"));
  assert.ok(hasArgTuple(args, ["--tmpfs", fixture.root]));
  assert.ok(hasArgTuple(args, ["--ro-bind", code, code]));
  for (const path of Object.values(fixture.denied)) assert.ok(hasArgTuple(args, ["--ro-bind", "/dev/null", path]), path);
  for (const path of Object.values(fixture.allowed)) assert.ok(!args.includes(path), path);
  const redirected = join(fixture.root, "spaces", "redirected");
  await mkdir(redirected);
  const link = join(redirected, "plugin-packages");
  await symlink(dirname(fixture.data.siblingCode), link);
  assert.throws(() => assertCodeRoots([link], { home: redirected, allowedInHome: [link] }), refused);
});

test("SEC: Linux bwrap hides sibling account data, root MCP credentials, and existing credentials in linked projects", linuxOnly, async t => {
  const fixture = await extensionHostFileFixture(t);
  const probe = await fixture.start();
  assert.deepEqual(probe(fixture.data), {
    root: "ENOENT", sibling: "ENOENT", own: "ENOENT", siblingCode: "ENOENT", credential: "ENOENT", siblingLink: "ENOENT",
  });
  for (const result of Object.values(probe(fixture.denied))) {
    assert.ok(["EACCES", "EPERM", "empty"].includes(result), `credential mount returned ${result}`);
  }
  assert.deepEqual(probe({ entry: fixture.entry, ...fixture.allowed }), {
    entry: "read", template: "read", sshPublic: "read", cert: "read", pemPublic: "read", paddedTemplate: "read", cargoConfig: "read",
    gcloudNotes: "read", note: "read",
  });
});

test("SEC: C-03/C-04 Linux bwrap isolates network and masks secret dirs and real .env files while allowing .env templates", linuxOnly, async t => {
  const bwrapCommand = ["/usr/bin/bwrap", "/bin/bwrap"].find(candidate => existsSync(candidate));
  assert.ok(bwrapCommand, "Linux CI must provide bubblewrap (bwrap) for fail-closed ExtensionHost isolation");

  const base = await realpath(await mkdtemp(join(tmpdir(), "extension-host-linux-live-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const fakeUserHome = join(base, "user");
  const fakeSsh = join(fakeUserHome, ".ssh");
  const testHome = join(base, "home");
  const pkgDir = join(testHome, "plugin-packages");
  await mkdir(fakeSsh, { recursive: true });
  await mkdir(pkgDir, { recursive: true });
  await writeFile(join(fakeSsh, "id_rsa"), "PRIVATE-KEY");
  await writeFile(join(testHome, "secret.db"), "HOME-SECRET");
  await writeFile(join(pkgDir, "ok.txt"), "pkg-ok");
  const realEnv = join(fakeUserHome, ".env");
  const envExample = join(fakeUserHome, ".env.example");
  await writeFile(realEnv, "API_KEY=super-secret");
  await writeFile(envExample, "API_KEY=example-placeholder");

  const protectedPaths = protectedLocalRoots(testHome, fakeUserHome);
  const node = await realpath(process.execPath);
  const { result, reached } = await reachable(async port => {
    const script = `
      const fs = require("node:fs");
      const tryOp = fn => { try { return { ok: true, value: fn() }; } catch (e) { return { ok: false, code: e.code }; } };
      (async () => {
        let net = "ALLOW";
        try { await fetch("http://127.0.0.1:${port}/"); } catch { net = "REFUSED"; }
        console.log(JSON.stringify({
          net,
          sshRead: tryOp(() => fs.readFileSync(${JSON.stringify(join(fakeSsh, "id_rsa"))}, "utf8")),
          homeRead: tryOp(() => fs.readFileSync(${JSON.stringify(join(testHome, "secret.db"))}, "utf8")),
          envRead: tryOp(() => fs.readFileSync(${JSON.stringify(realEnv)}, "utf8")),
          envWrite: tryOp(() => fs.writeFileSync(${JSON.stringify(realEnv)}, "overwrite")),
          exampleRead: tryOp(() => fs.readFileSync(${JSON.stringify(envExample)}, "utf8")),
          exampleWrite: tryOp(() => fs.appendFileSync(${JSON.stringify(envExample)}, "\\nOK=1")),
          pkgRead: tryOp(() => fs.readFileSync(${JSON.stringify(join(pkgDir, "ok.txt"))}, "utf8")),
          pkgWrite: tryOp(() => fs.appendFileSync(${JSON.stringify(join(pkgDir, "ok.txt"))}, "!")),
        }));
      })();
    `;
    const wrapped = linuxIsolatedLaunch(
      node,
      ["-e", script],
      base,
      { tool: "bwrap", command: bwrapCommand },
      { files: true },
      { roots: [pkgDir], protectedPaths },
    );
    const { stdout } = await execFileAsync(wrapped.command, [...wrapped.args], { cwd: wrapped.cwd, env: {} });
    return JSON.parse(stdout.trim()) as Record<string, unknown>;
  });

  assert.equal(reached, 0, "bwrap --unshare-net must prevent any connection to Host loopback");
  assert.equal(result.net, "REFUSED");
  assert.equal((result.sshRead as { ok: boolean }).ok, false, "~/.ssh masked by --tmpfs");
  assert.equal((result.homeRead as { ok: boolean }).ok, false, "Home masked by --tmpfs");
  // `bwrap --ro-bind /dev/null <file>` applies MS_NODEV|MS_RDONLY, so opening the masked `.env` fails with EACCES
  // (or reads empty if a kernel/bwrap configuration permits reading /dev/null without MS_NODEV); never the real secret.
  const envRead = result.envRead as { ok: boolean; code?: string; value?: string };
  assert.ok(
    (envRead.ok === false && (envRead.code === "EACCES" || envRead.code === "EPERM"))
      || (envRead.ok === true && envRead.value === ""),
    `real .env must be denied (EACCES via bwrap MS_NODEV) or masked empty via /dev/null, got ${JSON.stringify(envRead)}`,
  );
  assert.equal((result.envWrite as { ok: boolean }).ok, false, "real .env bind-mount is read-only");
  assert.equal(await readFile(realEnv, "utf8"), "API_KEY=super-secret", "host real .env must remain untouched");
  assert.deepEqual(result.exampleRead, { ok: true, value: "API_KEY=example-placeholder" });
  assert.equal((result.exampleWrite as { ok: boolean }).ok, true);
  assert.deepEqual(result.pkgRead, { ok: true, value: "pkg-ok" });
  assert.equal((result.pkgWrite as { ok: boolean }).ok, false, "code root is read-only");
});

function hasArgTuple(args: readonly string[], tuple: readonly string[]): boolean {
  for (let i = 0; i <= args.length - tuple.length; i++) {
    if (tuple.every((part, offset) => args[i + offset] === part)) return true;
  }
  return false;
}

/**
 * A user home whose credential entries are links the Host cannot follow to the end: `.npmrc` to nothing, `.netrc` into a locked folder,
 * `.config` to a locked folder itself, `.aws` in a circle.
 */
async function unfollowableHome(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "extension-host-links-")));
  const user = join(base, "user"), code = join(base, "code"), locked = join(base, "locked"), config = join(base, "config");
  t.after(async () => {
    for (const dir of [locked, config]) await chmod(dir, 0o700).catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  });
  for (const dir of [user, code, locked, join(config, "gcloud"), join(user, "real"), join(user, "outer")]) await mkdir(dir, { recursive: true });
  await writeFile(join(locked, "netrc"), "SECRET"); await writeFile(join(config, "gcloud", "token"), "SECRET"); await writeFile(join(user, "real", "key"), "SECRET");
  await symlink("../missing/npmrc", join(user, ".npmrc"));
  await symlink("../locked/netrc", join(user, ".netrc"));
  await symlink(config, join(user, ".config"));
  await symlink(".aws", join(user, ".aws"));
  await symlink("x".repeat(300), join(user, ".azure"));
  // A link whose own folder is reached through another link still resolves to the real place.
  await symlink("../real/key", join(user, "outer", "id_rsa")); await symlink("outer/id_rsa", join(user, ".pgpass"));
  for (const dir of [locked, config]) await chmod(dir, 0o000);
  return { base, user, code, locked, config, protectedPaths: protectedLocalRoots(undefined, user) };
}
const notRoot = { skip: process.getuid?.() === 0 && "root enters every folder" };

test("SEC: C-03 linuxIsolatedLaunch never mounts over a credential link: what it leads to is masked, or the folder the Host may not enter", notRoot, async t => {
  const f = await unfollowableHome(t);
  const { args } = linuxIsolatedLaunch("/usr/bin/node", [], f.code, { tool: "bwrap", command: "/usr/bin/bwrap" }, { files: true }, { roots: [f.code], protectedPaths: f.protectedPaths });
  for (const dir of [f.locked, f.config]) assert.ok(hasArgTuple(args, ["--tmpfs", dir]), dir);
  assert.ok(hasArgTuple(args, ["--ro-bind", "/dev/null", join(f.user, "real", "key")]));
  for (const link of [".npmrc", ".netrc", ".config", ".aws", ".azure", ".pgpass"]) assert.equal(args.includes(join(f.user, link)), false, `${link} is a link, not a mount point`);
});

// @requires-platform darwin
test("SEC: C-03 macOS Seatbelt denies the folder a credential link leads into when the Host may not enter it, even once it is opened", mac, async t => {
  const f = await unfollowableHome(t), node = await realpath(process.execPath);
  const profile = seatbeltProfile({ node, libraries: [], roots: [f.code], localAccess: { files: true }, protectedPaths: f.protectedPaths });
  for (const dir of [f.locked, f.config]) { assert.ok(profile.includes(`(subpath ${JSON.stringify(dir)})`), dir); await chmod(dir, 0o700); }
  const script = `const fs = require("node:fs"); console.log(JSON.stringify(${JSON.stringify([join(f.locked, "netrc"), join(f.user, ".netrc"), join(f.config, "gcloud", "token")])}
    .map(path => { try { return fs.readFileSync(path, "utf8"); } catch (error) { return error.code; } })));`;
  const { stdout } = await execFileAsync("/usr/bin/sandbox-exec", ["-p", profile, node, "-e", script], { env: {} });
  assert.deepEqual(JSON.parse(stdout.trim()), ["EPERM", "EPERM", "EPERM"]);
});

test("SEC: C-03 Linux bwrap starts with credential links that lead nowhere or into a locked folder, and hides what is there", { skip: linuxOnly.skip || notRoot.skip }, async t => {
  const command = ["/usr/bin/bwrap", "/bin/bwrap"].find(candidate => existsSync(candidate));
  assert.ok(command, "Linux CI must provide bubblewrap (bwrap)");
  const f = await unfollowableHome(t);
  // The plugin runs as the person, so it opens the folders again before it reads.
  const script = `const fs = require("node:fs");
    const read = path => { try { return fs.readFileSync(path, "utf8"); } catch (error) { return error.code; } };
    for (const dir of ${JSON.stringify([f.locked, f.config])}) try { fs.chmodSync(dir, 0o700); } catch {}
    console.log(JSON.stringify(${JSON.stringify([join(f.user, ".npmrc"), join(f.user, ".netrc"), join(f.locked, "netrc"), join(f.user, ".config", "gcloud", "token"),
      join(f.config, "gcloud", "token"), join(f.user, ".pgpass")])}.map(read)));`;
  const launch = linuxIsolatedLaunch(await realpath(process.execPath), ["-e", script], f.code, { tool: "bwrap", command }, { files: true }, { roots: [f.code], protectedPaths: f.protectedPaths });
  const { stdout } = await execFileAsync(launch.command, [...launch.args], { cwd: launch.cwd, env: {} });
  const seen = JSON.parse(stdout.trim()) as string[];
  assert.deepEqual(seen.slice(0, 5), Array(5).fill("ENOENT"));
  assert.ok(["EACCES", "EPERM", ""].includes(seen[5]!), `a credential file reached through links returned ${seen[5]}`);
});

test("SEC: C-03 assertCodeRoots rejects sibling ..cache paths and linuxIsolatedLaunch masks protected directories", async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "molis-exthost-launch-")));
  t.after(() => rm(base, { recursive: true, force: true }));
  const testHome = join(base, "home");
  const allowed = join(testHome, "plugin-packages");
  const sibling = join(testHome, "..cache");
  await mkdir(allowed, { recursive: true });
  await mkdir(sibling, { recursive: true });

  // Sibling path starting with `..` must NOT pass `within(home, ...)` or `within(allowed, ...)`.
  assert.throws(() => assertCodeRoots([sibling], { home: testHome, allowedInHome: [allowed] }), (error: unknown) =>
    error instanceof ActionError && error.code === "extension_host.code_root_refused");
  assert.deepEqual(assertCodeRoots([allowed], { home: testHome, allowedInHome: [allowed] }), [allowed]);

  // Linux network namespace isolation helper.
  const nodeArgs = ["--permission", "--allow-fs-read=/tmp", "host.js"];
  const withBwrap = linuxIsolatedLaunch("/usr/bin/node", nodeArgs, "/app", { tool: "bwrap", command: "/usr/bin/bwrap" });
  assert.equal(withBwrap.command, "/usr/bin/bwrap");
  assert.ok(withBwrap.args.includes("--unshare-net"));
  assert.ok(hasArgTuple(withBwrap.args, ["--", "/usr/bin/node"]));

  // unshare alone is not enough for any tier (user decision 2026-12-12).
  assert.throws(() => linuxIsolatedLaunch("/usr/bin/node", nodeArgs, "/app", { tool: "unshare", command: "/usr/bin/unshare" } as unknown as LinuxNetworkSandbox), runtimeUnavailable);

  assert.throws(() => linuxIsolatedLaunch("/usr/bin/node", nodeArgs, "/app", { tool: "bwrap", command: "/usr/bin/bwrap" }, { network: true }), runtimeUnavailable);

  // Linux bwrap C-03 masking under local:files verifies exact paired `--tmpfs <path>` and `--ro-bind <root> <root>` tuples.
  const fakeSsh = join(testHome, "fake-ssh");
  await mkdir(fakeSsh, { recursive: true });
  await writeFile(join(fakeSsh, "id_rsa"), "PRIVATE-KEY");
  await writeFile(join(allowed, "ok.txt"), "pkg-ok");

  const bwrapFilesOnly = linuxIsolatedLaunch(
    "/usr/bin/node",
    nodeArgs,
    "/app",
    { tool: "bwrap", command: "/usr/bin/bwrap" },
    { files: true },
    { roots: [allowed], protectedPaths: [fakeSsh, testHome] },
  );
  assert.equal(bwrapFilesOnly.command, "/usr/bin/bwrap");
  assert.ok(bwrapFilesOnly.args.includes("--unshare-net"), "files-only keeps network namespace isolated");
  assert.equal(hasArgTuple(bwrapFilesOnly.args, ["--tmpfs", fakeSsh]), true, "C-03 masks protected secret dir via paired --tmpfs tuple");
  assert.equal(hasArgTuple(bwrapFilesOnly.args, ["--tmpfs", testHome]), true, "C-03 masks Home dir via paired --tmpfs tuple");
  assert.equal(hasArgTuple(bwrapFilesOnly.args, ["--ro-bind", fakeSsh]), false, "protected secret dir must never appear as --ro-bind source");
  assert.equal(hasArgTuple(bwrapFilesOnly.args, ["--ro-bind", allowed, allowed]), true, "re-exposes plugin code root via paired --ro-bind tuple");

  const bwrapFilesAndNet = linuxIsolatedLaunch(
    "/usr/bin/node",
    nodeArgs,
    "/app",
    { tool: "bwrap", command: "/usr/bin/bwrap" },
    { files: true, network: true },
    { roots: [allowed], protectedPaths: [fakeSsh, testHome], forwarderSocket: join(base, "forwarder", "forwarder.sock") },
  );
  assert.equal(bwrapFilesAndNet.command, "/usr/bin/bwrap");
  assert.ok(bwrapFilesAndNet.args.includes("--unshare-net"), "both grants keep the network namespace isolated");
  assert.equal(hasArgTuple(bwrapFilesAndNet.args, ["--tmpfs", fakeSsh]), true, "C-03 keeps paired --tmpfs mask on secret dir");
  assert.equal(hasArgTuple(bwrapFilesAndNet.args, ["--tmpfs", testHome]), true, "C-03 keeps paired --tmpfs mask on Home dir");
  assert.equal(hasArgTuple(bwrapFilesAndNet.args, ["--ro-bind", allowed, allowed]), true, "C-03 keeps paired --ro-bind on code root");

  // On Linux hosts where bwrap user namespaces are available, execute a real confined read verifying C-03 masking.
  if (process.platform === "linux") {
    const bwrapPath = ["/usr/bin/bwrap", "/bin/bwrap"].find(candidate => existsSync(candidate));
    if (bwrapPath) {
      let bwrapUsable = false;
      try {
        await execFileAsync(bwrapPath, ["--unshare-net", "--ro-bind", "/", "/", "--", "/bin/true"], { env: {}, timeout: 2_000 });
        bwrapUsable = true;
      } catch {
        bwrapUsable = false;
      }
      if (bwrapUsable) {
        const probeScript = `
          const fs = require("node:fs");
          const out = { pkg: fs.readFileSync(${JSON.stringify(join(allowed, "ok.txt"))}, "utf8") };
          try { fs.readFileSync(${JSON.stringify(join(fakeSsh, "id_rsa"))}, "utf8"); out.secret = "ALLOWED"; }
          catch (e) { out.secret = e.code; }
          console.log(JSON.stringify(out));
        `;
        const liveBwrap = linuxIsolatedLaunch(
          await realpath(process.execPath),
          ["-e", probeScript],
          base,
          { tool: "bwrap", command: bwrapPath },
          { files: true },
          { roots: [allowed], protectedPaths: [fakeSsh, testHome] },
        );
        const run = await execFileAsync(liveBwrap.command, liveBwrap.args, { env: {} });
        const result = JSON.parse(run.stdout.trim()) as { pkg: string; secret: string };
        assert.equal(result.pkg, "pkg-ok");
        assert.equal(result.secret, "ENOENT", "real bwrap --tmpfs hides protected secret directory contents");
      }
    }
  }
});

test("SEC: ExtensionHost rejects load promptly on early child exit and preserves live route control across >520 short routed calls", { timeout: 60_000 }, async t => {
  // 1. Early process exit rejects load() promptly instead of hanging indefinitely.
  const dyingHost = new ExtensionHost({
    launch: { command: process.execPath, args: ["-e", "process.exit(1)"], cwd: EXTENSION_HOST_DIRECTORY },
    silenceMs: 2_000,
  });
  t.after(() => dyingHost.stop());
  const started = Date.now();
  await assert.rejects(
    dyingHost.load("00000000-0000-4000-8000-000000000901", "/nonexistent/index.mjs", { plugin_uuid: "00000000-0000-4000-8000-000000000901", name: "EarlyExit" }),
    (error: unknown) => error instanceof Error && /The ExtensionHost process ended/.test(error.message),
  );
  assert.ok(Date.now() - started < 5_000, "early exit rejected promptly without hanging");

  // 2. Live routed control survives >520 short-lived routed calls without FIFO eviction.
  const routesHome = await realpath(await mkdtemp(join(tmpdir(), "molis-exthost-routes-")));
  t.after(() => rm(routesHome, { recursive: true, force: true }));
  await mkdir(join(routesHome, "plugin-packages/p1"), { recursive: true });
  const roots = assertCodeRoots(extensionHostCodeRoots(routesHome), { home: routesHome, allowedInHome: [join(routesHome, "plugin-packages")] });
  const routeLaunch: ExtensionHostLaunch = process.platform === "darwin" || process.platform === "linux"
    ? await extensionHostLaunch(roots)
    : { command: process.execPath, args: confinedNodeArgs(roots), cwd: EXTENSION_HOST_DIRECTORY };
  const routeHost = new ExtensionHost({ launch: routeLaunch, silenceMs: 5_000 });
  t.after(() => routeHost.stop());

  const entryFile = join(routesHome, "plugin-packages/p1/index.mjs");
  await writeFile(entryFile, `export default {
    async hold(control, wait, check) {
      await wait();
      return check(control);
    },
    short(control, check) {
      return check(control);
    },
  };`);
  const mod = await routeHost.load("p1", entryFile, { plugin_uuid: "00000000-0000-4000-8000-000000000902", name: "Routes" }) as unknown as {
    hold: (c: PluginExecutionControl, wait: () => Promise<void>, check: (v: unknown) => boolean) => Promise<boolean>;
    short: (c: PluginExecutionControl, check: (v: unknown) => boolean) => boolean;
  };
  const stubClient = { discover: async () => [], invoke: async () => undefined } as unknown as ActionClient;
  const stubCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [],
    project_id: "p1",
    user_action: { source: "web", conversation_ref: "r1", message_ref: "m1" },
  };
  const makeControl = (id: string) => projectRouteControl(
    { signal: new AbortController().signal, beforeEffect: async () => undefined },
    "p1",
    stubClient,
    async () => undefined,
    stubCaller,
    { id },
  );
  const longRoute = makeControl("long");
  const gate = Promise.withResolvers<void>();
  const longTask = mod.hold(longRoute.control, () => gate.promise, value => isRoutedControl(value) && value === longRoute.control);

  for (let i = 0; i < 530; i++) {
    const shortRoute = makeControl(`short-${i}`);
    try {
      assert.equal(mod.short(shortRoute.control, value => isRoutedControl(value) && value === shortRoute.control), true);
    } finally {
      shortRoute.end();
    }
  }
  gate.resolve();
  assert.equal(await longTask, true, "long-lived route control stayed intact after 530 short routed calls");
  longRoute.end();
});

test("SEC: C-03/C-04 macOS Seatbelt sandbox-exec runs local_access.network cleanly and local_access.files canonicalizes symlinked roots while enforcing C-03 Home floor", { ...(process.platform !== "darwin" ? { skip: "macOS Seatbelt only" } : {}), timeout: 60_000 }, async t => {
  // Keep raw non-canonical tmpdir path (on macOS `/var/folders/...` symlinks to `/private/var/folders/...`) to test canonicalization.
  const base = await mkdtemp(join(tmpdir(), "molis-exthost-seatbelt-"));
  const external = await mkdtemp(join(tmpdir(), "molis-exthost-ext-"));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
    await rm(external, { recursive: true, force: true });
  });
  const testHome = join(base, "home");
  const pkgDir = join(testHome, "plugin-packages");
  await mkdir(pkgDir, { recursive: true });
  await writeFile(join(pkgDir, "ok.txt"), "pkg-ok");
  await writeFile(join(testHome, "secret.db"), "top-secret");
  const extFile = join(external, "user-note.txt");
  await writeFile(extFile, "before");

  // 1. local_access: { network: true } must compile and execute under real macOS /usr/bin/sandbox-exec without SBPL syntax error.
  const forwarder = await startNetworkForwarder();
  t.after(() => forwarder.close());
  const netLaunch = await extensionHostLaunch([pkgDir], EXTENSION_HOST_DIRECTORY, { localAccess: { network: true }, home: testHome, forwarderPort: forwarder.port });
  assert.equal(netLaunch.command, "/usr/bin/sandbox-exec");
  const netProfile = netLaunch.args[1]!;
  const netNode = netLaunch.args[2]!;
  const netRun = await execFileAsync("/usr/bin/sandbox-exec", ["-p", netProfile, netNode, "-e", "console.log('net-ok')"], { env: {} });
  assert.equal(netRun.stdout.trim(), "net-ok");

  // 2. local_access: { files: true } with non-canonical `/var/...` root: reads pkgDir, reads/writes external file, denies Home read & write (C-03).
  const filesLaunch = await extensionHostLaunch([pkgDir], EXTENSION_HOST_DIRECTORY, { localAccess: { files: true }, home: testHome });
  assert.equal(filesLaunch.command, "/usr/bin/sandbox-exec");
  const filesProfile = filesLaunch.args[1]!;
  const filesNode = filesLaunch.args[2]!;
  const probeScript = `
    const fs = require("node:fs");
    const out = {};
    out.pkg = fs.readFileSync(${JSON.stringify(join(pkgDir, "ok.txt"))}, "utf8");
    out.extRead = fs.readFileSync(${JSON.stringify(extFile)}, "utf8");
    fs.writeFileSync(${JSON.stringify(extFile)}, "after-write");
    out.extAfter = fs.readFileSync(${JSON.stringify(extFile)}, "utf8");
    try { fs.readFileSync(${JSON.stringify(join(testHome, "secret.db"))}, "utf8"); out.secretRead = "ALLOWED"; }
    catch (e) { out.secretRead = e.code; }
    try { fs.writeFileSync(${JSON.stringify(join(testHome, "secret-write.db"))}, "nope"); out.secretWrite = "ALLOWED"; }
    catch (e) { out.secretWrite = e.code; }
    console.log(JSON.stringify(out));
  `;
  const filesRun = await execFileAsync("/usr/bin/sandbox-exec", ["-p", filesProfile, filesNode, "-e", probeScript], { env: {} });
  const parsed = JSON.parse(filesRun.stdout.trim()) as Record<string, string>;
  assert.equal(parsed.pkg, "pkg-ok", "canonicalized plugin-packages root stays readable");
  assert.equal(parsed.extRead, "before");
  assert.equal(parsed.extAfter, "after-write");
  assert.equal(parsed.secretRead, "EPERM", "C-03: Home directory read denied under local_access.files");
  assert.equal(parsed.secretWrite, "EPERM", "C-03: Home directory write denied under local_access.files");
});

test("SLIM-16 SEC: C-03/C-09/C-10 project-scoped external plugin receives granted local_access.files via recordInstallConsent and reloads to confined ExtensionHost on UPS revocation", { timeout: 120_000 }, async t => {
  const work = await mkdtemp(join(tmpdir(), "molis-exthost-local-access-"));
  const external = await mkdtemp(join(tmpdir(), "molis-exthost-local-ext-"));
  t.after(async () => {
    await rm(work, { recursive: true, force: true });
    await rm(external, { recursive: true, force: true });
  });
  const extFile = join(external, "plugin-out.txt");
  const pluginDir = join(work, "local-files-app");
  const pluginId = "6d36c7a4-4f10-4b22-9f4e-7c54e5d19b02";
  await mkdir(join(pluginDir, "locales"), { recursive: true });
  const manifest = parsePluginManifest({
    plugin_uuid: pluginId,
    name: "Local Files Probe",
    publisher: { publisher_id: "local" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    local_access: { files: true, reason_text: { literal: "Write exported reports to local files" } },
    actions: [{
      capability_id: `${pluginId}.probe`,
      operation: "command",
      action: {
        title: "Probe file access",
        description: "Test writing an external file and reading a Home file.",
        kind: "operation",
        effect: "local_write",
        scope: "project",
        audiences: ["user"],
        permissions: [],
        subject_kinds: [],
        input_schema: {
          type: "object",
          properties: { external_path: { type: "string" }, home_secret_path: { type: "string" } },
          required: ["external_path", "home_secret_path"],
        },
        output_schema: {
          type: "object",
          properties: {
            wrote_external: { type: "boolean" },
            external_error: { type: "string" },
            home_secret_error: { type: "string" },
          },
          required: ["wrote_external"],
        },
      },
    }],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
  });
  await writeFile(join(pluginDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  await writeFile(join(pluginDir, "index.mjs"), `import { readFileSync, writeFileSync } from "node:fs";
import { definePlugin, bindActionHandler } from "@molis-ai/molis-work-plugin-sdk";
import manifest from "./manifest.json" with { type: "json" };

export default definePlugin({
  manifest,
  async start() {
    const probe = manifest.actions[0];
    return {
      actions: [
        bindActionHandler(probe, input => {
          let wrote_external = false;
          let external_error = "";
          try {
            writeFileSync(input.external_path, "written-by-plugin");
            wrote_external = readFileSync(input.external_path, "utf8") === "written-by-plugin";
          } catch (error) {
            external_error = error?.code ?? String(error);
          }
          let home_secret_error = "";
          try {
            readFileSync(input.home_secret_path, "utf8");
            home_secret_error = "ALLOWED";
          } catch (error) {
            home_secret_error = error?.code ?? String(error);
          }
          return { wrote_external, ...(external_error ? { external_error } : {}), ...(home_secret_error ? { home_secret_error } : {}) };
        }),
      ],
    };
  },
});
`);

  const bundle = await packPluginProject(pluginDir, join(work, "local-files-app.bundle.json"));
  const testHome = await openTestHome(t);
  const homeSecret = join(testHome.home, "secret-check.txt");
  await writeFile(homeSecret, "home-secret");
  const project = await testHome.createProject("Local Access Space");
  const person: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    project_id: project.project_id,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    permissions: [...PLUGIN_INSTALL_PERMISSIONS],
    user_action: { source: "management", conversation_ref: "e2e", message_ref: "install-local-files" },
  };
  const client = testHome.host.actionClient(project.reference);
  const preview = await client.invoke(person, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(person, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });

  const probeRef = { capability_id: `${pluginId}.probe`, provider_id: pluginId };
  const granted = await client.invoke(person, probeRef, { external_path: extFile, home_secret_path: homeSecret }) as {
    wrote_external: boolean;
    external_error?: string;
    home_secret_error?: string;
  };
  assert.equal(granted.wrote_external, true, `expected granted local:files to write external file, got: ${JSON.stringify(granted)}`);
  assert.equal(await readFile(extFile, "utf8"), "written-by-plugin");
  assert.notEqual(granted.home_secret_error, "ALLOWED", "C-03: Home files must never be readable even with granted local:files");
  if (process.platform === "darwin") {
    assert.equal(granted.home_secret_error, "EPERM", "C-03: Home files remain EPERM-denied even with granted local:files");
  } else if (process.platform === "linux") {
    assert.equal(granted.home_secret_error, "ENOENT", "C-03: Linux bwrap --tmpfs hides Home files even with granted local:files");
  }

  // Revoke `local:files` via UPS. The next call must load a worker on the confined tier.
  const perms = testHome.host.permissions!.service;
  const grants = (await perms.listGrants(person, {
    scopeKey: permissionScopeKey({ kind: "home" }),
    subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid: pluginId }),
    capabilityPrefix: capability.localFiles,
  })).items;
  assert.ok(grants.length >= 1, "recordInstallConsent stored a lasting local:files grant in UPS");
  for (const grant of grants) {
    await perms.revoke({ principal: { kind: "human", entry: "workbench" }, project_id: null }, grant.grantId);
  }

  const afterRevoke = await client.invoke(person, probeRef, { external_path: join(external, "after-revoke.txt"), home_secret_path: homeSecret }) as {
    wrote_external: boolean;
    external_error?: string;
  };
  assert.equal(afterRevoke.wrote_external, false, `expected revoked plugin to lose external write access, got: ${JSON.stringify(afterRevoke)}`);
  assert.ok(afterRevoke.external_error === "ERR_ACCESS_DENIED" || afterRevoke.external_error === "EPERM", afterRevoke.external_error);
});

test("SEC: a committed local-files withdrawal ends an elevated worker during its stop hook before it can read", async t => {
  const { definition, context, revoke, stopEvidence, signal, resume, hookHasFileLock } = await extensionHostRevocationFixture(t);
  const read = readFromContribution(await definition.start(context));
  assert.equal(await read(), "contents of the local fixture");
  const stopping = Promise.resolve(definition.stop!(context));
  await signal.promise;
  assert.equal(hookHasFileLock(), true);
  await revoke();
  assert.equal(hookHasFileLock(), false, "withdrawal waits for the worker to relinquish its OS file lock");
  resume();
  await stopping;
  await assert.rejects(readFile(stopEvidence, "utf8"), { code: "ENOENT" });
  const next = readFromContribution(await definition.start(context));
  await assert.rejects(async () => next(), { code: "ERR_ACCESS_DENIED" });
});

test("an ordinary stop finishes its hook while its file grant is live", async t => {
  const { definition, context, stopEvidence, signal, resume } = await extensionHostRevocationFixture(t);
  await definition.start(context);
  const stopping = definition.stop!(context);
  await signal.promise;
  resume();
  await stopping;
  assert.equal(await readFile(stopEvidence, "utf8"), "contents of the local fixture");
});

test("SEC: a partition denial replaces inherited OS access before the next worker call", async t => {
  const { definition, context, denyIn } = await extensionHostRevocationFixture(t);
  const read = readFromContribution(await definition.start(context));
  assert.equal(await read(), "contents of the local fixture");
  await denyIn("other-partition");
  assert.equal(await read(), "contents of the local fixture");
  await denyIn("p1");
  await assert.rejects(async () => read(), { code: "ERR_ACCESS_DENIED" });
});

test("P2 homeExtensionHost recovers automatically after the cached network forwarder crashes or closes", { timeout: 60_000 }, async t => {
  const crashHome = await realpath(await mkdtemp(join(tmpdir(), "extension-host-forwarder-crash-")));
  await mkdir(join(crashHome, "plugin-packages"), { recursive: true });
  t.after(async () => {
    await closeHomeExtensionHost(crashHome);
    await rm(crashHome, { recursive: true, force: true });
  });
  const first = await homeExtensionHost(crashHome, { network: true });
  assert.ok(first.forwarder, "network tier starts with a live forwarder");
  const firstPort = first.forwarder.port;
  // Simulate forwarder death/exit
  await (first.forwarder as NetworkForwarder).close();
  // Next acquisition must evict the dead forwarder AND the stale network-tier host, spawning fresh live instances.
  const second = await homeExtensionHost(crashHome, { network: true });
  assert.ok(second.forwarder, "fresh forwarder started after crash");
  assert.notEqual(second.forwarder, first.forwarder, "dead forwarder reference was invalidated");
  assert.notEqual(second, first, "network-tier ExtensionHost bound to dead forwarder was evicted");
  assert.notEqual(second.forwarder.port, firstPort, "recovered forwarder binds a fresh listener");
  const token = await second.forwarder.issue();
  assert.ok(typeof token === "string" && token.length > 0, "recovered forwarder issues working credentials");
  await second.forwarder.revoke(token);
});

test("SEC: refused incoming worker calls never mint lingering platform_ref entries on activation or standalone table", async () => {
  const { restoredPlatformRefusal } = await import("../apps/local-host/dist/extension-host/extension-host.js");
  const { definition, plugin } = await load(`const REF_SYM = Symbol.for("molis.work.platformRefusalRef");
  let kept;
  export default {
    stashHostFn(fn) { kept = fn; },
    callStale() {
      try { kept(); return { code: null, ref: null }; }
      catch (error) { return { code: error.code ?? null, ref: error[REF_SYM] ?? null }; }
    },
    start() {
      try { kept(); return { code: null, ref: null }; }
      catch (error) { return { code: error.code ?? null, ref: error[REF_SYM] ?? null }; }
    },
  };`);
  try {
    definition.stashHostFn(() => "ok");
    // Outside any activation call (#activationCalls === 0): calling a dropped Host function is refused with NO platform_ref.
    const idleRefused = definition.callStale() as { code: string | null; ref: string | null };
    assert.equal(idleRefused.code, "extension_host.call_refused");
    assert.equal(idleRefused.ref, null, "refused call while idle must not mint a platform_ref");
    // Even during an activation call (#activationCalls > 0): a refused incoming call still mints NO platform_ref.
    const activeRefused = definition.start() as { code: string | null; ref: string | null };
    assert.equal(activeRefused.code, "extension_host.call_refused");
    assert.equal(activeRefused.ref, null, "refused call during activation must not mint a platform_ref");
    assert.equal(restoredPlatformRefusal({ code: "extension_host.call_refused", text_key: "common.error.forbidden", platform_ref: "nonexistent" }), undefined);
  } finally {
    await host.unload(plugin);
  }
});
