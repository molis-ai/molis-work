import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, writeSync } from "node:fs";
import { access, constants, readFile } from "node:fs/promises";
import { request } from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ActionError, ACTION_ERROR_KIND_NAMES, ACTION_ERROR_TEXT_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import { LOOPBACK_BIND_HOST } from "@molis-ai/molis-work-contracts/platform/loopback";
import { actionGatewayHomeId } from "./action-gateway.js";
import { mcpErrors } from "./mcp-authority.js";
import { residentHostOrigin } from "./resident-host-request.js";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH, webHealthProof } from "./web-control-token.js";

export const MCP_WEB_STARTUP_ENV = "MOLIS_WORK_MCP_WEB_STARTUP";
export type EnsureMcpResidentHost = (home: string, origin: string, signal: AbortSignal) => Promise<void>;
export type McpResidentHealth = "absent" | "starting" | "ready" | "pending";

export interface McpResidentHealthReport {
  readonly status: McpResidentHealth;
  /** Signed by the verified installation Host when a personal space transition/retirement is in flight. */
  readonly spaceTransitioning: boolean;
}

interface Attempt { controller: AbortController; promise: Promise<void>; waiters: number }

/** Races a shared in-flight promise against one caller's independent abort signal without leaking listeners. */
export async function waitForAttempt<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const value = await Promise.race([promise, cancelled]);
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** How long one look waits for a listener to answer. Whoever keeps looking looks again; an account connection looks once and waits longer. */
const PROBE_ANSWER_MS = 1_000;

/** Read-only challenge probe returning the verified status plus signed space-transition metadata. */
export async function probeMcpResidentReport(home: string, address: string, signal: AbortSignal, answerMs = PROBE_ANSWER_MS): Promise<McpResidentHealthReport> {
  const origin = residentHostOrigin(address);
  signal.throwIfAborted();
  const challenge = randomBytes(32).toString("base64url");
  const result = await new Promise<{ status: number; proof: string | undefined; body: Buffer } | "pending" | null>((resolve, reject) => {
    const req = request(`${origin}/health?challenge=${challenge}`, { signal, maxHeaderSize: 8192, agent: false, headers: { "x-molis-work-home-id": actionGatewayHomeId(home) } }, response => {
      const length = response.headers["content-length"];
      if (response.headers["transfer-encoding"] !== undefined || typeof length !== "string" || !/^\d+$/.test(length) || Number(length) > 4096) {
        req.destroy(new ActionError("actions.transport_invalid", "Invalid length of the resident service health response", { text_key: "common.error.invalid" })); return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 4096) { req.destroy(new ActionError("actions.transport_invalid", "The resident service health response is too large", { text_key: "common.error.invalid" })); return; }
        chunks.push(chunk);
      });
      response.once("error", reject);
      response.once("end", () => resolve({
        status: response.statusCode ?? 0,
        proof: typeof response.headers["x-molis-work-proof"] === "string" ? response.headers["x-molis-work-proof"] : undefined,
        body: Buffer.concat(chunks),
      }));
    });
    const timer = setTimeout(() => { resolve("pending"); req.destroy(); }, answerMs);
    req.once("close", () => clearTimeout(timer));
    req.once("error", (error: NodeJS.ErrnoException) => {
      if (signal.aborted) reject(signal.reason);
      else if (error.code === "ECONNREFUSED") resolve(null);
      else if (error instanceof ActionError) reject(error);
      else reject(new ActionError("actions.transport_invalid", "The resident service health response is incomplete or invalid", { text_key: "common.error.invalid" }));
    });
    req.end();
  });
  signal.throwIfAborted();
  if (!result) return { status: "absent", spaceTransitioning: false };
  if (result === "pending") return { status: "pending", spaceTransitioning: false };
  let token: string | undefined;
  try { token = (await readFile(path.join(home, WEB_CONTROL_TOKEN_RELATIVE_PATH), { encoding: "utf8", signal })).trim(); }
  catch { signal.throwIfAborted(); /* Missing Home key means this listener cannot be authenticated. */ }
  signal.throwIfAborted();
  if (!token || token.length < 32 || token.length > 512 || /[\r\n\0]/.test(token) || !result.proof || !/^[A-Za-z0-9_-]{43}$/.test(result.proof)) {
    throw new ActionError("actions.transport_invalid", "The listening service failed this Home's health authentication", { text_key: "common.error.invalid" });
  }
  const expected = webHealthProof(token, challenge, result.body);
  const supplied = Buffer.from(result.proof, "base64url");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new ActionError("actions.transport_invalid", "The listening service's Home health signature is invalid", { text_key: "common.error.invalid" });
  }
  let body: unknown;
  try { body = JSON.parse(result.body.toString("utf8")); }
  catch { throw new ActionError("actions.transport_invalid", "Invalid resident service health content", { text_key: "common.error.invalid" }); }
  if (body && typeof body === "object" && "status" in body) {
    const spaceTransitioning = "space_transitioning" in body && body.space_transitioning === true;
    if (result.status === 200 && body.status === "ok" && "desktop_tui" in body && body.desktop_tui === true) {
      return { status: "ready", spaceTransitioning };
    }
    if (result.status === 503 && body.status === "starting") return { status: "starting", spaceTransitioning };
  }
  throw new ActionError("actions.transport_invalid", "Invalid resident service health state", { text_key: "common.error.invalid" });
}

