import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSurfaceContext } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import type { DeskContext } from "./computer-driver.js";
import { tierOf } from "./app-tiers.js";
import { isHelperFailure, refused } from "./computer-errors.js";
import type { ComputerWindowTarget } from "./computer-target.js";

/** All shared desk state and helper responses stay with one exact round; later sessions never supply its authority. */
export function scopedDeskContext(desk: DeskContext, context: HostSurfaceContext, alive: () => void) {
  let dispatches = 0, acknowledged = false;
  let target = desk.target();
  const takeover = desk.takeovers();
  let window: ComputerWindowTarget | null = null;
  const assertCurrent = () => {
    alive(); requireSynchronous(context.assertCurrent()); desk.assertCurrent(context);
    if (desk.target() !== target || desk.takeovers() !== takeover) throw refused("outside-target", "Desktop observation expired", { key: "workbench.computer.error.observation-expired" });
    if (target && desk.settings.forbiddenIds().includes(target.bundle_id)) throw refused("outside-target", "User blocked application", { key: "workbench.computer.error.blocked" });
  };
  const use = <T>(read: () => T): T => { assertCurrent(); return read(); };
  const noteCompleted = () => { acknowledged = true; };
  const ctx: DeskContext = {
    assertCurrent, assertReady: () => { assertCurrent(); desk.assertReady(context); },
    helper: { async call<T>(op: string, params: Record<string, unknown> = {}, timeout?: number, beforeSend?: () => void, onDispatch?: () => void): Promise<T> {
      assertCurrent();
      const guard = () => {
        assertCurrent(); desk.assertReady(context);
        if (op === "app.open" && (typeof params.bundle_id !== "string" || tierOf({ bundle_id: params.bundle_id, name: params.bundle_id }, desk.settings.forbiddenIds()).tier === "forbidden")) throw refused("outside-target", "User blocked application", { key: "workbench.computer.error.blocked" });
        requireSynchronous(beforeSend?.()); assertCurrent();
      };
      let sent = false;
      const syntheticInput = op.startsWith("input.") || op === "file.give";
      const input = syntheticInput || op === "app.open";
      const usesWindow = input || op.startsWith("observe.") || op === "focused.field" || op === "probe.point" || op === "document";
      const withSelfPids = desk.selfPids && params.self_pids === undefined && (usesWindow || op === "app.state")
        ? { ...params, self_pids: desk.selfPids() }
        : params;
      const wire = usesWindow ? { ...withSelfPids, expected_window: window } : withSelfPids;
      const result = await desk.helper.call<T>(op, wire, timeout, guard, () => {
        if (input) { assertCurrent(); dispatches++; sent = true; }
        requireSynchronous(onDispatch?.());
      }).catch(error => {
        if (sent && isHelperFailure(error) && error.partial !== true && (error.partial === false
          || ["landing.covered", "capture.password", "field.password", "field.none", "presence.unavailable"].includes(error.code)
          || error.code.startsWith("permission."))) dispatches--;
        throw error;
      });
      if (sent) {
        if (typeof result !== "object" || result === null || !(op === "app.open" ? "bundle_id" in result && result.bundle_id === params.bundle_id
          : op === "file.give" ? "accepted" in result && result.accepted === true : "done" in result && result.done === true)) {
          throw refused("driver-unavailable", "Desktop action outcome unknown", { key: "workbench.computer.error.check-result" }, true);
        }
        // The exact request already finished. Its acknowledgment is a receipt, not authority to read or write again.
        if (op === "app.open") dispatches--;
        else noteCompleted();
      }
      guard(); return result;
    } },
    settings: { forbiddenIds: () => use(() => desk.settings.forbiddenIds()) },
    target: () => use(() => desk.target()), setTarget: next => { assertCurrent(); desk.setTarget(next); target = desk.target(); },
    takeovers: () => use(() => desk.takeovers()),
    ready: async () => { assertCurrent(); await context.beforeEffect(); assertCurrent(); await desk.ready(context); assertCurrent(); },
    readiness: async () => { assertCurrent(); const result = await desk.readiness(context); assertCurrent(); return result; },
    noteRepeats: count => use(() => desk.noteRepeats?.(count)),
    mark: (summary, point) => use(() => desk.mark(summary, point)), activity: () => use(() => desk.activity()),
    recordStep: (step, png) => use(() => desk.recordStep(step, png)), emitFrame: png => use(() => desk.emitFrame(png)),
    rememberProduced: png => use(() => desk.rememberProduced(png)), masked: bytes => use(() => desk.masked(bytes)),
    pauseForPerson: () => use(() => desk.pauseForPerson()), pendingPersonMove: () => use(() => desk.pendingPersonMove()),
    changed: () => use(() => desk.changed()), noteCompleted,
    describeRound: (_context, metadata) => use(() => desk.describeRound(context, metadata)),
    noteRun: (_context, runId) => use(() => desk.noteRun(context, runId)),
    release: (_context, ended) => desk.release(context, ended),
    ...(desk.now ? { now: () => use(() => desk.now!()) } : {}),
    ...(desk.selfPids ? { selfPids: () => use(() => desk.selfPids!()) } : {}),
    ...(desk.assessActionRisk ? {
      assessActionRisk: async (input, options) => {
        assertCurrent();
        const verdict = await desk.assessActionRisk!(input, {
          ...(options?.signal ? { signal: options.signal } : {}),
          beforeDispatch: async () => {
            assertCurrent();
            await options?.beforeDispatch?.();
            assertCurrent();
          },
        });
        assertCurrent();
        return verdict;
      },
    } : {}),
  };
  return { ctx, assertCurrent, dispatches: () => dispatches, acknowledged: () => acknowledged,
    useWindow(expected: ComputerWindowTarget | null) { assertCurrent(); window = expected; },
  };
}
