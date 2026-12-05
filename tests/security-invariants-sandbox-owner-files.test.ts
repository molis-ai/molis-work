import assert from "node:assert/strict";
import { installationGrantsAnswer } from "./fixtures/runtime-grants.js";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HomePluginHost, homeStores, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { codePackageServices, servicesCode, type StartedPackage } from "./fixtures/code-package-services.js";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";

// S-64 for `services.ownerFiles` (PG-017 P2c; X-2a): a code package's own code, in its ExtensionHost worker, reads and writes the files its
// Manifest declares (`owner_files`). The Host gives the plugin its own root, named for its UUID (in a project: <Home>/projects/<project>/
// plugin-files/<plugin_uuid>; on the Home Runtime: <Home>/plugin-files/<plugin_uuid>) and hands the worker the same client the
// Host builds for every plugin, with no location: `rootPath()` is refused. Two gates in series: the Host's client (the Manifest's permissions, the
// grant, the running action and its original caller, a query never writes, every writer call checks again) and the Host's port (a strict relative
// path inside a declared entry, no link, no special node). The installation runs behind the real project platform or the real Home Runtime and its
// real action scope; its action hands the call to the code in the worker, and every value, function and error crosses as for an installed plugin.
// RAC-350 to RAC-359 are this slice's.

type Step = Record<string, unknown> & { op: "mkdir" | "write" | "replace_atomic" | "copy" | "remove" | "set_access" };
type Request = { method: "stat" | "read" | "list" | "rootPath" | "members" | "leak" | "escape" | "use_escaped"; path?: unknown } | { method: "write"; steps: Step[] };
type Outcome = { ok: unknown } | { error: string };

// The plugin's code: one action that does what the test asks with `services.ownerFiles` and answers as data (an error by its code).
const CODE = servicesCode({ files: `
  const files = services.ownerFiles, encoder = new TextEncoder();
  const bytes = step => step.text !== undefined ? encoder.encode(step.text) : step.size !== undefined ? new Uint8Array(step.size).fill(step.fill ?? 0) : step.raw;
  const apply = (writer, step) => {
    switch (step.op) {
      case "mkdir": return writer.mkdir(step.path);
      case "write": return writer.writeFile(step.path, bytes(step), step.mode);
      case "replace_atomic": return writer.replaceFileAtomic(step.path, bytes(step));
      case "copy": return writer.copyFile(step.from, step.to);
      case "remove": return writer.removeTree(step.path);
      case "set_access": return writer.setAccess(step.path, step.access);
    }
    throw new Error("unknown step " + step.op);
  };
  try {
    await services.probe.before();
    switch (input.method) {
      case "stat": return { ok: await files.stat(input.path) };
      case "list": return { ok: await files.list(input.path) };
      case "read": { const read = await files.read(input.path); return { ok: read === null ? null : { text: new TextDecoder().decode(read), byte_length: read.byteLength } }; }
      case "rootPath": return { ok: await files.rootPath() };
      case "members": return { ok: Object.keys(files).sort() };
      case "write": return { ok: await files.write(async writer => { for (const step of input.steps) await apply(writer, step); return "written"; }) };
      case "leak": { let kept; await files.write(writer => { kept = writer; return null; }); await kept.mkdir("documents/late"); return { ok: "leaked" }; }
      case "escape": {
        // A write this action does not wait for, whose callback never settles; what the callback leaves waiting keeps its call's context.
        let begun; const started = new Promise(resolve => { begun = resolve; });
        void files.write(async writer => {
          let release; const later = new Promise(resolve => { release = resolve; });
          escaped = { writer, release, later: later.then(() => writer.mkdir("documents/later")).then(() => "written", error => error?.code ?? String(error)) };
          begun(); await new Promise(() => {});
        });
        await started; return { ok: "escaped" };
      }
      case "use_escaped": {
        escaped.release();
        const direct = await Promise.resolve().then(() => escaped.writer.mkdir("documents/direct")).then(() => "written", error => error?.code ?? String(error));
        return { ok: { later: await escaped.later, direct } };
      }
    }
    return { error: "unknown method" };
  } catch (error) { return { error: typeof error?.code === "string" ? error.code : String(error?.name ?? error) }; }
` }, "let escaped;");

/** An installation of the probe in a project's platform (the folder is the project's) or the Home Runtime (the folder is the Home's). */
/** The platforms opened in a Home another platform made (`partition`): closed by the Home's own platform, before it removes the Home. */
const joinedPlatforms = new Map<string, Array<() => Promise<void>>>();

async function platformFor(t: test.TestContext, home: string, scope: "project" | "home", withoutPrivateCleanup = false, partition?: string) {
  if (scope === "project") {
    // Another project of the same Home, when `partition` names one: its own board, in its own partition.
    const at = partition === undefined ? undefined : join(mkdtempSync(join(home, "project-")), "project.db");
    if (at !== undefined) seedDemoBoard(at, partition);
    let project = ownerFilesProject(home, { withoutPrivateCleanup, ...(at !== undefined ? { file: at, projectId: partition } : {}) });
    if (at !== undefined) {
      // Hooks run in the order they were added, so the Home's platform would remove the Home before this one stops what it runs there.
      joinedPlatforms.set(home, [...joinedPlatforms.get(home) ?? [], () => project.close()]);
    } else {
      // Every platform is closed, each on its own, even when one before it throws; then the Home is removed and the failures are raised, a
      // failure to remove the Home with them rather than in their place.
      t.after(async () => {
        const failures: unknown[] = [];
        try {
          for (const close of [...joinedPlatforms.get(home) ?? [], () => project.close()]) {
            try { await close(); } catch (error) { failures.push(error); }
          }
        } finally {
          joinedPlatforms.delete(home);
          try { rmSync(home, { recursive: true, force: true }); } catch (error) { failures.push(error); }
        }
        if (failures.length === 1) throw failures[0];
        if (failures.length > 1) throw new AggregateError(failures, "closing the Home's platforms failed");
      });
    }
    return { get runtime() { return project.platform.runtime; }, get client() { return project.client; }, projectId: project.projectId as string | null,
      async restart() { const file = project.file, projectId = project.projectId; await project.close(); project = ownerFilesProject(home, { file, projectId, withoutPrivateCleanup }); },
      privateData: (installId: string) => project.privateStorage.snapshotInstallationData(installId),
      setPrivateDataReadOnly: (enabled: boolean) => project.store.db.exec(enabled ? "PRAGMA query_only = ON" : "PRAGMA query_only = OFF"),
      eventCursor: () => project.store.eventCursor(project.projectId),
      base: (pluginUuid: string) => join(realpathSync(home), "projects", project.projectId, "plugin-files", pluginUuid) };
  }
  let actions = new ActionService();
  const open = () => new HomePluginHost({ home, actorId: LOCAL_PERSON_ACTOR_ID, servicePermits: installationGrantsAnswer, registry: actions, client: actions, entries: [] });
  let host = open(), runtime = (await host.ready()).runtime;
  t.after(async () => { try { await host.close(); } finally { rmSync(home, { recursive: true, force: true }); } });
  return { get runtime() { return runtime; }, get client() { return actions; }, projectId: null as string | null,
    async restart() { await host.close(); actions = new ActionService(); host = open(); runtime = (await host.ready()).runtime; },
    privateData(installId: string) {
      const db = new DatabaseSync(join(home, "plugin-runtime", "plugin-runtime.db"));
      try { return new SqlitePluginPrivateStorage(db).snapshotInstallationData(installId); } finally { db.close(); }
    },
    // The Home Runtime has no event bus or domain journal (home-plugins.ts); failed installs are observed through its record and action registration.
    eventCursor: undefined,
    base: (pluginUuid: string) => join(realpathSync(home), "plugin-files", pluginUuid) };
}

