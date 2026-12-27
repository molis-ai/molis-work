import { desktopState, performSurface, surfaceContext } from "./fixtures/surface-target.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { HostSurfaceAction, HostSurfaceRoundEnd } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { ComputerSettings } from "@molis-ai/molis-work-app-local-host/testing";
import { ComputerDesk, ComputerRecords } from "@molis-ai/molis-work-service-computer";

const presence = { locked: false, screensaver: false, displays_asleep: false, on_console: true, idle_seconds: 0 };
const permissions = { accessibility: true, screen_recording: true, input_monitoring: true };

function endedRound(window: { title: string; document?: string }) {
  const home = mkdtempSync(path.join(tmpdir(), "cu-done-"));
  const settings = new ComputerSettings(home);
  settings.setEnabled(true);
  const records = new ComputerRecords(home);
  const state = desktopState({ bundle_id: "com.apple.TextEdit", name: "TextEdit", pid: 4, active: true, hidden: false, front_pid: 4,
    window: { title: window.title, frame: [0, 0, 120, 80] as [number, number, number, number], window_id: 1, document: window.document ?? "" } });
  const desk = new ComputerDesk({
    settings, records,
    helper: {
      on: () => () => undefined, ready: true, generation: 1, unsupported: () => null, problem: () => null,
      status: () => ({ version: "test", pid: 1, bundle_id: "test.helper", permissions, presence, watching: false, last_synthetic: 0 }),
      ensure: async () => ({ version: "test", pid: 1, bundle_id: "test.helper", permissions, presence, watching: false, last_synthetic: 0 }),
      call: async <T>(op: string, params?: Record<string, unknown>, _timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> => {
        beforeSend?.(); onDispatch?.();
        if (op === "monitor") return { watching: params?.on === true } as T;
        if (op === "file.give") return { accepted: true } as T;
        if (op === "input.menu") return { done: true } as T;
        if (op === "apps.installed" || op === "apps.running") return { apps: [{ bundle_id: state.bundle_id, name: state.name }] } as T;
        if (op === "app.open" || op === "app.state") return state as T;
        if (op === "observe.screenshot") return { png: Buffer.from("window").toString("base64"), included_pids: [4], password_fields: 0, masked: 0 } as T;
        if (op === "observe.tree") return { window: { title: state.window.title, frame: state.window.frame }, nodes: [{ role: "AXButton", name: "保存", depth: 0, frame: [10, 10, 40, 20] }], truncated: false, menus: [] } as T;
        throw new Error(op);
      },
    },
  });
  return { home, desk, records };
}

async function finishRound(goal: string, window: { title: string; document?: string }, actions: readonly HostSurfaceAction[], ended: HostSurfaceRoundEnd | null = "completed") {
  const round = endedRound(window);
  try {
    const driver = round.desk.driver();
    const context = surfaceContext("sess-molis");
    driver.describeRound!(context, { run_id: "run-1", project_id: null, goal });
    for (const action of actions) await performSurface(driver, action, context);
    const id = round.desk.state().record_id;
    assert.ok(id);
    // null: a Host that releases without saying how the run ended.
    await driver.release?.(context, ended ?? undefined);
    return round.records.get(id);
  } finally {
    round.desk.close();
    rmSync(round.home, { recursive: true, force: true });
  }
}

// BM-1166: the record says how the run ended. A goal written as "窗口：/文件：/记录：" lines is the person's wording, not a
// checklist the Host grades: a finished run is never turned into a failure because a line it names was not seen.
test("BM-1166 a finished desktop round is recorded as completed, whatever its goal names", async () => {
  for (const goal of ["窗口：备忘录\n文件：笔记.txt\n记录：已保存", "打开备忘录", ""]) {
    const done = await finishRound(goal, { title: "未命名" }, [{ what: "app", app: "com.apple.TextEdit" }]);
    assert.equal(done?.outcome, "completed", goal);
    assert.equal(done?.goal, goal);
  }
});

// ACL-09: a round that was stopped, or whose run failed, keeps that outcome (review F-16).
test("a stopped round is recorded as stopped and a failed run as failed", async () => {
  const stopped = await finishRound("窗口：备忘录", { title: "备忘录" }, [{ what: "app", app: "com.apple.TextEdit" }], "stopped");
  assert.equal(stopped?.outcome, "stopped");
  const failed = await finishRound("窗口：备忘录", { title: "备忘录" }, [{ what: "app", app: "com.apple.TextEdit" }], "failed");
  assert.equal(failed?.outcome, "failed");
  // A Host that releases without saying how the run ended is not taken as a finished task.
  const unsaid = await finishRound("窗口：备忘录", { title: "备忘录" }, [{ what: "app", app: "com.apple.TextEdit" }], null);
  assert.equal(unsaid?.outcome, "stopped");
});
