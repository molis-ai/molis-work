import { accessSync, constants } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { WebSocket } from "ws";
import { ACTION_ERROR_TEXT_KEYS, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentRoundOver, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { COMPUTER_SOCKET_PATH, type ComputerClientMessage, type ComputerServerMessage } from "@molis-ai/molis-work-contracts/services/computer";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { hostLog, hostProcess, bindWebSocketAuthority, localizeActionErrorResponse, localizeWebErrorMessage } from "@molis-ai/molis-work-host-base";
import { readNativePluginJsonBody } from "../native-plugin-http.js";
import { servePageSocket } from "../page-socket.js";
import type { PeriodicTasks } from "../periodic-tasks.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import { writeLocalJson } from "../web-http.js";
import { resolveWebLocale } from "../web-locale.js";
import type { WebCoreAttachments } from "../web-routing.js";
import { createDesktopActionRiskAssessor } from "./computer-action-risk.js";
import { ComputerSettings } from "./computer-settings.js";
import { ComputerDesk, ComputerRecords, HelperConnection, computerErrors, listVerifiableComputerApps, presentComputerRecord, type DiscoveredComputerApp, type HelperPermission } from "@molis-ai/molis-work-service-computer";

// ── Computer tab HTTP endpoints ──────────────────────────────────────────────

interface ComputerHttpPorts {
  readonly settings: ComputerSettings;
  readonly helper: HelperConnection;
  readonly desk: ComputerDesk;
  readonly records: ComputerRecords;
  readonly shelf: () => ComputerShelf;
  /** `computerRoundStop`. */
  readonly endRound: (sessionId: string) => Promise<void>;
  readonly listApps?: (userForbidden: ReadonlyArray<{ readonly bundle_id: string; readonly name: string }>) => Promise<readonly DiscoveredComputerApp[]>;
}

/** What putting a record on the Shelf needs: `shelf.items.admit@1` and `shelf.items.delete@1`, found in the action directory. */
export interface ComputerShelf {
  admit(input: { title: string; text: string } | { filename: string; mime: string; bytes_base64: string }): Promise<{ item: { item_id: string } }>;
  remove(itemId: string): Promise<unknown>;
}

/**
 * Ends the round that holds the computer, by its session, through that round's own stop: an Assistant's work stops as a work (with what
 * it handed out and what it waits for); any other round (Coding's, a workflow's, a plugin's Agent) by the runtime that runs it.
 */
export function computerRoundStop(ports: {
  ready(): Promise<unknown>;
  assistant(): { stopSession(sessionId: string): Promise<boolean> };
  runtime(): Pick<AgentRuntimeAdapter, "readSession" | "control">;
}): (sessionId: string) => Promise<void> {
  return async sessionId => {
    await ports.ready();
    if (await ports.assistant().stopSession(sessionId)) return;
    const round = (await ports.runtime().readSession({ runtime_id: "prologue", session_id: sessionId })).latest_run;
    if (round && !agentRoundOver(round)) await ports.runtime().control(round.ref, { kind: "stop" });
  };
}

const PERMISSIONS: readonly HelperPermission[] = ["accessibility", "screen_recording", "input_monitoring"];
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/u;

async function handleComputerRecordsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: ComputerHttpPorts,
  json: (status: number, body: unknown) => void,
  fail: (error: unknown) => void,
): Promise<boolean> {
  if (url.pathname === "/api/computer/records" && request.method === "GET") {
    const session = url.searchParams.get("session") ?? undefined;
    json(200, { records: ports.records.list(session ? { session_id: session } : {}).map(record => ({
      id: record.id, goal: record.goal, started_at: record.started_at, ended_at: record.ended_at, outcome: record.outcome,
      steps: record.steps.length, project_id: record.project_id })) });
    return true;
  }
  const recordMatch = /^\/api\/computer\/records\/([a-z0-9-]{8,80})$/u.exec(url.pathname);
  if (recordMatch) {
    const id = recordMatch[1]!;
    if (request.method === "GET") {
      const record = ports.records.get(id);
      if (record) json(200, { record: presentComputerRecord(record) });
      else fail(computerErrors.not_found("Computer record not found", { key: "workbench.computer-record.not-found" }));
      return true;
    }
    if (request.method === "DELETE") { json(200, { removed: ports.records.remove(id) }); return true; }
  }
  const shelfMatch = /^\/api\/computer\/records\/([a-z0-9-]{8,80})\/receive$/u.exec(url.pathname);
  if (shelfMatch && request.method === "POST") {
    const record = ports.records.get(shelfMatch[1]!);
    if (!record) { fail(computerErrors.not_found("Computer record not found", { key: "workbench.computer-record.not-found" })); return true; }
    const shelf = ports.shelf();
    let itemId = "";
    try {
      const body = await readNativePluginJsonBody(request, 300_000);
      if (typeof body?.title !== "string" || !body.title || typeof body.text !== "string" || !body.text) {
        throw new ActionError("actions.input_invalid", "Missing record title or body", { text_key: "workbench.computer-record.error.content-required" });
      }
      itemId = (await shelf.admit({ title: body.title, text: body.text })).item?.item_id ?? "";
      if (!itemId) throw computerErrors.failed("Missing receipt for saved computer record", { key: "workbench.computer-record.error.save-failed" });
      const shot = [...record.steps].reverse().find(step => step.shot)?.shot;
      const bytes = shot ? ports.records.shot(record.id, shot) : null;
      if (shot && !bytes) throw computerErrors.not_found("Computer record screenshot missing", { key: "workbench.computer-record.error.shot-missing" });
      if (shot && bytes) await shelf.admit({ filename: shot, mime: "image/png", bytes_base64: bytes.toString("base64") });
      json(200, { item_id: itemId, shot: Boolean(shot) });
    } catch (error) {
      if (itemId && !await shelf.remove(itemId).then(() => true, () => false)) await shelf.remove(itemId).catch(() => undefined);
      fail(error);
    }
    return true;
  }
  const shotMatch = /^\/api\/computer\/records\/([a-z0-9-]{8,80})\/(\d+\.png)$/u.exec(url.pathname);
  if (shotMatch && request.method === "GET") {
    const bytes = ports.records.shot(shotMatch[1]!, shotMatch[2]!);
    if (!bytes) { fail(computerErrors.not_found("Computer record screenshot missing", { key: "workbench.computer-record.error.shot-missing" })); return true; }
    response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.end(bytes);
    return true;
  }
  return false;
}