interface CallSettings {
  action?: ActionDefinition<Record<string, never>, unknown>;
  /** Run by the plugin's code, inside its action, right before it uses the files. */
  before?: () => unknown;
  /** The original caller's cancellation and final authority check, as a gateway gives them. */
  signal?: AbortSignal;
  assertAuthority?: () => void;
}

/** `home` and `partition` put the installation in another project of an existing Home; `publisher` makes its package another publisher's. */
async function rig(t: test.TestContext, options: { name?: string; granted?: string[]; scope?: "project" | "home"; withoutPrivateCleanup?: boolean;
  home?: string; partition?: string; publisher?: { publisher_id: string; signature: string } } = {}) {
  const home = options.home ?? mkdtempSync(join(tmpdir(), "sandbox-owner-files-")), scope = options.scope ?? "project";
  const probe = ownerFilesProbe(options.name ?? "sbxfiles", scope);
  probe.sandboxed();
  if (options.publisher) probe.definition.manifest = { ...probe.definition.manifest, publisher: options.publisher };
  const project = await platformFor(t, home, scope, options.withoutPrivateCleanup, options.partition);
  const runtime = project.runtime, install = runtime.install({ definition: probe.definition, deployment: "local", grants: options.granted ?? probe.permissions }).install;
  await runtime.start(install.install_id);
  const root = project.base(install.plugin_id);
  // The installation's code runs in the ExtensionHost with the very client the Runtime gave this installation (`pluginOwnerFilesFor`, no
  // location); a new installation generation gets a new client, so its code is started again with that one.
  const packages = await codePackageServices(t), hooks: { before: () => unknown } = { before: () => {} };
  let started: StartedPackage | undefined, startedFor: PluginStartContext | undefined;
  const code = async () => {
    const context = probe.contexts.at(-1) ?? assert.fail("the installation never started");
    if (context !== startedFor) {
      started?.unload();
      started = await packages.start(CODE, { ownerFiles: context.services?.ownerFiles ?? assert.fail("no owner files service"),
        probe: { before: async () => { await hooks.before(); } } }, { install_id: install.install_id });
      startedFor = context;
    }
    return started!;
  };
  /** One request, run by the plugin's code inside the real action `action` of the installation (so the Host's client sees a real scope). */
  async function call(request: Request, settings: CallSettings = {}): Promise<Outcome> {
    const action = settings.action ?? (["write", "leak", "escape", "use_escaped"].includes(request.method) ? probe.writeAction : probe.readAction);
    const worker = await code();
    let outcome: Outcome = { error: "never ran" };
    const run = async () => { outcome = await worker.call("files", request, { outside: true }) as Outcome; return null; };
    probe.behavior.read = run; probe.behavior.write = run;
    hooks.before = settings.before ?? (() => {});
    try {
      await project.client.invoke({ ...probe.caller(project.projectId), ...(settings.signal ? { signal: settings.signal } : {}),
        ...(settings.assertAuthority ? { assert_authority_current: settings.assertAuthority } : {}) }, action, {});
    } finally { hooks.before = () => {}; }
    return outcome;
  }
  const ok = async (request: Request, settings: CallSettings = {}) => {
    const result = await call(request, settings);
    assert.ok("ok" in result, `${JSON.stringify(request).slice(0, 120)} was refused: ${JSON.stringify(result)}`);
    return result.ok;
  };
  const refused = async (what: string, expected: string, request: Request, settings: CallSettings = {}) => {
    assert.deepEqual(await call(request, settings), { error: expected }, what);
  };
  const tree = (dir = root): string[] => !existsSync(dir) ? [] : readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? [`${entry.name}/`, ...tree(join(dir, entry.name)).map(item => `${entry.name}/${item}`)] : [entry.name]).sort();
  return { home, probe, project, install, root, call, ok, refused, tree, scope };
}

const write = (...steps: Step[]): Request => ({ method: "write", steps });
const read = (method: "stat" | "read" | "list", path: unknown): Request => ({ method, path });

test("S-64 RAC-350 a code package writes, reads, lists, copies and removes its own declared files, in its installation's folder of the project and nowhere else", { timeout: 60_000 }, async t => {
  const r = await rig(t);
  assert.equal(r.project.runtime.get(r.install.install_id).state, "running");
  assert.equal(await r.ok(write(
    { op: "mkdir", path: "documents/sub" },
    { op: "write", path: "documents/sub/a.txt", text: "中文 a", mode: "create" },
    { op: "replace_atomic", path: "catalog.json", text: "{\"n\":1}" },
    { op: "copy", from: "documents/sub/a.txt", to: "documents/b.txt" },
    { op: "set_access", path: "documents/b.txt", access: "readonly" },
  )), "written");
  assert.equal(readFileSync(join(r.root, "documents/sub/a.txt"), "utf8"), "中文 a");
  assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "{\"n\":1}");
  assert.deepEqual(r.tree(), ["catalog.json", "documents/", "documents/b.txt", "documents/sub/", "documents/sub/a.txt"]);
  assert.deepEqual(await r.ok(read("stat", "documents/sub/a.txt")), { kind: "file", byte_length: Buffer.byteLength("中文 a") });
  assert.deepEqual(await r.ok(read("stat", "documents")), { kind: "directory" });
  assert.equal(await r.ok(read("stat", "documents/none.txt")), null);
  assert.deepEqual(await r.ok(read("list", "documents")), [{ name: "b.txt", kind: "file" }, { name: "sub", kind: "directory" }]);
  assert.deepEqual(await r.ok(read("read", "catalog.json")), { text: "{\"n\":1}", byte_length: 7 });
  assert.equal(await r.ok(read("read", "documents/none.txt")), null);
  await r.ok(write({ op: "remove", path: "documents/sub" }));
  assert.deepEqual(r.tree(), ["catalog.json", "documents/", "documents/b.txt"]);
  // The root is this plugin's in this project: the Home's own plugin folder holds nothing of it.
  assert.equal(existsSync(join(r.home, "plugin-files")), false);
});

test("S-64 RAC-351 the Host's client decides: a query only reads, an action needs the permission, and a stopped installation writes nothing more", { timeout: 60_000 }, async t => {
  const r = await rig(t), steps = write({ op: "mkdir", path: "documents/x" });
  // A query action cannot write, even one that declares the write permission; an action that did not declare a permission cannot use it.
  await r.refused("a query action", "actions.forbidden", steps, { action: r.probe.queryWrite });
  await r.refused("an action without the write permission", "actions.forbidden", steps, { action: r.probe.undeclared });
  for (const method of ["stat", "read", "list"] as const) {
    await r.refused(`${method} from an action without the read permission`, "actions.forbidden", read(method, "documents"), { action: r.probe.queryWrite });
  }
  assert.deepEqual(r.tree(), []);
  // Stopping the installation while its action runs, before the plugin's code writes: the write is refused and writes nothing.
  await r.ok(write({ op: "mkdir", path: "documents/first" }));
  const stopping: Promise<unknown>[] = [];
  await r.refused("stopped", "actions.forbidden", write({ op: "mkdir", path: "documents/second" }),
    { before: async () => { stopping.push(r.project.runtime.stop(r.install.install_id)); await new Promise(resolve => setTimeout(resolve, 100)); } });
  await Promise.all(stopping);
  assert.deepEqual(r.tree(), ["documents/", "documents/first/"]);
});

test("S-64 RAC-352 a request of the wrong shape is refused at the Host's port and writes nothing", { timeout: 60_000 }, async t => {
  const r = await rig(t), INVALID = "host.owner_file_invalid";
  const bad: Array<[string, Request]> = [
    ["a path that is not a string", read("list", 7)], ["no path", read("stat", undefined)], ["an empty path", read("stat", "")],
    ["a nul in a path", read("stat", "documents/a\u0000b")], ["a backslash in a path", read("read", "documents\\a")],
    ["a folder read as a file", read("read", "documents")],
    ["a mode that is not create or replace", write({ op: "write", path: "documents/a.txt", text: "x", mode: "append" })],
    ["an access that is not readonly or readwrite", write({ op: "set_access", path: "documents", access: "777" })],
    ["bytes that are not bytes", write({ op: "replace_atomic", path: "catalog.json", raw: [1, 2] })],
    ["bytes that are text", write({ op: "write", path: "documents/a.txt", raw: "not bytes", mode: "create" })],
  ];
  for (const [what, request] of bad) await r.refused(what, INVALID, request);
  assert.deepEqual(r.tree(), []);
});

