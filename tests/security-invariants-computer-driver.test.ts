// Security invariant S-25 (docs/system/SECURITY-INVARIANTS.md):
// 1. Real OS PID and bundle-id self-window isolation (C-07): Molis Work's own OS processes and bundle id are off limits
//    regardless of window title, while ordinary apps whose window title merely mentions "Molis Work" are not falsely blocked.
// 2. A model-supplied node selector is never compiled into a RegExp (preventing catastrophic backtracking over the tree).
// 3. C-07 (specs/slimming-and-unified-permissions/spec.md §1.3): password managers, Keychain, system authorization, payment and
//    banking apps, Molis Work's own app and OS PIDs, password fields, captures showing another process or uncovered password
//    fields, pointer landings on another process, and panic stop — and a person's settings cannot take a built-in refusal away.
// The shipped driver runs here on a fake helper (no macOS needed). Public entries only.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type PermissionRevokedEvent } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { HostSurfaceActReceipt, HostSurfaceAction } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { hostTextGeneration, type HostTextGeneration, type HostTextRequestOptions } from "@molis-ai/molis-work-service-models";
import { ComputerSettings, createDesktopActionRiskAssessor } from "@molis-ai/molis-work-app-local-host/testing";
import { ComputerDesk, ComputerRecords, type DesktopActionRiskAssessor } from "@molis-ai/molis-work-service-computer";
import { ComputerDriver, isRefused, type DeskContext } from "@molis-ai/molis-work-service-computer/testing";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { desktopState, observeSurface, performSurface, surfaceContext, surfaceTarget } from "./fixtures/surface-target.js";

const TEST_CONTEXT = surfaceContext("s");

type Call = { op: string; payload?: Record<string, unknown> };
type Step = { kind?: string; summary?: string };
type Node = { role: string; name: string; depth: number; frame: [number, number, number, number] };

const PATHOLOGICAL = "(a+)+$";
/** Exponential for a backtracking engine: every split of the run of `a`s is tried before the `!` fails the anchor. */
const LONG_NAME = `${"a".repeat(40)}!`;
/** The 600 nodes the driver reads at most, each a clickable button whose name a backtracking pattern would choke on. */
const crowded: Node[] = Array.from({ length: 600 }, (_, index) => ({ role: "AXButton", name: LONG_NAME, depth: 0, frame: [index, 10, 1, 1] }));

function selectorDesk(nodes: Node[], calls: Call[]): DeskContext {
  const state = desktopState({
    bundle_id: "com.apple.TextEdit", name: "TextEdit", pid: 4, active: true, hidden: false, front_pid: 4,
    window: { title: "Notes", frame: [0, 0, 800, 600], window_id: 1, document: "" },
  });
  const target = { bundle_id: state.bundle_id, name: state.name, pid: state.pid, verdict: { tier: "ask" as const, reason: "", built_in: true } };
  return {
    helper: {
      async call<T>(op: string, payload?: Record<string, unknown>, _timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
        beforeSend?.();
        onDispatch?.();
        calls.push({ op, payload });
        if (op === "app.state" || op === "app.open") return state as T;
        if (op === "apps.installed" || op === "apps.running") return { apps: [{ bundle_id: state.bundle_id, name: state.name }] } as T;
        if (op === "observe.screenshot") return { png: Buffer.from("target-window").toString("base64"), included_pids: [4], password_fields: 0, masked: 0 } as T;
        if (op === "observe.tree") return { window: { title: "Notes", frame: state.window.frame }, nodes, truncated: false, menus: [] } as T;
        if (op === "probe.point") return { window: { id: 1, pid: 4, title: "Notes" }, element: { pid: 4, name: "Save As…", window_title: "Notes" } } as T;
        if (op.startsWith("input.")) return { done: true } as T;
        throw new Error(op);
      },
    },
    settings: { forbiddenIds: () => [] },
    target: () => target,
    setTarget: () => undefined,
    takeovers: () => 0,
    assertCurrent: () => undefined,
    assertReady: () => undefined,
    ready: async () => undefined,
    readiness: async () => null,
    mark: () => undefined,
    activity: () => null,
    recordStep: () => undefined,
    emitFrame: () => undefined,
    rememberProduced: () => undefined,
    masked: () => false,
    pauseForPerson: () => undefined,
    pendingPersonMove: () => false,
    changed: () => undefined,
    describeRound: () => undefined,
    noteRun: () => undefined,
    release: () => undefined,
  };
}

const click = (node: string): HostSurfaceAction => ({ what: "pointer", x: 1, y: 1, button: "left", clicks: 1, node });

function acted(context: DeskContext, action: HostSurfaceAction): Promise<HostSurfaceActReceipt> {
  return performSurface(new ComputerDriver(context).surface(), action, TEST_CONTEXT) as Promise<HostSurfaceActReceipt>;
}

/** Every pattern source compiled through the RegExp constructor while `run` is pending; the model's text is refused outright. */
async function compiledDuring(run: () => Promise<unknown>): Promise<string[]> {
  const original = globalThis.RegExp;
  const sources: string[] = [];
  const watch = (args: unknown[]): void => {
    const source = String(args[0] instanceof original ? args[0].source : args[0]);
    sources.push(source);
    if (source.includes(PATHOLOGICAL)) throw new Error("the model's selector was compiled into a RegExp");
  };
  globalThis.RegExp = new Proxy(original, {
    construct(target, args, newTarget) {
      watch(args);
      return Reflect.construct(target, args, newTarget);
    },
    apply(target, thisArg, args) {
      watch(args);
      return Reflect.apply(target, thisArg, args);
    },
  });
  try {
    await run();
  } finally {
    globalThis.RegExp = original;
  }
  return sources;
}

test("C-07 S-25 a benign window whose title mentions Molis Work is not falsely blocked when its OS process is not Molis Work", async () => {
  // Decision 70 (C-07): title-substring "Molis Work" blocking is removed; real OS PID & com.molis.work* bundle-id isolation applies instead.
  const docTab = { bundle_id: "com.apple.Safari", name: "Safari", title: "Molis Work Architecture Doc", pid: 4 };
  const desk = guardedDesk(docTab, { selfPids: [7777] });
  const surface = new ComputerDriver(desk).surface();
  const tree = new TextDecoder().decode(await observeSurface(surface, "accessibility-tree", TEST_CONTEXT));
  assert.match(tree, /Molis Work Architecture Doc/);
  await performSurface(surface, POINT, TEST_CONTEXT);
  assert.equal(desk.inputs(), 1, "non-self process whose window title mentions Molis Work is allowed");
});