export async function handleComputerHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: ComputerHttpPorts): Promise<boolean> {
  const json = (status: number, body: unknown) => writeLocalJson(response, status, body);
  const fail = (error: unknown) => {
    const failed = localizeActionErrorResponse(error);
    writeLocalJson(response, failed.status, failed.body);
  };

  if (url.pathname === "/api/computer/settings") {
    if (request.method === "GET") { json(200, { enabled: ports.settings.enabled, forbidden: ports.settings.forbidden() }); return true; }
    if (request.method === "POST") {
      try {
        const body = await readNativePluginJsonBody(request, 2_000);
        if (typeof body.enabled !== "boolean") throw new ActionError("actions.input_invalid", "Expected a boolean computer setting", { text_key: "common.error.invalid" });
        try { ports.settings.setEnabled(body.enabled); }
        finally { if (!body.enabled) ports.desk.switchedOff(); }
        json(200, { enabled: ports.settings.enabled });
      } catch (error) { fail(error); }
      return true;
    }
  }

  if (url.pathname === "/api/computer/apps" && request.method === "GET") {
    const apps = await (ports.listApps ?? listVerifiableComputerApps)(ports.settings.forbidden());
    json(200, { apps });
    return true;
  }

  if (url.pathname === "/api/computer/forbidden" && request.method === "POST") {
    try {
      const body = await readNativePluginJsonBody(request, 4_000);
      if (body.remove && typeof body.remove === "string") { json(200, { forbidden: ports.settings.allow(body.remove) }); return true; }
      if (typeof body.bundle_id !== "string") throw new ActionError("actions.input_invalid", "Missing app bundle id", { text_key: "common.error.invalid" });
      if (!BUNDLE_ID_PATTERN.test(body.bundle_id)) throw new ActionError("actions.input_invalid", "Invalid app bundle id", { text_key: "common.error.invalid" });
      json(200, { forbidden: ports.settings.forbid({ bundle_id: body.bundle_id, name: typeof body.name === "string" ? body.name : body.bundle_id }) });
    } catch (error) { fail(error); }
    return true;
  }

  if (url.pathname === "/api/computer/state" && request.method === "GET") {
    json(200, { state: ports.desk.state() });
    return true;
  }

  if (url.pathname === "/api/computer/permissions") {
    if (request.method === "GET") {
      try { const status = await ports.helper.ensure({ by_person: true }); json(200, { permissions: status.permissions }); }
      catch (error) {
        const problem = localizeWebErrorMessage(error, "common.error.unavailable");
        json(200, { permissions: null, problem, ...(error instanceof ActionError ? { problem_code: error.code } : {}) });
      }
      return true;
    }
    if (request.method === "POST") {
      let kind: HelperPermission | undefined;
      try {
        const body = await readNativePluginJsonBody(request, 1_000);
        kind = PERMISSIONS.find(name => name === body.kind);
        if (!kind) throw new ActionError("actions.input_invalid", "Invalid helper permission", { text_key: "common.error.invalid" });
      } catch (error) { fail(error); return true; }
      try { const result = await ports.helper.call("permissions.request", { kind }); json(200, result); }
      catch (error) {
        fail(error instanceof ActionError ? error : new ActionError("computer.failed", "System permission request failed", {
          kind: "conflict", text_key: "common.error.unavailable", cause: error,
        }));
      }
      return true;
    }
  }

  if (url.pathname === "/api/computer/control" && request.method === "POST") {
    try {
      const body = await readNativePluginJsonBody(request, 1_000);
      switch (body.action) {
        case "pause": ports.desk.pause(); break;
        case "takeover": ports.desk.takeOver(); break;
        case "panic": ports.desk.panicStop(); break;
        case "handback": ports.desk.handBack(); break;
        case "stop": await ports.desk.stop(ports.endRound); break;
        default: throw new ActionError("actions.input_invalid", "Unknown computer operation", { text_key: "common.error.invalid" });
      }
      json(200, { state: ports.desk.state() });
    } catch (error) { fail(error); }
    return true;
  }

  return handleComputerRecordsHttp(request, response, url, ports, json, fail);
}