test("S-64 RAC-353 the Host's port refuses a path outside the declared entries, a link, a special node and a hard link; nothing outside the root is touched", { timeout: 90_000 }, async t => {
  const r = await rig(t);
  mkdirSync(join(r.root, "documents"), { recursive: true });
  const outside = join(r.home, "outside.txt");
  writeFileSync(outside, "secret");
  symlinkSync(outside, join(r.root, "documents", "link-to-file"));
  symlinkSync(r.home, join(r.root, "documents", "link-to-dir"));
  symlinkSync(outside, join(r.root, "catalog.json"));
  linkSync(outside, join(r.root, "documents", "hard"));
  execFileSync("mkfifo", [join(r.root, "documents", "pipe")]);
  const before = r.tree();
  // The Host's port names what it refused: a path that is not a strict relative path inside a declared entry, or a node that is not a plain file or directory.
  const INVALID = "host.owner_file_invalid", UNSAFE = "host.owner_file_unsafe";
  const reads: Array<[string, string]> = [["../outside.txt", INVALID], ["/etc/hosts", INVALID], ["documents/../../outside.txt", INVALID], ["documents//a", INVALID], ["documents/./a", INVALID],
    ["documents\\a", INVALID], ["C:/x", INVALID], ["undeclared/x", INVALID], ["catalog.json/child", INVALID], ["catalog.json", UNSAFE], ["documents/link-to-file", UNSAFE],
    ["documents/link-to-dir/outside.txt", UNSAFE], ["documents/hard", UNSAFE], ["documents/pipe", UNSAFE]];
  for (const [path, expected] of reads) {
    for (const method of ["stat", "read"] as const) await r.refused(`${method} ${path}`, expected, read(method, path));
  }
  await r.refused("list a file entry as a folder", INVALID, read("list", "catalog.json"));
  await r.refused("list outside", INVALID, read("list", ".."));
  const writes: Array<[Step, string]> = [[{ op: "mkdir", path: "../escape" }, INVALID], [{ op: "mkdir", path: "/tmp/escape" }, INVALID], [{ op: "mkdir", path: "undeclared" }, INVALID],
    [{ op: "mkdir", path: "catalog.json" }, INVALID], [{ op: "write", path: "catalog.json/x", text: "x", mode: "create" }, INVALID],
    [{ op: "write", path: "documents/link-to-file", text: "overwritten", mode: "replace" }, UNSAFE], [{ op: "write", path: "documents/link-to-dir/new.txt", text: "new", mode: "create" }, UNSAFE],
    [{ op: "replace_atomic", path: "catalog.json", text: "overwritten" }, UNSAFE], [{ op: "write", path: "documents/hard", text: "overwritten", mode: "replace" }, UNSAFE],
    [{ op: "write", path: "documents/pipe", text: "x", mode: "replace" }, UNSAFE], [{ op: "copy", from: "documents/link-to-file", to: "documents/copied.txt" }, UNSAFE],
    [{ op: "copy", from: "../outside.txt", to: "documents/copied.txt" }, INVALID], [{ op: "remove", path: "../outside.txt" }, INVALID], [{ op: "remove", path: "documents" }, INVALID],
    [{ op: "set_access", path: "documents/link-to-file", access: "readwrite" }, UNSAFE]];
  for (const [step, expected] of writes) await r.refused(`write ${JSON.stringify(step).slice(0, 90)}`, expected, write(step));
  assert.equal(readFileSync(outside, "utf8"), "secret", "a file outside the root is neither read nor changed");
  assert.equal(existsSync(join(r.home, "escape")), false);
  assert.equal(existsSync("/tmp/escape"), false);
  assert.deepEqual(r.tree(), before, "the root holds exactly what the test put there");
});

test("S-64 RAC-354 the plugin's code gets no location: rootPath() is refused, and no answer carries the Home's path", { timeout: 60_000 }, async t => {
  const r = await rig(t);
  assert.deepEqual(await r.ok({ method: "members" }), ["list", "read", "rootPath", "stat", "write"], "the client is the Host's own, the same for every plugin");
  const location = await r.call({ method: "rootPath" });
  assert.deepEqual(location, { error: "actions.unavailable" }, "a code package is not told where its files are");
  await r.ok(write({ op: "write", path: "documents/a.txt", text: "a", mode: "create" }));
  const answers = JSON.stringify([location, await r.ok(read("stat", "documents/a.txt")), await r.ok(read("list", "documents")), await r.ok(read("read", "documents/a.txt")),
    await r.call(read("read", "../outside.txt")), await r.call(read("read", "documents/missing/../x"))]);
  for (const part of [r.home, realpathSync(r.home), r.root, "plugin-files", r.install.plugin_id]) assert.equal(answers.includes(part), false, `no answer names ${part}`);
});

test("S-64 RAC-355 a call that is cancelled, or that the person's invocation no longer allows, writes nothing from that point on", { timeout: 90_000 }, async t => {
  const r = await rig(t), steps = write({ op: "mkdir", path: "documents/a" }, { op: "mkdir", path: "documents/b" });
  const clear = () => rmSync(join(r.root, "documents"), { recursive: true, force: true });
  // Cancelled inside the action, before the plugin's code writes.
  const cancelled = new AbortController();
  await r.refused("the call is cancelled before the write", "AbortError", steps, { signal: cancelled.signal, before: () => cancelled.abort() });
  assert.deepEqual(r.tree(), []);
  // Every check of the write asks the original caller's final authority: count them for a write that goes through.
  let armed = false, checks = 0;
  await r.ok(steps, { before: () => { armed = true; }, assertAuthority: () => { if (armed) checks += 1; } });
  assert.deepEqual(r.tree(), ["documents/", "documents/a/", "documents/b/"]);
  assert.ok(checks >= 5, `the write asks before the effect, before the writer and before each step (${checks})`);
  // Revoked at any of them: nothing from that check on is written. The last check is the second step's: the first step is already written.
  for (let refuseAt = 1; refuseAt <= checks; refuseAt++) {
    clear();
    let seen = 0;
    armed = false;
    await r.refused(`revoked at check ${refuseAt}`, "actions.forbidden", steps, { before: () => { armed = true; },
      assertAuthority: () => { if (armed && ++seen >= refuseAt) throw new ActionError("actions.forbidden", "revoked"); } });
    assert.deepEqual(r.tree(), refuseAt === checks ? ["documents/", "documents/a/"] : [], `revoked at check ${refuseAt}`);
  }
  // Cancelled while the writer is open, after the first step: the second step writes nothing. The cancel comes at the first check that
  // finds the first step written, so it does not depend on whether a check reads the signal before or after the caller's authority.
  clear();
  const midway = new AbortController();
  armed = false;
  await r.refused("cancelled after the first step", "AbortError", steps, { signal: midway.signal, before: () => { armed = true; },
    assertAuthority: () => { if (armed && existsSync(join(r.root, "documents", "a"))) midway.abort(); } });
  assert.deepEqual(r.tree(), ["documents/", "documents/a/"]);
  // A writer kept past its callback is refused: it ends when the callback settles, and the ExtensionHost no longer holds its functions.
  clear();
  await r.refused("a writer used after its callback", "extension_host.call_refused", { method: "leak" });
  assert.deepEqual(r.tree(), []);
  // A callback that never settles, from a write its action did not wait for: the writer's functions stay held, but the action is over. What the
  // callback left waiting runs in that call's Host context, and the original caller's own check refuses it (actions.expired); a later action
  // is not that writer's call (actions.forbidden). Nothing is written.
  assert.equal(await r.ok({ method: "escape" }), "escaped");
  assert.deepEqual(await r.ok({ method: "use_escaped" }), { later: "actions.expired", direct: "actions.forbidden" });
  assert.deepEqual(r.tree(), []);
});

