import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createDirectoryPicker, runDirectoryPickerCommand, type DirectoryPickerCommandResult } from "../apps/local-host/src/directory-picker.ts";
import { handleProjectWorkspaceHttp, type ProjectWorkspaceHttpContext } from "../apps/local-host/src/project-workspace-actions.ts";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

function commandResult(overrides: Partial<DirectoryPickerCommandResult> = {}): DirectoryPickerCommandResult {
  return { stdout: "", stderr: "", code: 0, ...overrides };
}

test("W2-18-DIRECTORY-PICKER-01 the default runner keeps the picker busy until its actual child exits", { timeout: 10_000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "molis-picker-process-"));
  const started = path.join(directory, "started"), release = path.join(directory, "release");
  const script = `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], 'ready');
    const timer = setInterval(() => { if (fs.existsSync(process.argv[2])) {
      clearInterval(timer); process.stdout.write(process.argv[3] + '\\n');
    } }, 10);`;
  const picker = createDirectoryPicker(undefined, () => ({ command: process.execPath, args: ["-e", script, started, release, directory] }));
  const pending = picker.pick();
  t.after(async () => { await writeFile(release, "finish"); await pending; await rm(directory, { recursive: true, force: true }); });
  let returned = false;
  void pending.then(() => { returned = true; }, () => { returned = true; });
  const deadline = Date.now() + 3_000;
  for (;;) {
    try { await readFile(started); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" || Date.now() >= deadline) throw error; }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(returned, false, "stdout is the completed output, never the ChildProcess stream");
  assert.deepEqual(await picker.pick(), { status: "busy" });
  await writeFile(release, "finish");
  assert.deepEqual(await pending, { status: "picked", path: directory });
});

test("W2-18-DIRECTORY-PICKER-01 actual child stdout, cancellation, failure, missing executable and timeout are distinguished", { timeout: 10_000 }, async () => {
  assert.deepEqual(await runDirectoryPickerCommand(process.execPath, ["-e", "process.stdout.write('picked\\n')"]), commandResult({ stdout: "picked\n" }));
  const cancelled = createDirectoryPicker(undefined, () => ({ command: process.execPath, args: ["-e", "process.exit(0)"] }));
  assert.deepEqual(await cancelled.pick(), { status: "cancelled" });
  const failed = await runDirectoryPickerCommand(process.execPath, ["-e", "process.stderr.write('failed'); process.exit(7)"]);
  assert.deepEqual([failed.code, failed.stderr], [7, "failed"]);
  assert.equal((await runDirectoryPickerCommand(path.join(tmpdir(), "molis-picker-executable-does-not-exist"), [])).missing, true);
  const timeout = await runDirectoryPickerCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"], 50);
  assert.equal(timeout.timedOut, true);
  // D8: default call (timeoutMs omitted) waits until cancelled by signal rather than imposing a 5-minute wall clock.
  const cancelledSignal = new AbortController();
  const pendingCancel = runDirectoryPickerCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"], undefined, cancelledSignal.signal);
  setTimeout(() => cancelledSignal.abort(new Error("picker cancelled")), 20);
  const aborted = await pendingCancel;
  assert.equal(aborted.code, 1);
});

test("system folder window returns an existing absolute directory and ignores a trailing slash", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "molis-workspace-pick-"));
  let command = "";
  let args: readonly string[] = [];
  const picker = createDirectoryPicker(async (nextCommand, nextArgs) => {
    command = nextCommand;
    args = nextArgs;
    return commandResult({ stdout: `${directory}/\n` });
  });
  const picked = await picker.pick();
  assert.deepEqual(picked, { status: "picked", path: directory });
  assert.equal(args[0] === "-e" || command === "zenity" || command === "powershell.exe", true);
  assert.equal(args.some((arg) => arg.includes(directory)), false);
  if (process.platform === "darwin") {
    assert.equal(command, "osascript");
    assert.match(args.join("\n"), /choose folder/);
    assert.equal(args.includes("-c"), false);
  }
});

test("folder window cancel, relative output, missing command, and a second click stay out of the project", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "molis-workspace-pick-file-"));
  const file = path.join(directory, "note.txt");
  await writeFile(file, "x");
  const outcomes: DirectoryPickerCommandResult[] = [
    commandResult(),
    commandResult({ stdout: "notes" }),
    commandResult({ stdout: file }),
    commandResult({ missing: true, code: 1 }),
  ];
  const picker = createDirectoryPicker(async () => outcomes.shift()!);
  assert.deepEqual(await picker.pick(), { status: "cancelled" });
  assert.deepEqual(await picker.pick(), { status: "unavailable", message: "所选路径不是本机的有效文件夹。" });
  assert.deepEqual(await picker.pick(), { status: "unavailable", message: "所选路径不是本机的有效文件夹。" });
  assert.deepEqual(await picker.pick(), { status: "unavailable", message: "无法在本机打开文件夹选择窗口。" });

  let started = false;
  let release: (result: DirectoryPickerCommandResult) => void = () => undefined;
  const gate = new Promise<DirectoryPickerCommandResult>((resolve) => {
    release = resolve;
  });
  const busy = createDirectoryPicker(async () => {
    started = true;
    return gate;
  });
  const first = busy.pick();
  assert.equal(started, true);
  assert.deepEqual(await busy.pick(), { status: "busy" });
  release(commandResult({ stdout: directory }));
  assert.deepEqual(await first, { status: "picked", path: directory });
});