// ── Computer tab WebSocket channel (S-04, S-web-sessions) ────────────────────

const sendSocket = (ws: WebSocket, message: ComputerServerMessage) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); };

export function attachMolisWorkComputerSocket(core: WebCoreAttachments, controlToken: string, desk: () => ComputerDesk | null): void {
  servePageSocket(core, { path: COMPUTER_SOCKET_PATH, maxPayload: 1024 * 1024, connected(ws, request) {
    const refuse = (error: ActionError) => {
      const locale = resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
      sendSocket(ws, { type: "error", code: error.code, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)],
        message: localizeWebErrorMessage(error, "common.error.internal", locale) });
      ws.close();
    };
    let authed = false;
    let authority: ReturnType<typeof bindWebSocketAuthority>;
    const bindAuthority = (proof: unknown) => {
      authority = bindWebSocketAuthority(request, controlToken, proof, ws);
      return authority !== null && authority.valid();
    };
    let visible = true;
    let offState: (() => void) | null = null;
    let offFrame: (() => void) | null = null;
    let inFlight = 0;

    const detach = () => { offState?.(); offFrame?.(); offState = offFrame = null; };

    ws.on("message", (raw: Buffer) => {
      if (authority && !authority.valid()) { ws.close(); return; }
      let message: ComputerClientMessage;
      try { message = JSON.parse(raw.toString("utf8")) as ComputerClientMessage; } catch { return; }
      if (!message) return;
      if (!authed) {
        if (message.type !== "auth" || !bindAuthority(message.token)) {
          return refuse(new ActionError("actions.unauthenticated", "Computer socket authentication failed", { text_key: "workbench.computer.error.authentication" }));
        }
        authed = true;
        const current = desk();
        if (!current) return refuse(computerErrors.driver_unavailable("Computer desk unavailable", { key: "workbench.side-panel-computer.computer-helper-unavailable-right-now" }));
        sendSocket(ws, { type: "ready" });
        sendSocket(ws, { type: "state", state: current.state() });
        offState = current.onState(state => sendSocket(ws, { type: "state", state }));
        offFrame = current.onFrame(png => {
          if (!visible || ws.readyState !== ws.OPEN || inFlight > 1) return;
          inFlight += 1;
          ws.send(png, () => { inFlight -= 1; });
        });
        return;
      }
      const current = desk();
      if (!current) return;
      switch (message.type) {
        case "visible": visible = message.visible; break;
        case "pause": current.pause(); break;
        case "takeover": current.takeOver(); break;
        case "handback": current.handBack(); break;
      }
    });
    ws.on("close", detach);
  } });
}