test("S-64 RAC-356 each installation has its own folder, and a platform with no Home refuses the declaration", { timeout: 90_000 }, async t => {
  const a = await rig(t, { name: "sbxa" }), b = await rig(t, { name: "sbxb" });
  await a.ok(write({ op: "replace_atomic", path: "catalog.json", text: "a's" }));
  assert.equal(await b.ok(read("read", "catalog.json")), null);
  assert.notEqual(a.root, b.root);
  assert.equal(existsSync(join(b.root, "catalog.json")), false);
  // A platform with no Home has nowhere to put the folder: the installation stops before its code starts, with the declaration's own code.
  const home = mkdtempSync(join(tmpdir(), "sandbox-owner-files-nohome-")), probe = ownerFilesProbe("sbxnohome", "project");
  probe.sandboxed();
  const project = ownerFilesProject(home, { withoutHome: true });
  t.after(async () => { await project.close(); rmSync(home, { recursive: true, force: true }); });
  const { install } = project.platform.runtime.install({ definition: probe.definition, deployment: "local", grants: probe.permissions });
  await assert.rejects(project.platform.runtime.start(install.install_id), { code: "plugin.executor_failed" });
  assert.equal(project.platform.runtime.get(install.install_id).last_error_code, pluginErrors.declaration_invalid("x").code);
  assert.equal(probe.contexts.length, 0, "its code never ran");
});

test("S-64 RAC-357 an uninstall that keeps no data removes that installation's folder and nothing else; one that keeps it leaves the folder to the same installation, which a reinstall finds", { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: "sbxa" }), other = ownerFilesProbe("sbxb", "project"), runtime = r.project.runtime;
  other.sandboxed();
  const beside = runtime.install({ definition: other.definition, deployment: "local", grants: other.permissions }).install;
  await runtime.start(beside.install_id);
  const besideRoot = join(realpathSync(r.home), "projects", r.project.projectId!, "plugin-files", beside.plugin_id);
  // Its folder is made by its first write; this one is planted beside it.
  mkdirSync(besideRoot, { mode: 0o700 }); writeFileSync(join(besideRoot, "marker.txt"), "another installation's");
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "kept" }));
  // Keeping the data keeps the folder, and the same installation id, which a reinstall reuses, finds it.
  await runtime.uninstall(r.install.install_id, { retain_private_data: true });
  assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "kept");
  const again = runtime.install({ definition: r.probe.definition, deployment: "local", grants: r.probe.permissions }).install;
  assert.equal(again.install_id, r.install.install_id);
  await runtime.start(again.install_id);
  assert.deepEqual(await r.ok(read("read", "catalog.json")), { text: "kept", byte_length: 4 });
  // An uninstall that keeps nothing takes the installation's folder with the rest of its data, and no other installation's.
  await runtime.uninstall(r.install.install_id, { retain_private_data: false });
  assert.equal(existsSync(r.root), false, "the plugin's folder is gone with its files");
  assert.equal(readFileSync(join(besideRoot, "marker.txt"), "utf8"), "another installation's");
  // A reinstall starts with nothing.
  runtime.install({ definition: r.probe.definition, deployment: "local", grants: r.probe.permissions });
  await runtime.start(r.install.install_id);
  assert.deepEqual(r.tree(), []);
  assert.equal(await r.ok(read("read", "catalog.json")), null);
  // The person's word at a reinstall that drops the data an uninstall kept drops the folder too, before the new code runs.
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "to drop" }));
  await runtime.uninstall(r.install.install_id, { retain_private_data: true });
  assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "to drop");
  runtime.install({ definition: r.probe.definition, deployment: "local", grants: r.probe.permissions, discard_kept_data: true });
  assert.equal(existsSync(r.root), false, "gone as the install is confirmed, before anything starts");
  await runtime.start(r.install.install_id);
  assert.deepEqual(r.tree(), []);
  assert.equal(readFileSync(join(besideRoot, "marker.txt"), "utf8"), "another installation's");
});

// One installation is enabled in several partitions, and its folder is in each partition it wrote in (and in the Home, on the Home Runtime): the
// installation owns them all. An uninstall from one partition that keeps nothing removes every one of them, and only then is the installation no
// longer their owner, so another publisher's package under the UUID that declares files, in another partition, finds none of what it wrote.
test("S-64 RAC-357 an uninstall that keeps nothing removes the plugin's folder in every partition on disk and in the Home, so another publisher's package that declares files, in another partition, reads none of it", { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: "everyroot" }), elsewhere = "everyroot-other-project", home = realpathSync(r.home);
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "first partition's" }));
  // What the same installation wrote while enabled in another project, and on the Home Runtime.
  const roots = [join(home, "projects", elsewhere, "plugin-files", r.install.plugin_id), join(home, "plugin-files", r.install.plugin_id)];
  for (const root of roots) { mkdirSync(root, { recursive: true, mode: 0o700 }); writeFileSync(join(root, "catalog.json"), "another partition's"); }
  // A partition whose folders resolve outside the Home is refused: the installation stays their owner, for a retry, and what it points at is untouched.
  const outside = mkdtempSync(join(tmpdir(), "owner-files-every-root-outside-")), linked = join(home, "projects", "everyroot-linked-project");
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, r.install.plugin_id));
  writeFileSync(join(outside, r.install.plugin_id, "keep.txt"), "not the plugin's");
  mkdirSync(linked);
  symlinkSync(outside, join(linked, "plugin-files"));
  await assert.rejects(r.project.runtime.uninstall(r.install.install_id, { retain_private_data: false }), { code: pluginErrors.declaration_invalid("x").code });
  assert.equal(r.project.runtime.get(r.install.install_id).holds_owner_files, true, "a folder still there keeps the installation its owner");
  assert.equal(readFileSync(join(outside, r.install.plugin_id, "keep.txt"), "utf8"), "not the plugin's");
  rmSync(linked, { recursive: true });
  await r.project.runtime.uninstall(r.install.install_id, { retain_private_data: false });
  assert.equal(readFileSync(join(outside, r.install.plugin_id, "keep.txt"), "utf8"), "not the plugin's");
  for (const root of [r.root, ...roots]) assert.equal(existsSync(root), false, `${root} is gone with the rest of the plugin's data`);
  assert.equal(r.project.runtime.get(r.install.install_id).holds_owner_files, undefined, "with every folder gone, the installation owns none");
  const other = await rig(t, { name: "everyroot", home: r.home, partition: elsewhere, publisher: { publisher_id: "other-publisher", signature: "owner-files-other-publisher" } });
  assert.equal(other.root, roots[0]);
  assert.equal(await other.ok(read("read", "catalog.json")), null, "another publisher's package reads nothing the first one wrote");
  assert.deepEqual(other.tree(), []);
});