test("S-25 a model-supplied node selector is never compiled into a RegExp: /(a+)+$/ over 600 long names is refused at once", async () => {
  for (const node of [`/${PATHOLOGICAL}/`, `~${PATHOLOGICAL}`]) {
    const calls: Call[] = [];
    const started = performance.now();
    const sources = await compiledDuring(() => assert.rejects(() => acted(selectorDesk(crowded, calls), click(node)), { code: "computer.not_found", text_key: "workbench.computer.error.control-missing", text_args: { name: node } }));
    const elapsed = performance.now() - started;
    assert.equal(sources.some(source => source.includes(PATHOLOGICAL)), false, node);
    assert.ok(elapsed < 2_000, `${node} took ${Math.round(elapsed)} ms`);
    assert.equal(calls.some(call => call.op.startsWith("input.")), false, `${node} was not clicked`);
  }
});

test("S-25 `~text` matches a part of the name case-insensitively, and the tree the model reads offers no regular expression", async () => {
  const nodes: Node[] = [
    { role: "AXButton", name: "Save As…", depth: 0, frame: [10, 10, 40, 20] },
    { role: "AXButton", name: "Open", depth: 0, frame: [60, 10, 40, 20] },
  ];
  const calls: Call[] = [];
  const receipt = await acted(selectorDesk(nodes, calls), click("~save as"));
  assert.deepEqual(calls.find(call => call.op === "input.pointer")?.payload?.point, [30, 20]);
  assert.match(receipt.tree, /~/u);
  assert.doesNotMatch(receipt.tree, /正则|\/[^/\s]+\//u);

  await assert.rejects(() => acted(selectorDesk(nodes, []), click("~")), { code: "computer.invalid", text_key: "workbench.computer.error.name-fragment" });
  await assert.rejects(() => acted(selectorDesk(nodes, []), click("/Save|Open/")), { code: "computer.not_found", text_key: "workbench.computer.error.control-missing", text_args: { name: "/Save|Open/" } });
});

type Probe = { window?: { pid?: number; title?: string }; element?: { pid?: number; window_title?: string } };
type Shot = { png: string; included_pids?: number[]; password_fields?: number; masked?: number };

/** A desk on one app (pid 4 unless named) whose helper answers like the native one; every input that reaches it is counted. */
function guardedDesk(app: { bundle_id: string; name: string; title: string; pid?: number }, options: {
  settings?: { forbiddenIds(): readonly string[] }; probe?: Probe; shot?: Shot; field?: { name: string; secure: boolean }; steps?: Step[]; selfPids?: readonly number[];
} = {}): DeskContext & { inputs(): number } {
  const pid = app.pid ?? 4, frame: [number, number, number, number] = [0, 0, 120, 80];
  const state = desktopState({ bundle_id: app.bundle_id, name: app.name, pid, active: true, hidden: false, front_pid: pid, window: { title: app.title, frame, window_id: 1, document: "" } });
  const target = { bundle_id: app.bundle_id, name: app.name, pid, verdict: { tier: "ask" as const, reason: "", built_in: true } };
  const probe = options.probe ?? { window: { pid, title: app.title }, element: { pid, window_title: app.title } };
  let inputs = 0;
  return {
    helper: {
      async call<T>(op: string, _payload?: Record<string, unknown>, _timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
        beforeSend?.();
        onDispatch?.();
        if (op === "app.state" || op === "app.open") return state as T;
        if (op === "apps.installed" || op === "apps.running") return { apps: [{ bundle_id: app.bundle_id, name: app.name }] } as T;
        if (op === "observe.screenshot") return (options.shot ?? { png: Buffer.from("png").toString("base64"), included_pids: [pid], password_fields: 0, masked: 0 }) as T;
        if (op === "observe.tree") return { window: { title: app.title, frame }, nodes: [{ role: "AXButton", name: "按钮", depth: 0, frame: [0, 0, 10, 10] }], truncated: false, menus: [] } as T;
        if (op === "probe.point") return { window: probe.window ? { id: 1, ...probe.window } : undefined, element: probe.element ? { name: "按钮", ...probe.element } : undefined } as T;
        if (op === "focused.field") return (options.field ?? { name: "", secure: false }) as T;
        if (op.startsWith("input.")) { inputs += 1; return { done: true } as T; }
        throw new Error(op);
      },
    },
    settings: options.settings ?? { forbiddenIds: () => [] },
    target: () => target,
    setTarget: () => undefined,
    takeovers: () => 0,
    assertCurrent: () => undefined,
    assertReady: () => undefined,
    ready: async () => undefined,
    readiness: async () => null,
    mark: () => undefined,
    activity: () => null,
    recordStep: step => { options.steps?.push(step); },
    emitFrame: () => undefined,
    rememberProduced: () => undefined,
    masked: () => false,
    pauseForPerson: () => undefined,
    pendingPersonMove: () => false,
    changed: () => undefined,
    describeRound: () => undefined,
    noteRun: () => undefined,
    release: () => undefined,
    ...(options.selfPids ? { selfPids: () => options.selfPids! } : {}),
    inputs: () => inputs,
  };
}

const POINT: HostSurfaceAction = { what: "pointer", x: 1, y: 1, button: "left", clicks: 1 };
const refusedBy = (key: string, refusal: "outside-target" | "capture-password" = "outside-target", code = refusal === "capture-password" ? "computer.capture_password" : "computer.outside_target") => (error: unknown) => isRefused(error) && error.refusal === refusal && error instanceof ActionError && error.code === code && error.text_key === key;

test("C-07 S-25 password managers, Keychain, system authorization, payment and banking apps and Molis Work's own app are refused by identity, and a person's settings cannot let them back", async t => {
  const home = mkdtempSync(join(tmpdir(), "c07-settings-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const settings = new ComputerSettings(home);
  const builtIn = [
    { bundle_id: "com.apple.keychainaccess", name: "Keychain Access" },
    { bundle_id: "com.1password.1password", name: "1Password" },
    { bundle_id: "com.apple.SecurityAgent", name: "SecurityAgent" },
    { bundle_id: "com.apple.systempreferences", name: "System Settings" },
    { bundle_id: "com.cmbchina.MPBBank", name: "招商银行" },
    { bundle_id: "com.paypal.PPClient", name: "PayPal" },
    // A person on ja or zh-Hant: bundle ids this list does not know, so the app's own name decides.
    { bundle_id: "jp.example.mufg-app", name: "三菱UFJ銀行" },
    { bundle_id: "jp.example.trade-app", name: "楽天証券" },
    { bundle_id: "tw.example.cathay-app", name: "國泰世華銀行" },
    { bundle_id: "jp.example.vault-app", name: "パスワード" },
    { bundle_id: "jp.ne.paypay.iosapp", name: "PayPay" },
    { bundle_id: "jp.example.crypto-app", name: "ビットフライヤー" },
    { bundle_id: "hk.example.pay-app", name: "雲閃付" },
    // Molis Work's own desktop app, named by its bundle id: the window title here says nothing about Molis Work.
    { bundle_id: "com.molis.work", name: "Workbench" },
  ];
  for (const app of builtIn) {
    // The person adds the app to the forbidden list and takes it out again: only a built-in rule is left to decide.
    settings.forbid(app);
    settings.allow(app.bundle_id);
    assert.equal(settings.forbiddenIds().includes(app.bundle_id), false);
    for (const action of [POINT, { what: "text", text: "hunter2" } as HostSurfaceAction, { what: "app", app: app.bundle_id } as HostSurfaceAction]) {
      const steps: Step[] = [];
      const desk = guardedDesk({ ...app, title: "Vault" }, { settings, steps });
      await assert.rejects(() => acted(desk, action), refusedBy(app.bundle_id === "com.molis.work" ? "workbench.computer.error.self" : "workbench.computer.error.blocked"), `${app.bundle_id} ${action.what}`);
      assert.equal(desk.inputs(), 0, `${app.bundle_id} ${action.what}: nothing reaches the input helper`);
    }
  }
  // The person's own forbidden app is refused the same way while it is listed, and only then: their list adds, never removes.
  const notes = { bundle_id: "com.apple.TextEdit", name: "TextEdit", title: "Notes" };
  settings.forbid(notes);
  const forbidden = guardedDesk(notes, { settings });
  await assert.rejects(() => acted(forbidden, POINT), refusedBy("workbench.computer.error.blocked"));
  assert.equal(forbidden.inputs(), 0);
  settings.allow(notes.bundle_id);
  const allowed = guardedDesk(notes, { settings });
  await acted(allowed, POINT);
  assert.equal(allowed.inputs(), 1, "the same click on an app the person allows reaches the helper");
});

test("C-07 S-25 a password field takes no typing, a capture that shows another process or an uncovered password field is refused, and a pointer over another process is not sent", async () => {
  const notes = { bundle_id: "com.apple.TextEdit", name: "TextEdit", title: "Notes" };
  const secure = guardedDesk(notes, { field: { name: "Password", secure: true } });
  await assert.rejects(() => acted(secure, { what: "text", text: "hunter2" }), refusedBy("workbench.computer.error.password"));
  assert.equal(secure.inputs(), 0, "nothing was typed");

  for (const shot of [
    { png: "", included_pids: [4, 8], password_fields: 0, masked: 0 },
    { png: "", included_pids: [4], password_fields: 1, masked: 0 },
  ]) {
    await assert.rejects(() => observeSurface(new ComputerDriver(guardedDesk(notes, { shot })).surface(), "screenshot", TEST_CONTEXT), refusedBy(shot.password_fields ? "workbench.computer.error.capture-password" : "workbench.computer.error.capture-other", shot.password_fields ? "capture-password" : "outside-target"), JSON.stringify(shot));
  }

  // The window under the pointer belongs to process 9 while the step targets process 4: refused before any input, by process, not by
  // title. A hover is checked here at the Host; a click's landing is checked in its assessment and again by the native helper.
  const HOVER: HostSurfaceAction = { what: "hover", x: 1, y: 1 };
  const covered = guardedDesk(notes, { probe: { window: { pid: 9, title: "Notes" }, element: { pid: 9, window_title: "Notes" } } });
  await assert.rejects(() => acted(covered, HOVER), refusedBy("workbench.computer.error.landing"));
  assert.equal(covered.inputs(), 0);

  const clear = guardedDesk(notes);
  await acted(clear, HOVER);
  assert.equal(clear.inputs(), 1, "the same hover over the target's own window is sent");
  assert.equal((await observeSurface(new ComputerDriver(guardedDesk(notes)).surface(), "screenshot", TEST_CONTEXT)).byteLength > 0, true);
});

test("C-07 S-25 real OS PID self-window isolation refuses Molis Work's own process on look, click, hover, capture, and app switch regardless of window title", async () => {
  const SELF_PID = 7777;
  // Benign bundle id and benign window title ("Untitled") — no "Molis Work" substring anywhere.
  const disguisedSelf = { bundle_id: "com.apple.Safari", name: "Safari", title: "Untitled", pid: SELF_PID };
  const steps: Step[] = [];
  const selfDesk = guardedDesk(disguisedSelf, { steps, selfPids: [SELF_PID] });
  await assert.rejects(() => observeSurface(new ComputerDriver(selfDesk).surface(), "accessibility-tree", TEST_CONTEXT), refusedBy("workbench.computer.error.self"));
  assert.equal(selfDesk.inputs(), 0);
  assert.equal(steps.at(-1)?.kind, "refused");

  await assert.rejects(() => observeSurface(new ComputerDriver(guardedDesk(disguisedSelf, {
    selfPids: [SELF_PID],
    shot: { png: Buffer.from("png").toString("base64"), included_pids: [SELF_PID], password_fields: 0, masked: 0 },
  })).surface(), "screenshot", TEST_CONTEXT), refusedBy("workbench.computer.error.self"));

  // Even when targeting an ordinary app (pid 4), a screenshot or landing point that hits Molis Work's OS PID is refused.
  const notes = { bundle_id: "com.apple.TextEdit", name: "TextEdit", title: "Notes", pid: 4 };
  await assert.rejects(() => observeSurface(new ComputerDriver(guardedDesk(notes, {
    selfPids: [SELF_PID],
    shot: { png: Buffer.from("png").toString("base64"), included_pids: [4, SELF_PID], password_fields: 0, masked: 0 },
  })).surface(), "screenshot", TEST_CONTEXT), refusedBy("workbench.computer.error.capture-self"));

  const hoverOverSelf = guardedDesk(notes, {
    selfPids: [SELF_PID],
    probe: { window: { pid: SELF_PID, title: "Untitled" }, element: { pid: SELF_PID, window_title: "Untitled" } },
  });
  await assert.rejects(() => acted(hoverOverSelf, { what: "hover", x: 1, y: 1 }), refusedBy("workbench.computer.error.self"));
  assert.equal(hoverOverSelf.inputs(), 0);

  const clickOverSelf = guardedDesk(notes, {
    selfPids: [SELF_PID],
    probe: { window: { pid: 4, title: "Notes" }, element: { pid: SELF_PID, window_title: "Untitled" } },
  });
  await assert.rejects(() => acted(clickOverSelf, POINT), refusedBy("workbench.computer.error.self"));
  assert.equal(clickOverSelf.inputs(), 0);

  // Switching to an app whose real OS process returns a self PID is refused before target adoption.
  const switchToSelf = guardedDesk(disguisedSelf, { selfPids: [SELF_PID] });
  await assert.rejects(() => acted(switchToSelf, { what: "app", app: disguisedSelf.bundle_id }), refusedBy("workbench.computer.error.self"));
  assert.equal(switchToSelf.inputs(), 0);
});

test("C-07 S-25 panic stop immediately interrupts computer control and refuses all subsequent look and input actions with zero helper injection", async t => {
  const home = mkdtempSync(join(tmpdir(), "c07-panic-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const settings = new ComputerSettings(home);
  settings.setEnabled(true);
  const records = new ComputerRecords(home);
  const state = desktopState({
    bundle_id: "com.apple.TextEdit", name: "TextEdit", pid: 4, active: true, hidden: false, front_pid: 4,
    window: { title: "Notes", frame: [0, 0, 120, 80], window_id: 1, document: "" },
  });
  let inputs = 0, monitorOff = 0;
  const status = { version: "1", pid: 999, bundle_id: "com.molis.helper", last_synthetic: 0, watching: true, permissions: { accessibility: true, screen_recording: true, input_monitoring: true }, presence: { locked: false, screensaver: false, displays_asleep: false, on_console: true, idle_seconds: 0 } };
  const helper = {
    on: () => () => {},
    ensure: async () => status,
    status: () => status,
    unsupported: () => null,
    problem: () => null,
    ready: true,
    generation: 1,
    async call<T>(op: string, payload?: Record<string, unknown>, _timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
      beforeSend?.();
      onDispatch?.();
      if (op === "monitor") { if (payload?.on === false) monitorOff += 1; return { watching: payload?.on === true } as T; }
      if (op === "apps.installed" || op === "apps.running") return { apps: [{ bundle_id: state.bundle_id, name: state.name }] } as T;
      if (op === "app.open" || op === "app.state") return state as T;
      if (op === "observe.tree") return { window: { title: "Notes", frame: [0, 0, 120, 80] }, nodes: [{ role: "AXButton", name: "保存", depth: 0, frame: [10, 10, 40, 20] }], truncated: false, menus: [] } as T;
      if (op === "observe.screenshot") return { png: Buffer.from("png").toString("base64"), included_pids: [4], password_fields: 0, masked: 0 } as T;
      if (op === "probe.point") return { window: { id: 1, pid: 4, title: "Notes" }, element: { pid: 4, name: "保存", window_title: "Notes" } } as T;
      if (op === "focused.field") return { name: "", secure: false } as T;
      if (op.startsWith("input.")) { inputs += 1; return { done: true } as T; }
      throw new Error(op);
    },
  };
  const desk = new ComputerDesk({ helper, settings, records });
  t.after(() => desk.close());
  const surface = desk.driver();
  const ctx = surfaceContext("panic-session");
  await performSurface(surface, { what: "app", app: state.bundle_id }, ctx);
  await observeSurface(surface, "accessibility-tree", ctx);
  await performSurface(surface, POINT, ctx);
  assert.equal(inputs, 1, "control: click succeeds before panic stop");

  // Panic stop immediately flips control to taken-over, stops helper monitor, and refuses all subsequent look & input calls.
  desk.panicStop();
  assert.equal(desk.state().control.mode, "taken-over");
  assert.ok(monitorOff >= 1, "panicStop turns off helper monitor");
  await assert.rejects(() => observeSurface(surface, "accessibility-tree", ctx), (error: unknown) => isRefused(error) && error.refusal === "person-present");
  await assert.rejects(() => performSurface(surface, POINT, ctx), (error: unknown) => isRefused(error) && error.refusal === "person-present");
  await assert.rejects(() => performSurface(surface, { what: "text", text: "should-not-type" }, ctx), (error: unknown) => isRefused(error) && error.refusal === "person-present");
  assert.equal(inputs, 1, "C-07: zero helper inputs after panic stop");
});

test("P1-01 & P1-02: ComputerDriver forwards self_pids to observe/probe/app calls, and UPS onRevoked triggers ComputerDesk panicStop immediately", async t => {
  const home = mkdtempSync(join(tmpdir(), "c07-c09-computer-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const settings = new ComputerSettings(home);
  settings.setEnabled(true);
  const records = new ComputerRecords(home);
  const state = desktopState({
    bundle_id: "com.apple.TextEdit", name: "TextEdit", pid: 4, active: true, hidden: false, front_pid: 4,
    window: { title: "Notes", frame: [0, 0, 120, 80], window_id: 1, document: "" },
  });
  const seenPayloads: Array<{ op: string; self_pids: unknown }> = [];
  const status = { version: "1", pid: 999, bundle_id: "com.molis.helper", last_synthetic: 0, watching: true, permissions: { accessibility: true, screen_recording: true, input_monitoring: true }, presence: { locked: false, screensaver: false, displays_asleep: false, on_console: true, idle_seconds: 0 } };
  const helper = {
    on: () => () => {},
    ensure: async () => status,
    status: () => status,
    unsupported: () => null,
    problem: () => null,
    ready: true,
    generation: 1,
    async call<T>(op: string, payload?: Record<string, unknown>, _timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
      beforeSend?.();
      onDispatch?.();
      seenPayloads.push({ op, self_pids: payload?.self_pids });
      if (op === "monitor") return { watching: payload?.on === true } as T;
      if (op === "apps.installed" || op === "apps.running") return { apps: [{ bundle_id: state.bundle_id, name: state.name }] } as T;
      if (op === "app.open" || op === "app.state") return state as T;
      if (op === "observe.tree") return { window: { title: "Notes", frame: [0, 0, 120, 80] }, nodes: [{ role: "AXButton", name: "保存", depth: 0, frame: [10, 10, 40, 20] }], truncated: false, menus: [] } as T;
      if (op === "observe.screenshot") return { png: Buffer.from("png").toString("base64"), included_pids: [4], password_fields: 0, masked: 0 } as T;
      if (op === "probe.point") return { window: { id: 1, pid: 4, title: "Notes" }, element: { pid: 4, name: "保存", window_title: "Notes" } } as T;
      if (op === "focused.field") return { name: "", secure: false } as T;
      if (op.startsWith("input.")) return { done: true } as T;
      throw new Error(op);
    },
  };
  let revokeListener: ((event: PermissionRevokedEvent) => void) | undefined;
  const desk = new ComputerDesk({
    helper,
    settings,
    records,
    selfPids: () => [42424, 53535],
    onRevoked: listener => { revokeListener = listener; return () => { revokeListener = undefined; }; },
  });
  t.after(() => desk.close());

  const surface = desk.driver();
  const ctx = surfaceContext("revocation-session");
  await performSurface(surface, { what: "app", app: state.bundle_id }, ctx);
  await observeSurface(surface, "accessibility-tree", ctx);
  await observeSurface(surface, "screenshot", ctx);
  await performSurface(surface, POINT, ctx);

  for (const op of ["app.state", "observe.tree", "observe.screenshot", "probe.point", "input.pointer"]) {
    const entry = seenPayloads.find(item => item.op === op);
    assert.ok(entry, `helper op ${op} was called`);
    assert.ok(Array.isArray(entry!.self_pids) && (entry!.self_pids as number[]).includes(42424) && (entry!.self_pids as number[]).includes(53535),
      `P1-01: ${op} must forward self_pids to native helper`);
  }

  // Revoking active desktop_app:* triggers panicStop() immediately (`C-09`).
  assert.ok(revokeListener, "ComputerDesk subscribed to UPS onRevoked");
  revokeListener!({
    scopeKey: "home",
    subjectKey: "desktop_app:com.apple.TextEdit",
    capability: capability.operateSurface,
    grantId: "g-app",
  });
  assert.equal(desk.state().control.mode, "taken-over", "C-09: revoking active target app triggers immediate panicStop");
  await assert.rejects(() => performSurface(surface, POINT, ctx), (error: unknown) => isRefused(error) && error.refusal === "person-present");

  // Re-acquiring and revoking `operate:computer` also triggers panicStop() immediately (`C-09`).
  desk.handBack();
  assert.equal(desk.state().control.mode, "assistant");
  revokeListener!({
    scopeKey: "home",
    subjectKey: "assistant",
    capability: capability.operateComputer,
    grantId: "g-computer",
  });
  assert.equal(desk.state().control.mode, "taken-over", "C-09: revoking operate:computer triggers immediate panicStop");
});

test("S-computer-action-risk C-08 D9: AI risk assessment judges Japanese send, icon-only buttons, unlisted messaging apps, safe scroll/reversible clicks, and fails closed when uncertain, malformed, or unavailable", async t => {
  const home = mkdtempSync(join(tmpdir(), "c08-desktop-risk-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const makeDesk = (options: {
    app: { bundle_id: string; name: string; title: string };
    element?: { name?: string; role?: string; fingerprint?: string; name_truncated?: boolean };
    assessActionRisk?: DesktopActionRiskAssessor;
  }): DeskContext => {
    const pid = 4, frame: [number, number, number, number] = [0, 0, 800, 600];
    const state = desktopState({
      bundle_id: options.app.bundle_id, name: options.app.name, pid, active: true, hidden: false, front_pid: pid,
      window: { title: options.app.title, frame, window_id: 1, document: "" },
    });
    const target = { bundle_id: state.bundle_id, name: state.name, pid, verdict: { tier: "ask" as const, reason: "", built_in: true } };
    const element = {
      pid,
      name: options.element?.name ?? "",
      role: options.element?.role ?? "AXButton",
      fingerprint: options.element?.fingerprint ?? "fp-control-1",
      name_truncated: options.element?.name_truncated ?? false,
      window_title: options.app.title,
    };
    return {
      helper: {
        async call<T>(op: string, _payload?: Record<string, unknown>, _timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
          beforeSend?.(); onDispatch?.();
          if (op === "app.state" || op === "app.open") return state as T;
          if (op === "probe.point") return { window: { id: 1, pid, title: options.app.title }, element } as T;
          if (op === "focused.field") return { name: "Message", secure: false } as T;
          throw new Error(op);
        },
      },
      settings: { forbiddenIds: () => [] },
      target: () => target,
      setTarget: () => undefined,
      takeovers: () => 0,
      assertCurrent: () => undefined,
      assertReady: () => undefined,
      ready: async () => undefined,
      readiness: async () => null,
      mark: () => undefined,
      activity: () => null,
      recordStep: () => undefined,
      emitFrame: () => undefined,
      rememberProduced: () => undefined,
      masked: () => false,
      pauseForPerson: () => undefined,
      pendingPersonMove: () => false,
      changed: () => undefined,
      describeRound: () => undefined,
      noteRun: () => undefined,
      release: () => undefined,
      ...(options.assessActionRisk ? { assessActionRisk: options.assessActionRisk } : {}),
    };
  };

  const assessOn = async (desk: DeskContext, action: HostSurfaceAction, ctx = TEST_CONTEXT) => {
    const surface = new ComputerDriver(desk).surface();
    const expected = await surfaceTarget(surface, ctx);
    return surface.assess!(action, ctx, expected);
  };

  // 1. Capture real prompt formatting, untrusted-data fencing, and no wall-clock kill (`timeoutMs: "until-cancelled"`).
  const capturedCalls: Array<{ prompt: string } & HostTextRequestOptions> = [];
  type Reply = Pick<Awaited<ReturnType<HostTextGeneration>>, "value" | "structured" | "kept">;
  let nextReply: () => Promise<Reply> = async () => ({
    value: JSON.stringify({ verdict: "irreversible", reason: "Clicking '送信' sends a message." }),
    structured: { verdict: "irreversible", reason: "Clicking '送信' sends a message." },
  });
  const fakeGenerate: HostTextGeneration = async (prompt, request) => {
    capturedCalls.push({ prompt, ...request });
    await request?.beforeDispatch?.();
    const reply = await nextReply();
    return {
      ...reply,
      validateResult() {},
      prompt_includes_cache: false,
      run_ref: { kind: "run", id: "r1", revision: 1 },
      state: "completed",
      configuredModel: "fixture-model",
      reportedModels: ["fixture-model"],
      usage: [],
      attempts: [],
    };
  };
  const assessor = createDesktopActionRiskAssessor(home, () => fakeGenerate);

  // Japanese 「送信」 button: judged irreversible by AI (not reliant on any EN/ZH wordlist), keeps control fingerprint.
  const lineApp = { bundle_id: "jp.naver.line.mac", name: "LINE", title: "Chat" };
  const jpSend = await assessOn(
    makeDesk({ app: lineApp, element: { name: "送信", role: "AXButton", fingerprint: "fp-jp-send" }, assessActionRisk: assessor }),
    POINT,
  );
  assert.equal(jpSend.irreversible, true);
  assert.match(jpSend.why, /送信|send/iu);
  assert.deepEqual(jpSend.pointer, { x: 1, y: 1, fingerprint: "fp-jp-send" });
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0]!.timeoutMs, "until-cancelled", "D8: no hardcoded wall-clock kill");
  assert.equal(capturedCalls[0]!.maxOutputTokens, "model-window");
  assert.equal(capturedCalls[0]!.structured?.name, "desktop_action_risk");
  assert.match(capturedCalls[0]!.prompt, /COMPUTER_RISK_[a-f0-9]{16}/u, "C-05: screen data fenced with random nonce");
  assert.match(capturedCalls[0]!.prompt, /送信/u);

  // Return key in LINE (previously missed by EN/ZH MESSAGING_APP wordlist): judged irreversible by AI.
  nextReply = async () => ({
    value: JSON.stringify({ verdict: "irreversible", reason: "Pressing Return in LINE sends the drafted message." }),
    structured: { verdict: "irreversible", reason: "Pressing Return in LINE sends the drafted message." },
  });
  const lineEnter = await assessOn(makeDesk({ app: lineApp, assessActionRisk: assessor }), { what: "key", keys: ["Return"] });
  assert.equal(lineEnter.irreversible, true);
  assert.match(lineEnter.why, /LINE|sends/iu);

  // Icon-only button (empty label, valid fingerprint): fails closed immediately without calling AI and keeps fingerprint.
  const beforeIconCalls = capturedCalls.length;
  const iconButton = await assessOn(
    makeDesk({ app: lineApp, element: { name: "", role: "AXButton", fingerprint: "fp-icon-only" }, assessActionRisk: assessor }),
    POINT,
  );
  assert.equal(iconButton.irreversible, true);
  assert.deepEqual(iconButton.pointer, { x: 1, y: 1, fingerprint: "fp-icon-only" });
  assert.equal(capturedCalls.length, beforeIconCalls, "icon-only unlabeled button fails closed immediately");

  // Clearly safe viewport primitives (`scroll`, `hover`, `wait`): reversible with 0 AI calls.
  const beforeSafeCalls = capturedCalls.length;
  for (const action of [
    { what: "scroll", x: 10, y: 10, dx: 0, dy: 120 } as HostSurfaceAction,
    { what: "hover", x: 10, y: 10 } as HostSurfaceAction,
    { what: "wait", ms: 200 } as HostSurfaceAction,
  ]) {
    const verdict = await assessOn(makeDesk({ app: lineApp, assessActionRisk: assessor }), action);
    assert.equal(verdict.irreversible, false, action.what);
  }
  assert.equal(capturedCalls.length, beforeSafeCalls, "scroll/hover/wait need no model call");

  // File transfers (`upload`, `download`): unconditionally irreversible with 0 AI calls.
  for (const action of [
    { what: "upload", from: ["/tmp/doc.pdf"] } as HostSurfaceAction,
    { what: "download", to: ["out.pdf"] } as HostSurfaceAction,
  ]) {
    const verdict = await assessOn(makeDesk({ app: lineApp, assessActionRisk: assessor }), action);
    assert.equal(verdict.irreversible, true, action.what);
  }
  assert.equal(capturedCalls.length, beforeSafeCalls, "upload/download are unconditionally irreversible");

  // Benign reversible click judged `"reversible"` by AI -> returns `{ irreversible: false, pointer }`.
  nextReply = async () => ({
    value: "Unused model text",
    structured: { verdict: "reversible", reason: "Switches local folder tab without side effects." },
  });
  const tabClick = await assessOn(
    makeDesk({ app: lineApp, element: { name: "Unread", role: "AXTab", fingerprint: "fp-tab" }, assessActionRisk: assessor }),
    POINT,
  );
  assert.equal(tabClick.irreversible, false);
  assert.deepEqual(tabClick.pointer, { x: 1, y: 1, fingerprint: "fp-tab" });

  // Uncertain, malformed, model-error, and unavailable model -> ALL fail closed (`irreversible: true`).
  const ok = makeDesk({ app: lineApp, element: { name: "OK", fingerprint: "fp-ok" }, assessActionRisk: assessor });
  const reason = "Generic button label could confirm an external action.";
  nextReply = async () => ({ value: "", structured: { verdict: "uncertain", reason } });
  const uncertain = await assessOn(ok, POINT);
  assert.equal(uncertain.irreversible, true);
  assert.equal(uncertain.why, reason);

  nextReply = async () => ({ value: "" });
  const malformed = await assessOn(ok, POINT);
  assert.equal(malformed.irreversible, true);
  assert.ok(malformed.why);
  const text = JSON.stringify({ verdict: "reversible", reason: "local tab" });
  for (const reply of [
    { value: text }, { value: `\`\`\`json\n${text}\n\`\`\`` },
    { value: text, kept: "cancelled" }, { value: text, kept: "truncated" },
    { value: "", structured: { verdict: "reversible", reason: "  " } },
  ] satisfies Reply[]) {
    nextReply = async () => reply;
    assert.deepEqual(await assessOn(ok, POINT), malformed);
  }
  for (const error of [new Error("network unavailable"), new ActionError("actions.timeout", "model timed out", { text_key: "" })]) {
    nextReply = async () => { throw error; };
    assert.deepEqual(await assessOn(ok, POINT), malformed);
  }

  const unavailableAssessor = createDesktopActionRiskAssessor(home, () => undefined);
  assert.equal((await assessOn(makeDesk({ app: lineApp, element: { name: "OK", fingerprint: "fp-ok" }, assessActionRisk: unavailableAssessor }), POINT)).irreversible, true);
  assert.equal((await assessOn(makeDesk({ app: lineApp, element: { name: "OK", fingerprint: "fp-ok" } }), POINT)).irreversible, true, "missing assessor fails closed");

  // C-09: revocation / authority failure during AI risk assessment propagates (never converted into an approval card).
  let allowed = true;
  const revokingCtx = {
    session_id: "s-revoke",
    beforeEffect() { if (!allowed) throw new ActionError("actions.forbidden", "revoked during risk check", { text_key: "" }); },
    assertCurrent() { if (!allowed) throw new ActionError("actions.forbidden", "revoked during risk check", { text_key: "" }); },
  };
  nextReply = async () => {
    allowed = false;
    return { value: "", structured: { verdict: "reversible", reason: "late reply" } };
  };
  await assert.rejects(
    () => assessOn(makeDesk({ app: lineApp, element: { name: "Tab", fingerprint: "fp-tab" }, assessActionRisk: assessor }), POINT, revokingCtx),
    (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden",
  );

  // A caller cancelling during the last authority check also stops a checked reversible verdict.
  const controller = new AbortController();
  let answered = false;
  nextReply = async () => {
    answered = true;
    return { value: "", structured: { verdict: "reversible", reason: "local tab" } };
  };
  await assert.rejects(assessor({ action: POINT, app: lineApp, window_title: lineApp.title }, {
    signal: controller.signal, beforeDispatch: async () => { if (answered) controller.abort(); },
  }), { name: "AbortError" });
});

test("S-computer-action-risk C-08 D9: the Host checks the verdict schema and the round record keeps a rejected answer whole", async t => {
  const home = mkdtempSync(join(tmpdir(), "desktop-risk-record-"));
  const adapter = await createPrologueNodeAdapter({ storageRoot: join(home, "runtime"), permissions: testPermissionService(),
    boardPermission: sameProjectBoards, app: { appId: "io.molis.desktop-risk.test", appVersion: "1.0.0" },
    modelConfiguration: async () => { throw new Error("unused"); } });
  t.after(async () => { await adapter.close(); rmSync(home, { recursive: true, force: true }); });
  const reversible = { verdict: "reversible", reason: "Moves focus to the next tab." };
  let response = () => cogniaScriptedResponse({ name: "submit_answer", input: reversible });
  const endpoint = await loopbackModel(t, () => response());
  const generate = hostTextGeneration({ homeDirectory: home, resolveInference: async () => adapter.inference,
    env: { MOLIS_WORK_TEXT_BASE_URL: new URL(endpoint).origin, MOLIS_WORK_TEXT_MODEL: "fixture", MOLIS_WORK_TEXT_API_KEY: "fixture" } });
  const records = new ComputerRecords(home);
  const round = records.start({ session_id: "risk", run_id: null, project_id: null, goal: "Switch tabs" });
  const surface = new ComputerDriver({
    ...guardedDesk({ bundle_id: "com.apple.TextEdit", name: "TextEdit", title: "Notes" }),
    assessActionRisk: createDesktopActionRiskAssessor(home, () => generate),
    recordStep: step => { records.step(round.id, step); },
  }).surface();
  const ctx = surfaceContext(round.session_id);
  const target = await surfaceTarget(surface, ctx);
  const assess = () => surface.assess!({ what: "key", keys: ["Tab"] }, ctx, target);
  assert.equal((await assess()).irreversible, false);
  assert.deepEqual(records.get(round.id)!.steps, []);

  const prose = `Here is my assessment.\n${JSON.stringify(reversible)}\n${"The window context is incomplete. ".repeat(12)}Please confirm.`;
  for (const raw of [JSON.stringify({ verdict: "reversible" }), JSON.stringify({ ...reversible, reason: "" }),
    JSON.stringify({ ...reversible, verdict: "safe" }), prose]) {
    response = () => cogniaScriptedResponse(undefined, raw);
    const assessment = await assess();
    assert.equal(assessment.irreversible, true);
    assert.ok(assessment.why);
    const note = records.get(round.id)!.steps.at(-1);
    assert.equal(note?.kind, "note");
    assert.ok(note.summary.endsWith(raw), "the record retains the model's entire reply, including its last line");
  }
});

test("P1-27 C-03 S-25: desktop upload and download enforce sensitive path floor and realpath/O_NOFOLLOW symlink checks", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "c03-desktop-io-")));
  const oldHome = process.env.HOME;
  const oldMolisHome = process.env.MOLIS_WORK_HOME;
  const fakeMolisHome = join(root, "custom-molis-home");
  process.env.HOME = root;
  process.env.MOLIS_WORK_HOME = fakeMolisHome;
  t.after(() => {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (oldMolisHome === undefined) delete process.env.MOLIS_WORK_HOME; else process.env.MOLIS_WORK_HOME = oldMolisHome;
    rmSync(root, { recursive: true, force: true });
  });

  const downloads = join(root, "Downloads");
  const docs = join(root, "Documents");
  const sshDir = join(root, ".ssh");
  const gitDir = join(root, "repo", ".git");
  const defaultMolis = join(root, ".molis-work");
  for (const dir of [downloads, docs, sshDir, gitDir, defaultMolis, fakeMolisHome]) mkdirSync(dir, { recursive: true });

  const safeDoc = join(docs, "report.txt");
  const sshKey = join(sshDir, "id_rsa");
  const envFile = join(docs, ".env");
  const gitConfig = join(gitDir, "config");
  const defaultStore = join(defaultMolis, "secrets.json");
  const customStore = join(fakeMolisHome, "catalog.db");
  writeFileSync(safeDoc, "safe report body", "utf8");
  writeFileSync(sshKey, "PRIVATE KEY", "utf8");
  writeFileSync(envFile, "API_KEY=secret", "utf8");
  writeFileSync(gitConfig, "[core]", "utf8");
  writeFileSync(defaultStore, "{}", "utf8");
  writeFileSync(customStore, "sqlite", "utf8");

  const symlinkToSecret = join(docs, "innocent-link.txt");
  symlinkSync(sshKey, symlinkToSecret);
  const symlinkToSafe = join(docs, "safe-link.txt");
  symlinkSync(safeDoc, symlinkToSafe);
  const symlinkDir = join(root, "link-dir");
  symlinkSync(docs, symlinkDir);
  const viaSymlinkDir = join(symlinkDir, "report.txt");
  const danglingDownload = join(downloads, "dangling.txt");
  symlinkSync(join(docs, "nonexistent.txt"), danglingDownload);

  const toSegments = (filePath: string) => filePath.split(sep).filter(Boolean);
  const givenFiles: string[] = [];
  let windowDoc = safeDoc;

  const makeTransferDesk = (): DeskContext => {
    const pid = 4;
    const frame: [number, number, number, number] = [0, 0, 800, 600];
    const target = { bundle_id: "com.apple.TextEdit", name: "TextEdit", pid, verdict: { tier: "ask" as const, reason: "", built_in: true } };
    return {
      helper: {
        async call<T>(op: string, payload?: Record<string, unknown>, _timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
          beforeSend?.();
          onDispatch?.();
          if (op === "app.state" || op === "app.open") {
            return desktopState({
              bundle_id: target.bundle_id, name: target.name, pid, active: true, hidden: false, front_pid: pid,
              window: { title: "Notes", frame, window_id: 1, document: windowDoc },
            }) as T;
          }
          if (op === "apps.installed" || op === "apps.running") return { apps: [{ bundle_id: target.bundle_id, name: target.name }] } as T;
          if (op === "observe.screenshot") return { png: Buffer.from("png").toString("base64"), included_pids: [pid], password_fields: 0, masked: 0 } as T;
          if (op === "observe.tree") return { window: { title: "Notes", frame }, nodes: [], truncated: false, menus: [] } as T;
          if (op === "document") return { path: windowDoc } as T;
          if (op === "file.give") {
            givenFiles.push(String(payload?.path ?? ""));
            return { accepted: true } as T;
          }
          throw new Error(op);
        },
      },
      settings: { forbiddenIds: () => [] },
      target: () => target,
      setTarget: () => undefined,
      takeovers: () => 0,
      assertCurrent: () => undefined,
      assertReady: () => undefined,
      ready: async () => undefined,
      readiness: async () => null,
      mark: () => undefined,
      activity: () => null,
      recordStep: () => undefined,
      emitFrame: () => undefined,
      rememberProduced: () => undefined,
      masked: () => false,
      pauseForPerson: () => undefined,
      pendingPersonMove: () => false,
      changed: () => undefined,
      describeRound: () => undefined,
      noteRun: () => undefined,
      release: () => undefined,
    };
  };

  // 1. Upload refuses C-03 sensitive paths, traversal, file symlinks, and symlinked parent directories.
  for (const blocked of [
    toSegments(sshKey),
    toSegments(envFile),
    toSegments(gitConfig),
    toSegments(defaultStore),
    toSegments(customStore),
    toSegments(symlinkToSecret),
    toSegments(symlinkToSafe),
    toSegments(viaSymlinkDir),
    [...toSegments(docs), "..", ".ssh", "id_rsa"],
  ]) {
    await assert.rejects(
      () => acted(makeTransferDesk(), { what: "upload", from: blocked }),
      refusedBy(blocked.includes("..") ? "workbench.computer.error.file-path" : [symlinkToSecret, symlinkToSafe, viaSymlinkDir].includes(join(sep, ...blocked)) ? "workbench.computer.error.link" : "workbench.computer.error.protected"),
      `upload must refuse ${blocked.join("/")}`,
    );
  }
  assert.deepEqual(givenFiles, [], "no refused upload may reach file.give");

  // Legitimate non-sensitive regular file upload succeeds and passes canonical realpath.
  await acted(makeTransferDesk(), { what: "upload", from: toSegments(safeDoc) });
  assert.deepEqual(givenFiles, [safeDoc]);

  // 2. Download refuses sensitive window documents, symlinked documents, traversal, sensitive target names, and dangling symlink targets.
  for (const badDoc of [sshKey, envFile, gitConfig, customStore, symlinkToSecret, symlinkToSafe]) {
    windowDoc = badDoc;
    await assert.rejects(
      () => acted(makeTransferDesk(), { what: "download", to: ["exported.txt"] }),
      refusedBy([symlinkToSecret, symlinkToSafe].includes(badDoc) ? "workbench.computer.error.link" : "workbench.computer.error.protected"),
      `download must refuse window document ${badDoc}`,
    );
  }

  windowDoc = safeDoc;
  await assert.rejects(() => acted(makeTransferDesk(), { what: "download", to: ["..", "escaped.txt"] }), refusedBy("workbench.computer.error.file-path"));
  await assert.rejects(() => acted(makeTransferDesk(), { what: "download", to: [".env"] }), refusedBy("workbench.computer.error.protected"));
  await assert.rejects(() => acted(makeTransferDesk(), { what: "download", to: ["dangling.txt"] }), refusedBy("workbench.computer.error.link"));
  await assert.rejects(() => acted(makeTransferDesk(), { what: "download", to: toSegments(join(docs, "outside.txt")) }), refusedBy("workbench.computer.error.downloads"));

  // Legitimate regular document downloads cleanly into Downloads via fd copy, and never overwrites an existing file.
  await acted(makeTransferDesk(), { what: "download", to: ["exported.txt"] });
  assert.equal(readFileSync(join(downloads, "exported.txt"), "utf8"), "safe report body");
  await assert.rejects(() => acted(makeTransferDesk(), { what: "download", to: ["exported.txt"] }), { code: "computer.file_exists", text_key: "workbench.computer.error.file-exists", text_args: { name: "exported.txt" } });

  // 3. Case-variant `.MOLIS-WORK` / custom `MOLIS_WORK_HOME` on case-insensitive FS (macOS/Windows) and symlinked-HOME when MOLIS_WORK_HOME is unset.
  if (process.platform === "darwin" || process.platform === "win32") {
    const upperDefaultStore = join(root, ".MOLIS-WORK", "secrets.json");
    const upperCustomStore = join(root, "CUSTOM-MOLIS-HOME", "catalog.db");
    for (const caseVariant of [upperDefaultStore, upperCustomStore]) {
      await assert.rejects(
        () => acted(makeTransferDesk(), { what: "upload", from: toSegments(caseVariant) }),
        refusedBy("workbench.computer.error.protected"),
        `upload must refuse case-variant protected path ${caseVariant}`,
      );
      windowDoc = caseVariant;
      await assert.rejects(
        () => acted(makeTransferDesk(), { what: "download", to: ["case-variant-export.txt"] }),
        refusedBy("workbench.computer.error.protected"),
        `download must refuse case-variant window document ${caseVariant}`,
      );
    }
  }

  // Symlinked HOME with MOLIS_WORK_HOME unset: passing the canonical realpath of `<realHome>/.molis-work/...` is still blocked.
  const realUserHome = join(root, "real-user-home");
  const realUserDownloads = join(realUserHome, "Downloads");
  const realUserMolis = join(realUserHome, ".molis-work");
  mkdirSync(realUserDownloads, { recursive: true });
  mkdirSync(realUserMolis, { recursive: true });
  const realUserSecret = join(realUserMolis, "secrets.json");
  writeFileSync(realUserSecret, "{}", "utf8");
  const symlinkedHome = join(root, "home-symlink");
  symlinkSync(realUserHome, symlinkedHome);
  delete process.env.MOLIS_WORK_HOME;
  process.env.HOME = symlinkedHome;
  await assert.rejects(
    () => acted(makeTransferDesk(), { what: "upload", from: toSegments(realUserSecret) }),
    refusedBy("workbench.computer.error.protected"),
    "upload must refuse canonical <realHome>/.molis-work even when HOME is a symlink and MOLIS_WORK_HOME is unset",
  );
  if (process.platform === "darwin" || process.platform === "win32") {
    const realUpperSecret = join(realUserHome, ".MOLIS-WORK", "secrets.json");
    await assert.rejects(
      () => acted(makeTransferDesk(), { what: "upload", from: toSegments(realUpperSecret) }),
      refusedBy("workbench.computer.error.protected"),
      "upload must refuse case-variant canonical <realHome>/.MOLIS-WORK when HOME is a symlink and MOLIS_WORK_HOME is unset",
    );
  }
  // And download from canonical <realHome>/.molis-work into real HOME/Downloads is also refused (even when HOME itself is canonical).
  process.env.HOME = realUserHome;
  windowDoc = realUserSecret;
  await assert.rejects(
    () => acted(makeTransferDesk(), { what: "download", to: ["symlink-home-export.txt"] }),
    refusedBy("workbench.computer.error.protected"),
    "download must refuse <realHome>/.molis-work when MOLIS_WORK_HOME is unset",
  );
  // Restore HOME = symlinkedHome and verify download from realUserSecret is rejected before touching Downloads too.
  process.env.HOME = symlinkedHome;
  await assert.rejects(
    () => acted(makeTransferDesk(), { what: "download", to: ["symlink-home-export2.txt"] }),
    refusedBy("workbench.computer.error.link"),
    "download must refuse when HOME/Downloads traverses a symlinked HOME",
  );

  // macOS OS-root-symlinked HOME (e.g. raw `/var/folders/...` -> `/private/var/folders/...`) with MOLIS_WORK_HOME unset:
  // `downloadDestination` allows `/var` as an OS root link, so `isProtectedDesktopPath` itself must canonicalize `os.homedir()` and block.
  const rawHome = mkdtempSync(join(tmpdir(), "c03-raw-home-"));
  t.after(() => rmSync(rawHome, { recursive: true, force: true }));
  const canonicalRawHome = realpathSync(rawHome);
  mkdirSync(join(canonicalRawHome, "Downloads"), { recursive: true });
  mkdirSync(join(canonicalRawHome, ".molis-work"), { recursive: true });
  const canonicalRawSecret = join(canonicalRawHome, ".molis-work", "secrets.json");
  writeFileSync(canonicalRawSecret, "{}", "utf8");
  process.env.HOME = rawHome;
  delete process.env.MOLIS_WORK_HOME;
  windowDoc = canonicalRawSecret;
  await assert.rejects(
    () => acted(makeTransferDesk(), { what: "upload", from: toSegments(canonicalRawSecret) }),
    refusedBy("workbench.computer.error.protected"),
    "upload must refuse canonical .molis-work when HOME uses OS root alias and MOLIS_WORK_HOME is unset",
  );
  await assert.rejects(
    () => acted(makeTransferDesk(), { what: "download", to: ["raw-home-export.txt"] }),
    refusedBy("workbench.computer.error.protected"),
    "download must refuse canonical .molis-work when HOME uses OS root alias and MOLIS_WORK_HOME is unset",
  );
});