// ── Host desktop surface registration & wiring ───────────────────────────────

interface ComputerSurfaceProvider {
  desktop(): HostSurfaceDriver | null;
}

const providers = new WeakMap<object, ComputerSurfaceProvider>();
const holders = new WeakMap<object, () => { sessionId: string; projectId: string | null } | null>();

export function computerHolderFor(owner: object): (() => { sessionId: string; projectId: string | null } | null) | undefined {
  return holders.get(owner);
}

export function computerSurfacesFor(owner: object): ComputerSurfaceProvider | undefined {
  return providers.get(owner);
}

function resolveComputerHelperApp(): string | null {
  const override = process.env.MOLIS_WORK_COMPUTER_HELPER;
  if (override) return override;
  if (process.platform !== "darwin") return null;
  try {
    const app = path.resolve(hostProcess().nativeDirectory(), "computer/bin/Molis Work Computer Helper.app");
    accessSync(path.join(app, "Contents/MacOS/computer-helper"), constants.X_OK);
    return app;
  } catch { return null; }
}

/** Everything the web server needs for AI's use of the desktop (specs/computer-use). */
export function installComputerDesk(localHost: object, homeDirectory: string, periodic: PeriodicTasks, shelf: () => ComputerShelf,
  endRound: ComputerHttpPorts["endRound"]): InstalledComputerDesk {
  const settings = new ComputerSettings(homeDirectory);
  const records = new ComputerRecords(homeDirectory);
  try { records.endInterrupted(); } catch (error) { hostLog.warn("computer", "interrupted_records_open", error); }
  const helper = new HelperConnection({ appPath: resolveComputerHelperApp() });
  const desk = new ComputerDesk({
    helper, settings, records,
    onRevoked: listener => onHomePermissionRevoked(homeDirectory, listener),
    assessActionRisk: createDesktopActionRiskAssessor(homeDirectory),
  });
  const provider: ComputerSurfaceProvider = { desktop: () => (settings.enabled ? desk.driver() : null) };
  const readHolder = () => desk.holding();
  providers.set(localHost, provider);
  holders.set(localHost, readHolder);
  const stopSweep = periodic.every({ id: "computer.records", title: { key: "workbench.periodic-tasks.computer-records" }, owner: "local-host", intervalMs: 60 * 60 * 1000, run: () => records.sweep() });
  let closing: Promise<void> | undefined;
  const dispose = () => closing ??= (async () => {
    if (providers.get(localHost) === provider) providers.delete(localHost);
    if (holders.get(localHost) === readHolder) holders.delete(localHost);
    stopSweep(); desk.close(); await helper.close();
  })().catch(error => { closing = undefined; throw error; });
  return {
    desk,
    close: dispose,
    handleHttp: (request, response, url) => handleComputerHttp(request, response, url, { settings, helper, desk, records, shelf, endRound }),
    attach: (core, controlToken) => {
      attachMolisWorkComputerSocket(core, controlToken, () => desk);
      core.closed.addEventListener("abort", () => { void dispose().catch(error => hostLog.warn("computer", "shutdown_failed", error)); }, { once: true });
    },
  };
}

export interface InstalledComputerDesk {
  readonly desk: ComputerDesk;
  close(): Promise<void>;
  handleHttp(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean>;
  attach(core: WebCoreAttachments, controlToken: string): void;
}