test("S-64 RAC-357 the cleanup never follows a link out of the Home: a folder that resolves elsewhere is refused and what it points at is untouched", { timeout: 60_000 }, async t => {
  const r = await rig(t), outside = mkdtempSync(join(tmpdir(), "sandbox-owner-files-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  const holder = join(realpathSync(r.home), "projects", r.project.projectId!, "plugin-files");
  mkdirSync(join(outside, r.install.plugin_id));
  writeFileSync(join(outside, r.install.plugin_id, "keep.txt"), "not the plugin's");
  await r.project.runtime.stop(r.install.install_id);
  rmSync(holder, { recursive: true, force: true });
  symlinkSync(outside, holder);
  await assert.rejects(r.project.runtime.uninstall(r.install.install_id, { retain_private_data: false }), { code: pluginErrors.declaration_invalid("x").code });
  assert.equal(readFileSync(join(outside, r.install.plugin_id, "keep.txt"), "utf8"), "not the plugin's");
});

for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: a refused owner-files cleanup releases definitions while preserving the error, uninstall record and retry`, { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: "uninstallfault", scope }), runtime = r.project.runtime;
  const other = ownerFilesProbe("uninstallother", scope);
  let stops = 0;
  r.probe.behavior.stop = () => { stops += 1; };
  other.sandboxed();
  // The peer is another plugin: a folder is named for its plugin's UUID, and a Home holds one installation per UUID (S-75).
  const peers = [
    { ...other.definition, manifest: { ...other.definition.manifest, publisher: r.probe.definition.manifest.publisher } },
  ].map(definition => {
    const record = runtime.install({ definition, deployment: "local", grants: definition.manifest.permissions.map(p => p.permission) }).install;
    const base = r.project.base(record.plugin_id);
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, "marker.txt"), record.install_id);
    return { definition, record };
  });
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "owned data" }));
  await runtime.stop(r.install.install_id);
  const holder = dirname(r.root), backup = holder + "-before-link";
  const outside = mkdtempSync(join(tmpdir(), "uninstall-owner-files-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, r.install.plugin_id));
  const external = join(outside, r.install.plugin_id, "keep.txt");
  writeFileSync(external, "outside must survive");
  renameSync(holder, backup);
  symlinkSync(outside, holder);
  const refused = (error: unknown) => error instanceof ActionError && error.code === pluginErrors.declaration_invalid("x").code;
  await assert.rejects(runtime.uninstall(r.install.install_id, { retain_private_data: false }), refused);
  const saved = runtime.get(r.install.install_id);
  assert.equal(saved.state, "uninstalled");
  assert.equal(saved.retain_private_data, false);
  // The folder is still there, so the installation is still its owner: another publisher's package that declares files is refused, writing nothing.
  assert.equal(saved.holds_owner_files, true);
  const lookalike = { ...r.probe.definition, manifest: { ...r.probe.definition.manifest, publisher: { publisher_id: "other-publisher", signature: "owner-files-other-publisher" } } };
  const records = runtime.list();
  assert.throws(() => runtime.install({ definition: lookalike, deployment: "local", grants: r.probe.permissions }), { code: pluginErrors.definition_conflict("x").code, message: /还没清理完/u });
  assert.deepEqual(runtime.list(), records, "the refusal writes no install record");
  // Once a retry removed the folder the installation is no longer its owner (S-64): that one field goes, and nothing else of the row changes.
  const { holds_owner_files: _owner, ...released } = saved;
  assert.equal(runtime.contribution(r.install.install_id), null);
  assert.equal(stops, 1);
  // A different same-version object cannot replace a still-cached definition. This public call proves the old one was released.
  assert.doesNotThrow(() => runtime.register({ ...r.probe.definition }), "a rejected real cleanup must still release this installation's code");
  const assertPeers = (parent: string) => {
    for (const peer of peers) {
      assert.deepEqual(runtime.get(peer.record.install_id), peer.record);
      assert.throws(() => runtime.register({ ...peer.definition }), { code: pluginErrors.definition_conflict("x").code });
      assert.equal(readFileSync(join(parent, peer.record.plugin_id, "marker.txt"), "utf8"), peer.record.install_id);
    }
  };
  assertPeers(backup);
  assert.equal(readFileSync(external, "utf8"), "outside must survive");
  assert.equal(readFileSync(join(backup, r.install.plugin_id, "catalog.json"), "utf8"), "owned data");
  // An unsuccessful replay also clears a definition registered while the installation remained uninstalled.
  await assert.rejects(runtime.uninstall(r.install.install_id, { retain_private_data: true }), refused);
  assert.deepEqual(runtime.get(r.install.install_id), saved);
  assert.doesNotThrow(() => runtime.register({ ...r.probe.definition }));
  assertPeers(backup);
  rmSync(holder);
  renameSync(backup, holder);
  const retried = await runtime.uninstall(r.install.install_id, { retain_private_data: true });
  assert.equal(retried.replayed, true);
  assert.deepEqual(retried.install, released, "the original generation, timestamps and data choice survive cleanup retries");
  assert.equal(retried.install.holds_owner_files, undefined, "with the folder gone, the installation is no longer its owner");
  assert.equal(existsSync(r.root), false, "retry really removes the restored plugin folder");
  assertPeers(holder);
  assert.equal(readFileSync(external, "utf8"), "outside must survive");
  assert.deepEqual((await runtime.uninstall(r.install.install_id)).install, released);
  assert.equal(stops, 1, "cleanup retries do not stop the old code again");
  assert.equal(r.probe.contexts.length, 1, "cleanup retries do not restart code");
  assert.doesNotThrow(() => runtime.register({ ...r.probe.definition }));
});

// The folder is named for the UUID alone, so the publisher is what keeps one plugin's files from a lookalike: another publisher's package under
// the same UUID gets no install record while the first is installed or kept its data at uninstall, so it never gets a client for the folder.
for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: another publisher's package with the same UUID never gets the files the first publisher's installation wrote or kept`, { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: "otherpublisher", scope }), runtime = r.project.runtime;
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "first publisher's data" }));
  const lookalike = { ...r.probe.definition, manifest: { ...r.probe.definition.manifest, publisher: { publisher_id: "other-publisher", signature: "owner-files-other-publisher" } } };
  const installLookalike = () => runtime.install({ definition: lookalike, deployment: "local", grants: r.probe.permissions, retain_private_data: true });
  const installed = runtime.list();
  assert.throws(installLookalike, { code: pluginErrors.definition_conflict("x").code, message: /另一个发布者装上了/u });
  assert.deepEqual(runtime.list(), installed, "the refusal writes no install record");
  await runtime.uninstall(r.install.install_id, { retain_private_data: true });
  const kept = runtime.list();
  assert.throws(installLookalike, { code: pluginErrors.definition_conflict("x").code, message: /卸载时保留的数据/u });
  assert.deepEqual(runtime.list(), kept, "the refusal writes no install record");
  assert.equal(r.probe.contexts.length, 1, "no code was started for the lookalike");
  assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "first publisher's data", "the kept files are as the first publisher left them");
});

// Another publisher's package under the UUID that declares no files may run beside the first, as a second installation, but never comes to hold
// the folder: a version of it that starts declaring a store is refused while the first is installed or kept its data, and an uninstall of it
// that keeps nothing leaves the folder alone, both while this Runtime holds its Manifest and when it no longer does (after a restart, at the
// reinstall that clears what that uninstall left).
for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: another publisher's package that declares no files is refused a version that declares them, and an uninstall of it that keeps nothing leaves the first publisher's files`, { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: "nofilespeer", scope });
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "first publisher's data" }));
  const publisher = { publisher_id: "other-publisher", signature: "owner-files-other-publisher" }, bare = r.probe.withoutFiles();
  const lookalike = { ...bare, manifest: { ...bare.manifest, publisher } };
  const next = ownerFilesProbe("nofilespeer", scope, "1.1.0");
  next.sandboxed();
  const withFiles = { ...next.definition, manifest: { ...next.definition.manifest, publisher } };
  const installLookalike = () => r.project.runtime.install({ definition: { ...lookalike }, deployment: "local", grants: r.probe.permissions }).install;
  const kept = (when: string) => assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "first publisher's data", `the first publisher's files are as it left them ${when}`);
  const peer = installLookalike();
  assert.notEqual(peer.install_id, r.install.install_id, "two signatures, two installations");
  const upgradeRefused = async (message: RegExp) => {
    const records = r.project.runtime.list();
    await assert.rejects(r.project.runtime.upgrade({ install_id: peer.install_id, definition: withFiles, grants: next.permissions }), { code: pluginErrors.definition_conflict("x").code, message });
    assert.deepEqual(r.project.runtime.list(), records, "the refused version change writes nothing");
  };
  await upgradeRefused(/另一个发布者装上了/u);
  await r.project.runtime.uninstall(r.install.install_id, { retain_private_data: true });
  await upgradeRefused(/卸载时保留的数据/u);
  assert.equal(r.project.runtime.get(peer.install_id).version, "1.0.0");
  // Its own Manifest, which this Runtime holds, declares no files: the folder is not its.
  await r.project.runtime.uninstall(peer.install_id, { retain_private_data: false });
  kept("after an uninstall of the other package that keeps nothing");
  // A new Host no longer holds that Manifest; the reinstall clears what the uninstall left, and the folder stays while the first publisher's kept data is there.
  await r.project.restart();
  assert.equal(installLookalike().install_id, peer.install_id);
  kept("after a reinstall that clears the other package's earlier installation");
  await r.project.runtime.uninstall(peer.install_id, { retain_private_data: false });
  // The first publisher's reinstall finds them.
  const again = r.project.runtime.install({ definition: r.probe.definition, deployment: "local", grants: r.probe.permissions }).install;
  assert.equal(again.install_id, r.install.install_id);
  await r.project.runtime.start(again.install_id);
  assert.deepEqual(await r.ok(read("read", "catalog.json")), { text: "first publisher's data", byte_length: 22 });
});