/** Read-only challenge probe. A listener that cannot prove this Home is never a reason to spawn or send credentials. */
export async function probeMcpResident(home: string, address: string, signal: AbortSignal, answerMs?: number): Promise<McpResidentHealth> {
  return (await probeMcpResidentReport(home, address, signal, answerMs)).status;
}

/** Only the MCP startup mode owns this descriptor; an ordinary Web/App caller may have its own fd 3. */
export function finishMcpWebStartup(): void {
  if (process.env[MCP_WEB_STARTUP_ENV] !== "1") return;
  delete process.env[MCP_WEB_STARTUP_ENV];
  try { closeSync(3); }
  catch { /* The private diagnostic descriptor may already have been closed; Host lifetime is independent. */ }
}

/** Private inherited fd 3 carries only a safe code/kind. It is never a health or storage-owner proof. */
export function reportMcpWebStartupFailure(error: unknown): boolean {
  if (process.env[MCP_WEB_STARTUP_ENV] !== "1") return false;
  const code = error instanceof ActionError ? error.code : "actions.service_unavailable";
  const kind = error instanceof ActionError ? ACTION_ERROR_KIND_NAMES.find(value => value === error.kind) ?? "unavailable" : "unavailable";
  try { writeSync(3, JSON.stringify({ code, kind }) + "\n"); }
  catch { /* The MCP may have disconnected. The resident owns its own shutdown. */ }
  finally { finishMcpWebStartup(); }
  return true;
}

/** A detached startup candidate gets one finite readiness period, even after its requesting MCP exits. */
export function watchMcpWebStartup(home: string, origin: string, shutdown: () => void): () => void {
  if (process.env[MCP_WEB_STARTUP_ENV] !== "1") return () => {};
  const controller = new AbortController(), signal = controller.signal;
  let stopped = false;
  const timeout = setTimeout(() => controller.abort(new ActionError("actions.service_unavailable", "Web startup timed out", { text_key: "workbench.mcp-access.error.not-ready" })), 20_000);
  void (async () => {
    while (await probeMcpResident(home, origin, signal) !== "ready") await delay(250, undefined, { signal });
  })().catch(error => {
    if (!stopped) { reportMcpWebStartupFailure(signal.aborted ? signal.reason : error); shutdown(); }
  }).finally(() => clearTimeout(timeout));
  return () => { stopped = true; clearTimeout(timeout); controller.abort(); };
}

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
      catch { throw mcpErrors.startup_entry_missing("Web startup entry missing or not executable", { key: "workbench.mcp-access.error.repair" }); }
      signal.throwIfAborted();
      const child = spawn(command, ["--home", home, "--port", url.port || "80"], {
        cwd: home, shell: false, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe"],
        env: residentEnvironment(home, origin),
      });
      child.unref();
      child.once("error", () => { failure = mcpErrors.startup_failed("Web startup entry missing or not executable", { key: "workbench.mcp-access.error.repair" }); });
      child.once("exit", () => { failure ??= mcpErrors.startup_failed("The Web startup candidate exited without a reusable resident host", { key: "common.error.unavailable" }); });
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
        } catch { failure ??= mcpErrors.startup_failed("The Web startup candidate returned no valid startup status", { key: "common.error.unavailable" }); }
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
    throw failure ?? timedOut();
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
