import { spawn } from "node:child_process";
import { access, constants } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ActionError, ACTION_ERROR_KIND_NAMES, ACTION_ERROR_TEXT_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOOPBACK_BIND_HOST } from "@molis-ai/molis-work-contracts/platform/loopback";
import { mcpErrors } from "./mcp-errors.js";
import { probeMcpResident } from "./mcp-resident-health.js";
import { residentHostOrigin } from "./resident-host-request.js";

const errors = mcpErrors;
export const MCP_WEB_STARTUP_ENV = "MOLIS_WORK_MCP_WEB_STARTUP";
export type EnsureMcpResidentHost = (home: string, origin: string, signal: AbortSignal) => Promise<void>;
interface Attempt { controller: AbortController; promise: Promise<void>; waiters: number }

/** Only the installed stdio composition opts in. No database, ownership proof, PATH lookup, shell or service registration. */
export function createMcpResidentStarter(): { ensure: EnsureMcpResidentHost; close(): void } {
  const pending = new Map<string, Attempt>();
  let closed = false;
  return {
    async ensure(home, address, signal) {
      signal.throwIfAborted();
      if (closed) throw new ActionError("actions.cancelled", "The MCP startup wait was closed", { text_key: "common.error.cancelled" });
      const origin = residentHostOrigin(address), url = new URL(origin);
      if (!home || !path.isAbsolute(home)) throw new ActionError("actions.home_required", "MCP auto-start needs an explicit absolute Home", { text_key: "common.error.invalid" });
      if (url.port === "0") throw new ActionError("actions.transport_invalid", "MCP auto-start does not allow random port 0", { text_key: "common.error.invalid" });
      const key = `${path.resolve(home)}\n${origin}`;
      let attempt = pending.get(key);
      if (!attempt) {
        const controller = new AbortController();
        attempt = { controller, promise: startResident(home, origin, controller), waiters: 0 };
        pending.set(key, attempt);
        const current = attempt;
        void current.promise.finally(() => { if (pending.get(key) === current) pending.delete(key); }).catch(() => { /* The waiters receive the same failure. */ });
      }
      attempt.waiters++;
      try { await waitForAttempt(attempt.promise, signal); }
      finally {
        if (--attempt.waiters === 0) {
          attempt.controller.abort(new ActionError("actions.cancelled", "Nobody is waiting for this MCP startup any more", { text_key: "common.error.cancelled" }));
          if (pending.get(key) === attempt) pending.delete(key);
        }
      }
    },
    close() {
      closed = true;
      for (const attempt of pending.values()) attempt.controller.abort(new ActionError("actions.cancelled", "The MCP entry has closed", { text_key: "common.error.cancelled" }));
      pending.clear();
    },
  };
}

async function waitForAttempt(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try { await Promise.race([promise, cancelled]); signal.throwIfAborted(); }
  finally { signal.removeEventListener("abort", abort); }
}

async function startResident(home: string, origin: string, controller: AbortController): Promise<void> {
  const deadline = performance.now() + 20_000, signal = controller.signal;
  let failure: ActionError | undefined;
  const timedOut = () => new ActionError("actions.service_unavailable", "Resident service startup timed out", { text_key: "workbench.mcp-access.error.not-ready" });
  const timeout = setTimeout(() => controller.abort(failure ?? timedOut()), 20_000);
  let statusPipe: ReturnType<typeof spawn>["stdio"][number] | undefined;
  try {
    let health = await probeMcpResident(home, origin, signal);
    if (health === "ready") return;
    if (health === "absent") {
      const url = new URL(origin);
      if (url.hostname !== LOOPBACK_BIND_HOST) throw new ActionError("actions.service_unavailable", "Web launcher does not support this loopback address", { text_key: "common.error.unavailable" });
      const command = path.join(home, "bin", "molis-work-web");
      try { await access(command, constants.X_OK); }
      catch { throw errors.startup_entry_missing("Web startup entry missing or not executable", { key: "workbench.mcp-access.error.repair" }); }
      signal.throwIfAborted();
      const child = spawn(command, ["--home", home, "--port", url.port || "80"], {
        cwd: home, shell: false, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe"],
        env: residentEnvironment(home, origin),
      });
      child.unref();
      child.once("error", () => { failure = errors.startup_failed("Web startup entry missing or not executable", { key: "workbench.mcp-access.error.repair" }); });
      child.once("exit", () => { failure ??= errors.startup_failed("The Web startup candidate exited without a reusable resident host", { key: "common.error.unavailable" }); });
      statusPipe = child.stdio[3];
      let buffered = "";
      statusPipe?.on("data", (chunk: Buffer) => {
        buffered += chunk.toString("utf8");
        if (buffered.length > 1024) { statusPipe?.destroy(); return; }
        const newline = buffered.indexOf("\n");
        if (newline < 0) return;
        try {
          const status: unknown = JSON.parse(buffered.slice(0, newline));
          if (status && typeof status === "object" && "code" in status && typeof status.code === "string"
            && /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/.test(status.code) && "kind" in status) {
            const kind = ACTION_ERROR_KIND_NAMES.find(value => value === status.kind);
            if (kind) failure = new ActionError(status.code, "Web startup candidate refused", { kind, text_key: ACTION_ERROR_TEXT_KEYS[kind] });
          }
        } catch { failure ??= errors.startup_failed("The Web startup candidate returned no valid startup status", { key: "common.error.unavailable" }); }
        statusPipe?.destroy();
      });
      statusPipe?.on("error", () => { /* Child status is diagnostic; only authenticated HTTP proves readiness. */ });
    }
    while (performance.now() < deadline) {
      await delay(Math.min(250, deadline - performance.now()), undefined, { signal });
      health = await probeMcpResident(home, origin, signal);
      if (health === "ready") return;
      // A busy candidate can have lost to another MCP; wait for that owner rather than starting again.
      if (failure && failure.code !== "storage.owner.busy" && health === "absent") throw failure;
    }
    throw failure ?? new ActionError("actions.service_unavailable", "Resident service startup timed out", { text_key: "workbench.mcp-access.error.not-ready" });
  } catch (error) { if (signal.aborted) throw signal.reason; throw error; }
  finally { clearTimeout(timeout); statusPipe?.destroy(); }
}

function residentEnvironment(home: string, origin: string): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  // The installed Node entry needs executable lookup, user files, locale and temporary/time settings, not client config.
  for (const [key, value] of Object.entries(process.env)) {
    if (["PATH", "HOME", "LANG", "TMPDIR", "TZ"].includes(key) || key.startsWith("LC_")) environment[key] = value;
  }
  return { ...environment, MOLIS_WORK_HOME: home, MOLIS_WORK_WEB_URL: origin, PWD: home, [MCP_WEB_STARTUP_ENV]: "1" };
}