// A version change checks the UUID's stores before it stops the running version and checks its data, and those wait: another publisher's package
// that declares files may be installed meanwhile and become the folder's owner. The change checks again, with no wait, before it writes its row,
// so it is refused and the folder never has two owners.
for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: a version that starts declaring files is refused when, while it waited for the running version to stop, another publisher's package that declares them was installed`, { timeout: 90_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), "sandbox-owner-files-race-")), project = await platformFor(t, home, scope), runtime = project.runtime;
  const owner = ownerFilesProbe("racer", scope), next = ownerFilesProbe("racer", scope, "1.1.0");
  owner.sandboxed(); next.sandboxed();
  const publisher = { publisher_id: "other-publisher", signature: "owner-files-other-publisher" }, bare = owner.withoutFiles();
  const peer = runtime.install({ definition: { ...bare, manifest: { ...bare.manifest, publisher } }, deployment: "local", grants: owner.permissions }).install;
  await runtime.start(peer.install_id);
  // The running version's stop waits until the test lets it go.
  let stopping!: () => void, release!: () => void;
  const stopStarted = new Promise<void>(resolve => { stopping = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  owner.behavior.stop = async () => { stopping(); await held; };
  const upgrade = runtime.upgrade({ install_id: peer.install_id, definition: { ...next.definition, manifest: { ...next.definition.manifest, publisher } }, grants: next.permissions });
  await stopStarted;
  owner.behavior.stop = () => {};
  const first = runtime.install({ definition: owner.definition, deployment: "local", grants: owner.permissions }).install;
  assert.equal(runtime.get(first.install_id).holds_owner_files, true, "with no owner yet, the package that declares files becomes it");
  release();
  await assert.rejects(upgrade, { code: pluginErrors.definition_conflict("x").code, message: /另一个发布者装上了/u });
  const after = runtime.get(peer.install_id);
  assert.equal(after.version, "1.0.0", "the refused version change wrote no row");
  assert.equal(after.holds_owner_files, undefined, "and never became the folder's owner");
  assert.equal(runtime.get(first.install_id).holds_owner_files, true);
});

// The folder is the plugin's, not one version's: a later version of the same plugin that no longer declares files still takes what an earlier
// version wrote when it is uninstalled keeping nothing, so a reinstall that declares files again reads none of it.
for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: an uninstall that keeps nothing, of a version that stopped declaring files, still removes the files an earlier version wrote`, { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: "droppedfiles", scope });
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "earlier version's data" }));
  const next = ownerFilesProbe("droppedfiles", scope, "1.1.0");
  next.sandboxed();
  await r.project.runtime.upgrade({ install_id: r.install.install_id, definition: next.withoutFiles(), grants: next.permissions });
  assert.equal(r.project.runtime.get(r.install.install_id).version, "1.1.0");
  assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "earlier version's data", "the upgrade leaves the folder");
  await r.project.runtime.uninstall(r.install.install_id, { retain_private_data: false });
  assert.equal(existsSync(r.root), false, "the folder goes with the rest of the plugin's data");
  const again = r.project.runtime.install({ definition: r.probe.definition, deployment: "local", grants: r.probe.permissions }).install;
  await r.project.runtime.start(again.install_id);
  assert.equal(await r.ok(read("read", "catalog.json")), null);
});

// Beside another publisher's package under the UUID, a version that stopped declaring files no longer tells whose the folder is: an uninstall
// of the other package that keeps nothing leaves it, both while this Runtime holds that package's Manifest and after a restart (at the
// reinstall that clears what that uninstall left), and the first publisher's version that declares files again reads what it wrote.
for (const scope of ["project", "home"] as const) test(`S-64 RAC-357-U1 ${scope}: after the first publisher's version stops declaring files, an uninstall of another publisher's package that keeps nothing leaves the first publisher's files`, { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: "droppedpeer", scope });
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "first publisher's data" }));
  const quiet = ownerFilesProbe("droppedpeer", scope, "1.1.0");
  quiet.sandboxed();
  await r.project.runtime.upgrade({ install_id: r.install.install_id, definition: quiet.withoutFiles(), grants: quiet.permissions });
  const bare = r.probe.withoutFiles(), lookalike = { ...bare, manifest: { ...bare.manifest, publisher: { publisher_id: "other-publisher", signature: "owner-files-other-publisher" } } };
  const installLookalike = () => r.project.runtime.install({ definition: { ...lookalike }, deployment: "local", grants: r.probe.permissions }).install;
  const kept = (when: string) => assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "first publisher's data", `the first publisher's files are as it left them ${when}`);
  const peer = installLookalike();
  assert.notEqual(peer.install_id, r.install.install_id);
  await r.project.runtime.uninstall(peer.install_id, { retain_private_data: false });
  kept("after an uninstall of the other package that keeps nothing");
  await r.project.restart();
  assert.equal(installLookalike().install_id, peer.install_id);
  kept("after a reinstall that clears the other package's earlier installation");
  await r.project.runtime.uninstall(peer.install_id, { retain_private_data: false });
  kept("after the other package's second uninstall that keeps nothing");
  // Back to a version that declares files, run by the rig's own probe so the rig's calls reach it.
  const back = { ...r.probe.definition, manifest: { ...r.probe.definition.manifest, version: "1.2.0", upgrade_compatibility: { compatible_from_versions: ["1.1.0"], migratable_from_versions: [] } } };
  await r.project.runtime.upgrade({ install_id: r.install.install_id, definition: back, grants: r.probe.permissions });
  await r.project.runtime.start(r.install.install_id);
  assert.deepEqual(await r.ok(read("read", "catalog.json")), { text: "first publisher's data", byte_length: 22 });
});