test("pick route reports the window result and does not open one without a project", async () => {
  const calls: Array<{ status: number; body: unknown }> = [];
  const base: ProjectWorkspaceHttpContext = {
    method: "POST",
    pathname: "/api/workspaces/pick",
    hasProject: true,
    actions: { discoverOne: async () => undefined, discover: async () => [], invoke: () => Promise.reject(new Error("unused")) },
    readBody: async () => ({}),
    respond: (status, body) => {
      calls.push({ status, body });
    },
    pickDirectory: () => Promise.reject(new Error("unused")),
    defaultOutput: () => Promise.reject(new Error("unused")),
  };
  let opened = 0;
  await handleProjectWorkspaceHttp({
    ...base,
    hasProject: false,
    pickDirectory: async () => {
      opened += 1;
      return { status: "picked", path: "/tmp" };
    },
  });
  assert.equal(opened, 0);
  const refusal = (code: string, text_key: string) => ({ code, text_key, error: readWorkbenchText(text_key) });
  assert.deepEqual(calls.at(-1), { status: 400, body: refusal("actions.project_required", "workbench.project-navigation.choose-molis-work-project-first") });

  const results = [
    { status: "picked" as const, path: "/tmp/repo" },
    { status: "cancelled" as const },
    { status: "busy" as const },
    { status: "unavailable" as const, message: "这台电脑打不开目录选择窗口" },
  ];
  for (const result of results) {
    await handleProjectWorkspaceHttp({ ...base, pickDirectory: async () => result });
  }
  assert.deepEqual(calls.slice(1).map((call) => call.body), [
    { path: "/tmp/repo" },
    { cancelled: true },
    refusal("actions.conflict", "workbench.project.error.picker-open"),
    refusal("actions.service_unavailable", "workbench.settings-skills.directory-unavailable"),
  ]);
  assert.deepEqual(calls.slice(1).map((call) => call.status), [200, 200, 409, 503]);
  const unexpected = new Error("unexpected picker failure");
  await assert.rejects(handleProjectWorkspaceHttp({ ...base, pickDirectory: async () => { throw unexpected; } }), unexpected);
  assert.equal(calls.length, 5, "an unexpected exception goes to the server without writing its message here");
  // Every refusal answers by its kind and with its code (SC-3): an action service that is down or not redeemed is unavailable (503), a missing permission forbidden (403).
  for (const [code, key, expectedStatus] of [
    ["actions.service_unavailable", "common.error.unavailable", 503],
    ["actions.input_invalid", "common.error.invalid", 400],
    ["actions.forbidden", "common.error.forbidden", 403],
    ["actions.missing", "common.error.not-found", 404],
  ] as const) {
    const failure = new ActionError(code, "Directory action refused", { text_key: key });
    for (const request of [{ method: "GET", readBody: base.readBody }, { method: "POST", readBody: async () => ({ change: "repair", input: { workspace_id: "current", workspace_path: "/tmp/next", expected_revision: "r1" } }) }]) {
      let invoked = 0;
      await handleProjectWorkspaceHttp({ ...base, pathname: "/api/project-settings/directories", ...request,
        actions: { discoverOne: async () => undefined, discover: async () => [], invoke: async () => { invoked++; throw failure; } },
      });
      assert.equal(invoked, 1, request.method);
      assert.deepEqual(calls.at(-1), { status: expectedStatus, body: refusal(code, key) }, request.method);
    }
  }
  // A change the settings page does not know, or one with more than its name and input, is the caller's mistake: refused before any action runs.
  for (const body of [{ change: "link", input: {} }, { change: "toString", input: {} }, { input: {} }, { change: "add", input: {}, user_confirmed: true }]) {
    let invoked = 0;
    assert.equal(await handleProjectWorkspaceHttp({ ...base, pathname: "/api/project-settings/directories", readBody: async () => body,
      actions: { discoverOne: async () => undefined, discover: async () => [], invoke: async () => { invoked++; return {} as never; } },
    }), true);
    assert.deepEqual(calls.at(-1), { status: 400, body: refusal("actions.input_invalid", "common.error.invalid") }, JSON.stringify(body));
    assert.equal(invoked, 0);
  }
  // The routes that linked, repaired or unlinked a folder by its id are gone: the Host's folder routes leave those addresses alone.
  for (const [method, pathname] of [["POST", "/api/workspaces"], ["PATCH", "/api/workspaces/current/path"], ["POST", "/api/workspaces/%E0%A4%A/unlink"],
    ["GET", "/api/project-settings/workspaces"], ["POST", "/api/project-settings/workspaces"]]) {
    assert.equal(await handleProjectWorkspaceHttp({ ...base, method, pathname }), false, `${method} ${pathname}`);
  }
  // Starting a Session in a folder stays with Work: the Host's folder routes leave that address alone.
  assert.equal(await handleProjectWorkspaceHttp({ ...base, pathname: "/api/workspaces/current/sessions" }), false);
});

test("directory output removes the command terminator while preserving filename spaces and embedded newlines", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "picked-identity-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const name of ["排期", "排期 ", "排\n期", "排期\n", "排期\\"]) {
    const directory = path.join(root, name);
    await mkdir(directory);
    const picker = createDirectoryPicker(async () => commandResult({ stdout: directory + "\n" }), () => ({ command: "fixture", args: [] }));
    assert.deepEqual(await picker.pick(), { status: "picked", path: directory });
  }
});