// The folder has one owner, kept on the install row: the installation whose version first declared files, through versions that stop declaring
// them. Its uninstall that keeps nothing removes the folder at once, while another publisher's package is installed under the UUID (that one
// could not declare files while the owner held it, so the folder can only be the owner's), and the other package's version that declares files,
// now that there is no owner, finds nothing of what the person chose to discard.
for (const scope of ["project", "home"] as const) for (const stopped of [false, true])
test(`S-64 RAC-357-U1 ${scope}: the owner's uninstall that keeps nothing${stopped ? ", of a version that stopped declaring files," : ""} removes the folder at once while another publisher's package is installed, and that one's version that declares files finds none of it`, { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: stopped ? "droppedwait" : "ownergone", scope });
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "first publisher's data" }));
  if (stopped) {
    const quiet = ownerFilesProbe("droppedwait", scope, "1.1.0");
    quiet.sandboxed();
    await r.project.runtime.upgrade({ install_id: r.install.install_id, definition: quiet.withoutFiles(), grants: quiet.permissions });
  }
  const publisher = { publisher_id: "other-publisher", signature: "owner-files-other-publisher" }, bare = r.probe.withoutFiles();
  const peer = r.project.runtime.install({ definition: { ...bare, manifest: { ...bare.manifest, publisher } }, deployment: "local", grants: r.probe.permissions }).install;
  await r.project.runtime.uninstall(r.install.install_id, { retain_private_data: false });
  assert.equal(existsSync(r.root), false, "the folder the person chose to discard goes at once, though another publisher's package is installed under the UUID");
  assert.equal(r.project.runtime.get(peer.install_id).state, "installed", "the other publisher's package stays as it was");
  const next = ownerFilesProbe(stopped ? "droppedwait" : "ownergone", scope, "1.1.0");
  next.sandboxed();
  const withFiles = { ...next.definition, manifest: { ...next.definition.manifest, publisher } };
  await r.project.runtime.upgrade({ install_id: peer.install_id, definition: withFiles, grants: next.permissions });
  assert.equal(r.project.runtime.get(peer.install_id).version, "1.1.0", "with no owner, the other publisher's version that declares files goes ahead");
  assert.equal(existsSync(r.root), false, "and nothing of the discarded data is there for it");
});

// While the owner kept its data, the folder stays its, whatever its version declares now: another publisher's package is refused a version
// that declares files (the owner's version that stopped declaring them included, and after a restart, from the Home's install row), and so is
// the other package's reinstall of such a version over the data that one kept. The owner's reinstall reads its files.
for (const scope of ["project", "home"] as const) for (const stopped of [false, true])
test(`S-64 RAC-357-U1 ${scope}: while the owner${stopped ? ", on a version that stopped declaring files," : ""} kept its data, another publisher's package is refused a version that declares files, at an upgrade and at a reinstall over the data it kept`, { timeout: 90_000 }, async t => {
  const name = stopped ? "keptquiet" : "keptowner";
  const r = await rig(t, { name, scope });
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "first publisher's data" }));
  const quiet = ownerFilesProbe(name, scope, "1.1.0");
  quiet.sandboxed();
  if (stopped) await r.project.runtime.upgrade({ install_id: r.install.install_id, definition: quiet.withoutFiles(), grants: quiet.permissions });
  const publisher = { publisher_id: "other-publisher", signature: "owner-files-other-publisher" }, bare = r.probe.withoutFiles();
  const lookalike = { ...bare, manifest: { ...bare.manifest, publisher } };
  const next = ownerFilesProbe(name, scope, "1.1.0");
  next.sandboxed();
  const withFiles = { ...next.definition, manifest: { ...next.definition.manifest, publisher } };
  const peer = r.project.runtime.install({ definition: { ...lookalike }, deployment: "local", grants: r.probe.permissions }).install;
  const refusedWith = async (attempt: () => unknown) => {
    const records = r.project.runtime.list();
    await assert.rejects(async () => attempt(), { code: pluginErrors.definition_conflict("x").code, message: /卸载时保留的数据/u });
    assert.deepEqual(r.project.runtime.list(), records, "the refusal writes nothing");
  };
  await r.project.runtime.uninstall(r.install.install_id, { retain_private_data: true });
  await refusedWith(() => r.project.runtime.upgrade({ install_id: peer.install_id, definition: withFiles, grants: next.permissions }));
  await r.project.restart();
  await refusedWith(() => r.project.runtime.upgrade({ install_id: peer.install_id, definition: withFiles, grants: next.permissions }));
  await r.project.runtime.uninstall(peer.install_id, { retain_private_data: true });
  await refusedWith(() => r.project.runtime.install({ definition: withFiles, deployment: "local", grants: next.permissions }));
  assert.equal(r.project.runtime.get(peer.install_id).version, "1.0.0");
  assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "first publisher's data", "the kept files are as the first publisher left them");
  const back = stopped
    ? { ...r.probe.definition, manifest: { ...r.probe.definition.manifest, version: "1.2.0", upgrade_compatibility: { compatible_from_versions: ["1.1.0"], migratable_from_versions: [] } } }
    : r.probe.definition;
  const again = r.project.runtime.install({ definition: back, deployment: "local", grants: r.probe.permissions }).install;
  assert.equal(again.install_id, r.install.install_id);
  await r.project.runtime.start(again.install_id);
  assert.deepEqual(await r.ok(read("read", "catalog.json")), { text: "first publisher's data", byte_length: 22 });
});

for (const scope of ["project", "home"] as const) for (const restart of [false, true]) for (const refuseFirst of [false, true])
test(`S-64 RAC-357-U1 ${scope} ${restart ? "restarted" : "same Runtime"}: reinstall ${refuseFirst ? "refuses incomplete cleanup without installing" : "cleans before new code reads old files and KV"}`, { timeout: 90_000 }, async t => {
  const r = await rig(t, { name: "reinstallfiles", scope }), id = r.install.install_id, key = "uninstalled-private-value";
  r.probe.contexts[0]!.services!.storage!.set(key, "private data to delete");
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "file to delete" }));
  const privateBefore = r.project.privateData(id);
  assert.deepEqual(privateBefore, [{ item_key: key, item_value: "private data to delete" }]);
  await r.project.runtime.stop(id);
  const holder = dirname(r.root), backup = holder + "-reinstall-backup", folder = r.install.plugin_id;
  const outside = mkdtempSync(join(tmpdir(), "reinstall-owner-files-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, folder));
  const external = join(outside, folder, "keep.txt");
  writeFileSync(external, "external data");
  renameSync(holder, backup); symlinkSync(outside, holder);
  await assert.rejects(r.project.runtime.uninstall(id, { retain_private_data: false }), { code: "plugin.declaration_invalid" });
  const removed = r.project.runtime.get(id);
  assert.equal(removed.state, "uninstalled");
  assert.equal(removed.retain_private_data, false);
  assert.deepEqual(r.project.privateData(id), privateBefore, "the path refusal precedes KV deletion, including the original failing uninstall");
  if (restart) await r.project.restart();
  const runtime = r.project.runtime, records = runtime.list(), cursor = r.project.eventCursor?.();
  assert.deepEqual(runtime.get(id), removed, "a new Host sees the same persisted uninstall choice");
  const install = (definition = r.probe.definition, grants = r.probe.permissions) => runtime.install({ definition, grants, deployment: "local", retain_private_data: true });
  const unchanged = () => {
    assert.deepEqual(runtime.list(), records, "a refused reinstall creates no row or new generation");
    if (scope === "project") assert.equal(r.project.eventCursor!(), cursor, "a refused reinstall emits no domain event");
    assert.equal(runtime.contribution(id), null);
    assert.equal(r.probe.contexts.length, 1, "a refused reinstall never starts code");
    assert.deepEqual(r.project.privateData(id), privateBefore);
    assert.equal(readFileSync(join(backup, folder, "catalog.json"), "utf8"), "file to delete");
    assert.equal(readFileSync(external, "utf8"), "external data");
  };
  const nextDefinition = { ...r.probe.definition };
  if (refuseFirst) {
    assert.throws(() => install(r.probe.definition, ["outside-manifest"]), { code: "plugin.grant_denied" }, "invalid input must be refused before attempting cleanup");
    unchanged();
    for (const definition of [r.probe.definition, { ...r.probe.definition }]) {
      assert.throws(() => install(definition), { code: "plugin.declaration_invalid" }, "the old false choice must clean before the new true choice can be installed");
      unchanged();
    }
    assert.doesNotThrow(() => runtime.register(nextDefinition), "the failed installs did not register an implementation");
    unchanged();
  }
  rmSync(holder); renameSync(backup, holder);
  let firstRead: unknown;
  r.probe.behavior.start = context => {
    const bytes = context.services!.ownerFiles!.read("catalog.json");
    firstRead = { private: context.services!.storage!.get(key), file: bytes === null ? null : Buffer.from(bytes).toString("utf8") };
  };
  const fresh = install(nextDefinition).install;
  assert.equal(fresh.install_id, id);
  assert.notEqual(fresh.installation_generation, removed.installation_generation);
  await runtime.start(id);
  assert.deepEqual(firstRead, { private: null, file: null }, "the first new code cannot read either kind of data the person chose to delete");
  assert.deepEqual(r.project.privateData(id), []);
  assert.equal(await r.ok(read("read", "catalog.json")), null);
  assert.equal(r.probe.contexts.at(-1)!.services!.storage!.get(key), null);
  assert.equal(readFileSync(external, "utf8"), "external data");
});

test("S-64 RAC-357-U1 a missing project KV owner cleanup port refuses before deleting files or installing", { timeout: 90_000 }, async t => {
  const r = await rig(t, { scope: "project", withoutPrivateCleanup: true }), runtime = r.project.runtime, id = r.install.install_id;
  r.probe.contexts[0]!.services!.storage!.set("old", "private value");
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "old file" }));
  await runtime.stop(id);
  const holder = dirname(r.root), backup = holder + "-missing-port";
  const outside = mkdtempSync(join(tmpdir(), "missing-kv-port-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, r.install.plugin_id));
  renameSync(holder, backup); symlinkSync(outside, holder);
  await assert.rejects(runtime.uninstall(id, { retain_private_data: false }), { code: "plugin.declaration_invalid" });
  rmSync(holder); renameSync(backup, holder);
  const records = runtime.list(), privateBefore = r.project.privateData(id), cursor = r.project.eventCursor?.();
  assert.throws(() => runtime.install({ definition: { ...r.probe.definition }, deployment: "local", grants: r.probe.permissions }), { code: "plugin.state_invalid" });
  assert.deepEqual(runtime.list(), records);
  assert.equal(r.project.eventCursor!(), cursor);
  assert.deepEqual(r.project.privateData(id), privateBefore);
  assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "old file", "the missing port is checked before the filesystem is touched");
  assert.equal(runtime.contribution(id), null);
  assert.equal(r.probe.contexts.length, 1);
  assert.doesNotThrow(() => runtime.register({ ...r.probe.definition }));
});

test("S-64 RAC-357-U1 a real KV deletion failure after file cleanup refuses the new installation and an idempotent retry finishes", { timeout: 90_000 }, async t => {
  const r = await rig(t, { scope: "project" }), runtime = r.project.runtime, id = r.install.install_id;
  assert.ok("setPrivateDataReadOnly" in r.project);
  const readOnly = r.project.setPrivateDataReadOnly; assert.ok(readOnly, "the project can make its private data read-only");
  r.probe.contexts[0]!.services!.storage!.set("old", "private value");
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "old file" }));
  await runtime.stop(id);
  const holder = dirname(r.root), backup = holder + "-kv-failure";
  const outside = mkdtempSync(join(tmpdir(), "kv-delete-failure-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  mkdirSync(join(outside, r.install.plugin_id));
  renameSync(holder, backup); symlinkSync(outside, holder);
  await assert.rejects(runtime.uninstall(id, { retain_private_data: false }), { code: "plugin.declaration_invalid" });
  rmSync(holder); renameSync(backup, holder);
  const records = runtime.list(), privateBefore = r.project.privateData(id), cursor = r.project.eventCursor?.();
  const definition = { ...r.probe.definition }, registered = { ...definition };
  readOnly(true);
  try {
    assert.throws(() => runtime.install({ definition, deployment: "local", grants: r.probe.permissions }), { code: "plugin.executor_failed" });
    assert.deepEqual(runtime.list(), records);
    assert.equal(r.project.eventCursor!(), cursor);
    assert.equal(runtime.contribution(id), null);
    assert.equal(r.probe.contexts.length, 1);
    assert.deepEqual(r.project.privateData(id), privateBefore);
    assert.equal(existsSync(r.root), false, "files may already be removed when the following KV owner operation fails");
    assert.doesNotThrow(() => runtime.register(registered));
  } finally { readOnly(false); }
  const fresh = runtime.install({ definition: registered, deployment: "local", grants: r.probe.permissions }).install;
  assert.notEqual(fresh.installation_generation, records.find(record => record.install_id === id)!.installation_generation);
  await runtime.start(id);
  assert.equal(r.probe.contexts.at(-1)!.services!.storage!.get("old"), null);
  assert.equal(await r.ok(read("read", "catalog.json")), null);
});

test("S-64 RAC-358 on the Home Runtime a code package has its own folder of the Home and the same client, with the same refusals", { timeout: 90_000 }, async t => {
  const r = await rig(t, { scope: "home" });
  assert.equal(r.project.runtime.get(r.install.install_id).state, "running");
  assert.equal(r.root, join(realpathSync(r.home), "plugin-files", r.install.plugin_id));
  await r.ok(write({ op: "mkdir", path: "documents" }, { op: "write", path: "documents/a.txt", text: "home a", mode: "create" }));
  assert.equal(readFileSync(join(r.root, "documents/a.txt"), "utf8"), "home a");
  assert.deepEqual(await r.ok(read("read", "documents/a.txt")), { text: "home a", byte_length: 6 });
  assert.equal(existsSync(join(r.home, "projects")), false, "a Home installation has no project folder");
  assert.equal(existsSync(join(r.home, "libraries")), false, "and no library it did not declare");
  // The Host's client and port are the same ones: a query that writes, an action without the permission, a path outside the entries, a location.
  await r.refused("a query that writes", "actions.forbidden", write({ op: "mkdir", path: "documents/x" }), { action: r.probe.queryWrite });
  await r.refused("an action without the write permission", "actions.forbidden", write({ op: "mkdir", path: "documents/x" }), { action: r.probe.undeclared });
  await r.refused("a path outside the declared entries", "host.owner_file_invalid", read("read", "../a.txt"));
  await r.refused("a request of the wrong shape", "host.owner_file_invalid", write({ op: "write", path: "documents/b.txt", raw: "not bytes", mode: "create" }));
  await r.refused("the folder's location", "actions.unavailable", { method: "rootPath" });
  assert.deepEqual(r.tree(), ["documents/", "documents/a.txt"]);
});

test("S-64 RAC-359 on the Home Runtime each plugin has its own folder, named for its UUID, an uninstall that keeps no data removes it, and a registered Home store covers the folders for a purge", { timeout: 90_000 }, async t => {
  const r = await rig(t, { scope: "home" }), runtime = r.project.runtime, kept = ownerFilesProbe("sbxhomeb", "home");
  kept.sandboxed();
  const beside = runtime.install({ definition: kept.definition, deployment: "local", grants: kept.permissions }).install;
  await runtime.start(beside.install_id);
  const besideRoot = join(realpathSync(r.home), "plugin-files", beside.plugin_id);
  assert.notEqual(besideRoot, r.root);
  await r.ok(write({ op: "replace_atomic", path: "catalog.json", text: "a's" }));
  mkdirSync(besideRoot, { recursive: true });
  writeFileSync(join(besideRoot, "catalog.json"), "b's");
  assert.equal(readFileSync(join(r.root, "catalog.json"), "utf8"), "a's", "each installation has its own file");
  // Kept data keeps the folder; none removes it, and nothing of the other installation goes with it.
  await runtime.uninstall(beside.install_id, { retain_private_data: true });
  assert.equal(readFileSync(join(besideRoot, "catalog.json"), "utf8"), "b's");
  await runtime.uninstall(r.install.install_id, { retain_private_data: false });
  assert.equal(existsSync(r.root), false);
  assert.equal(readFileSync(join(besideRoot, "catalog.json"), "utf8"), "b's");
  // `plugin-files` is a registered Home store of the Host, so `uninstall --purge-user-data` removes the folders of every installation.
  assert.equal(homeStores().get("plugin-files")?.owner, "apps/local-host");
});
