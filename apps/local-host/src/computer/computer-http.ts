import { accessSync, constants } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { WebSocket } from "ws";
import { ACTION_ERROR_TEXT_KEYS, ActionError, requireSynchronous, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentRoundOver, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { COMPUTER_SOCKET_PATH, type ComputerClientMessage, type ComputerServerMessage, type ComputerState } from "@molis-ai/molis-work-contracts/services/computer";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { hostLog, hostProcess, bindWebSocketAuthority, localizeActionErrorResponse, localizeWebErrorMessage } from "@molis-ai/molis-work-host-base";
import { webEffectControl } from "../authorization-settings-control.js";
import { readNativePluginJsonBody } from "../native-plugin-http.js";
import { servePageSocket } from "../page-socket.js";
import type { PeriodicTasks } from "../periodic-tasks.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import type { HostActionClients, HostProjects } from "../project-host-ports.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "../web-entry-actions.js";
import { writeLocalJson } from "../web-http.js";
import { resolveWebLocale } from "../web-locale.js";
import type { WebCoreAttachments } from "../web-routing.js";
import { createDesktopActionRiskAssessor } from "./computer-action-risk.js";
import { BUNDLE_ID_PATTERN, ComputerSettings } from "./computer-settings.js";
import { ComputerDesk, ComputerRecords, HelperConnection, computerErrors, listVerifiableComputerApps, presentComputerRecord, type DiscoveredComputerApp, type HelperPermission } from "@molis-ai/molis-work-service-computer";

// ── Computer tab HTTP endpoints ──────────────────────────────────────────────

interface ComputerSettingsEntry {
  readonly settings: ComputerSettings;
  readonly helper: HelperConnection;
  readonly desk: ComputerDesk;
  readonly records: ComputerRecords;
  readonly shelf: () => ComputerShelf;
  /** `computerRoundStop`. */
  readonly endRound: (sessionId: string) => Promise<void>;
}

export interface ComputerHttpPorts extends ComputerSettingsEntry {
  readonly listApps?: (userForbidden: ReadonlyArray<{ readonly bundle_id: string; readonly name: string }>) => Promise<readonly DiscoveredComputerApp[]>;
  readonly host?: Pick<HostActionClients, "actionClient" | "homeActionClient"> & Pick<HostProjects, "lifecycle">;
  readonly assertAccountCurrent?: () => void;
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
const computerDoor = webEntryDoor<ComputerSettingsEntry>("computer");
const computerWrite = { scope: "home", effect: "local_write" } as const;

function assertBundleId(bundleId: unknown): asserts bundleId is string {
  if (typeof bundleId !== "string") throw new ActionError("actions.input_invalid", "Missing app bundle id", { text_key: "common.error.invalid" });
  if (!BUNDLE_ID_PATTERN.test(bundleId)) throw new ActionError("actions.input_invalid", "Invalid app bundle id", { text_key: "common.error.invalid" });
}

export interface ComputerForbiddenEntry {
  readonly bundle_id: string;
  readonly name: string;
  readonly at: string;
}

function readComputerSettings(entry: ComputerSettingsEntry): { readonly enabled: boolean; readonly forbidden: readonly ComputerForbiddenEntry[] } {
  return { enabled: entry.settings.enabled, forbidden: entry.settings.forbidden() };
}

function writeComputerSettings(entry: ComputerSettingsEntry, enabled: boolean) {
  try { entry.settings.setEnabled(enabled); }
  finally { if (!enabled) entry.desk.switchedOff(); }
  return { enabled: entry.settings.enabled };
}

function updateComputerForbidden(entry: ComputerSettingsEntry, input: { readonly remove?: string; readonly bundle_id?: string; readonly name?: string }): { readonly forbidden: readonly ComputerForbiddenEntry[] } {
  if (input.remove) return { forbidden: entry.settings.allow(input.remove) };
  assertBundleId(input.bundle_id);
  return { forbidden: entry.settings.forbid({ bundle_id: input.bundle_id, name: typeof input.name === "string" ? input.name : input.bundle_id }) };
}

async function requestComputerPermission(entry: ComputerSettingsEntry, kind: HelperPermission) {
  try {
    return await entry.helper.call("permissions.request", { kind });
  } catch (error) {
    throw error instanceof ActionError ? error : new ActionError("computer.failed", "System permission request failed", {
      kind: "conflict", text_key: "common.error.unavailable", cause: error,
    });
  }
}

const CONTROLS = ["pause", "takeover", "handback", "stop"] as const, WAITING_CONTROLS = ["first", "skip"] as const;
/** `waiting`: with `first` and `skip`, which of the rounds that wait (`ComputerState.queue`). */
type ComputerControl = { readonly action: typeof CONTROLS[number]; readonly waiting?: undefined } | { readonly action: typeof WAITING_CONTROLS[number]; readonly waiting: string };

function computerControl(action: unknown, waiting: unknown): ComputerControl {
  const plain = CONTROLS.find(one => one === action), queued = WAITING_CONTROLS.find(one => one === action);
  if (plain) return { action: plain };
  if (queued && typeof waiting === "string" && waiting) return { action: queued, waiting };
  throw new ActionError("actions.input_invalid", "Unknown computer operation", { text_key: "common.error.invalid" });
}

async function runComputerControl(entry: ComputerSettingsEntry, { action, waiting }: ComputerControl) {
  switch (action) {
    case "first": entry.desk.first(waiting); break;
    case "skip": entry.desk.skip(waiting); break;
    case "pause": entry.desk.pause(); break;
    case "takeover": entry.desk.takeOver(); break;
    case "handback": entry.desk.handBack(); break;
    case "stop": await entry.desk.stop(entry.endRound); break;
  }
  return { state: entry.desk.state() };
}

interface ReceiveComputerRecordGuard {
  readonly beforeEffect: () => void | Promise<void>;
  readonly checkCurrent: () => void;
}

async function receiveComputerRecord(
  entry: ComputerSettingsEntry,
  input: { readonly record_id: string; readonly title: string; readonly text: string },
  guard: ReceiveComputerRecordGuard,
): Promise<{ readonly item_id: string; readonly shot: boolean }> {
  guard.checkCurrent();
  const record = entry.records.get(input.record_id);
  if (!record) throw computerErrors.not_found("Computer record not found", { key: "workbench.computer-record.not-found" });
  const shelf = entry.shelf();
  let itemId = "";
  let authorityLost = false;
  const checkBeforeEffect = async () => {
    try {
      await guard.beforeEffect();
      guard.checkCurrent();
    } catch (error) {
      authorityLost = true;
      throw error;
    }
  };
  const canRollback = () => {
    if (authorityLost) return false;
    try { guard.checkCurrent(); return true; }
    catch { return false; }
  };
  try {
    await checkBeforeEffect();
    itemId = (await shelf.admit({ title: input.title, text: input.text })).item?.item_id ?? "";
    if (!itemId) throw computerErrors.failed("Missing receipt for saved computer record", { key: "workbench.computer-record.error.save-failed" });
    guard.checkCurrent();
    const shot = [...record.steps].reverse().find(step => step.shot)?.shot;
    const bytes = shot ? entry.records.shot(record.id, shot) : null;
    if (shot && !bytes) throw computerErrors.not_found("Computer record screenshot missing", { key: "workbench.computer-record.error.shot-missing" });
    if (shot && bytes) {
      await checkBeforeEffect();
      await shelf.admit({ filename: shot, mime: "image/png", bytes_base64: bytes.toString("base64") });
    }
    return { item_id: itemId, shot: Boolean(shot) };
  } catch (error) {
    // C-09: only roll back the first shelf item while authority is still current; after cancel or account switch, perform zero further writes.
    if (itemId && canRollback()) {
      const removed = await shelf.remove(itemId).then(() => true, () => false);
      if (!removed && canRollback()) await shelf.remove(itemId).catch(() => undefined);
    }
    throw error;
  }
}

export const computerActions = {
  readSettings: computerDoor.define({
    capability_id: "computer.settings.read",
    scope: "home",
    effect: "read",
    title: "Read computer use settings",
    description: "Read whether AI computer use is enabled and which desktop apps are forbidden.",
    input_schema: { type: "object", properties: {} },
  }, (entry, _input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return readComputerSettings(entry);
  }),
  writeSettings: computerDoor.define({
    capability_id: "computer.settings.write",
    ...computerWrite,
    title: "Update computer use setting",
    description: "Enable or disable AI computer use on this machine.",
    input_schema: { type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"] },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return writeComputerSettings(entry, input.enabled);
  }),
  setForbidden: computerDoor.define({
    capability_id: "computer.forbidden.set",
    ...computerWrite,
    title: "Update forbidden desktop apps",
    description: "Forbid or allow a desktop app bundle identifier for AI computer use.",
    input_schema: {
      type: "object",
      properties: {
        remove: { type: "string", minLength: 1 },
        bundle_id: { type: "string", minLength: 1 },
        name: { type: "string" },
      },
    },
  }, async (entry, input, caller) => {
    if (!input.remove) assertBundleId(input.bundle_id);
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return updateComputerForbidden(entry, input);
  }),
  setPermissions: computerDoor.define({
    capability_id: "computer.permissions.set",
    ...computerWrite,
    title: "Request computer helper permission",
    description: "Ask the local computer helper to request a macOS accessibility, screen recording, or input monitoring permission.",
    input_schema: {
      type: "object",
      properties: { kind: { enum: ["accessibility", "screen_recording", "input_monitoring"] } },
      required: ["kind"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return requestComputerPermission(entry, input.kind);
  }),
  setControl: computerDoor.define({
    capability_id: "computer.control.set",
    ...computerWrite,
    title: "Control computer use session",
    description: "Pause, take over, hand back, or stop the active computer use session, or let a waiting one go first or do without the computer (emergency panic stop stays direct).",
    input_schema: {
      type: "object",
      properties: { action: { enum: [...CONTROLS, ...WAITING_CONTROLS] }, waiting: { type: "string", minLength: 1, maxLength: 100 } },
      required: ["action"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return runComputerControl(entry, computerControl(input.action, input.waiting));
  }),
  deleteRecord: computerDoor.define({
    capability_id: "computer.records.delete",
    scope: "home",
    effect: "destructive",
    title: "Delete computer operation record",
    description: "Remove a saved computer operation record and its screenshots.",
    input_schema: {
      type: "object",
      properties: { record_id: { type: "string", pattern: "^[a-z0-9-]{8,80}$" } },
      required: ["record_id"],
    },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return { removed: entry.records.remove(input.record_id) };
  }),
  receiveRecord: computerDoor.define({
    capability_id: "computer.records.receive",
    ...computerWrite,
    title: "Save computer record to shelf",
    description: "Copy a computer operation record and its latest screenshot onto the person's shelf.",
    input_schema: {
      type: "object",
      properties: {
        record_id: { type: "string", pattern: "^[a-z0-9-]{8,80}$" },
        title: { type: "string", minLength: 1 },
        text: { type: "string", minLength: 1 },
      },
      required: ["record_id", "title", "text"],
    },
  }, async (entry, input, caller) => {
    const checkCurrent = () => {
      requireSynchronous(caller.assert_authority_current?.());
      caller.signal?.throwIfAborted();
    };
    return receiveComputerRecord(entry, input, {
      beforeEffect: () => caller.beforeEffect(),
      checkCurrent,
    });
  }),
};

export const computerSettingsProvider = (): ActionProviderRegistration =>
  webEntryProvider("system.computer", "电脑操作", Object.values(computerActions), { owner: "workbench", key: "workbench.provider.computer" });

async function handleComputerRecordsHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  ports: ComputerHttpPorts,
  entry: ComputerSettingsEntry,
  control: ReturnType<typeof webEffectControl>,
  call: { readonly host: NonNullable<ComputerHttpPorts["host"]>; readonly request: IncomingMessage; readonly entry: ComputerSettingsEntry; readonly signal: AbortSignal; readonly assertCurrent: () => void } | undefined,
  json: (status: number, body: unknown) => void,
  fail: (error: unknown) => void,
): Promise<boolean> {
  if (url.pathname === "/api/computer/records" && request.method === "GET") {
    try {
      control.assertCurrent();
      const session = url.searchParams.get("session") ?? undefined;
      const body = { records: ports.records.list(session ? { session_id: session } : {}).map(record => ({
        id: record.id, goal: record.goal, started_at: record.started_at, ended_at: record.ended_at, outcome: record.outcome,
        steps: record.steps.length, project_id: record.project_id })) };
      control.assertCurrent();
      json(200, body);
    } catch (error) { fail(error); }
    return true;
  }
  const recordMatch = /^\/api\/computer\/records\/([a-z0-9-]{8,80})$/u.exec(url.pathname);
  if (recordMatch) {
    const id = recordMatch[1]!;
    if (request.method === "GET") {
      try {
        control.assertCurrent();
        const record = ports.records.get(id);
        control.assertCurrent();
        if (record) json(200, { record: presentComputerRecord(record) });
        else fail(computerErrors.not_found("Computer record not found", { key: "workbench.computer-record.not-found" }));
      } catch (error) { fail(error); }
      return true;
    }
    if (request.method === "DELETE") {
      try {
        control.assertCurrent();
        const result = call
          ? await computerDoor.invoke(call, computerActions.deleteRecord.definition, { record_id: id })
          : { removed: ports.records.remove(id) };
        control.assertCurrent();
        json(200, result);
      } catch (error) { fail(error); }
      return true;
    }
  }
  const shelfMatch = /^\/api\/computer\/records\/([a-z0-9-]{8,80})\/receive$/u.exec(url.pathname);
  if (shelfMatch && request.method === "POST") {
    try {
      control.assertCurrent();
      const id = shelfMatch[1]!;
      const record = ports.records.get(id);
      if (!record) { fail(computerErrors.not_found("Computer record not found", { key: "workbench.computer-record.not-found" })); return true; }
      const body = await readNativePluginJsonBody(request, 300_000);
      control.assertCurrent();
      if (typeof body?.title !== "string" || !body.title || typeof body.text !== "string" || !body.text) {
        throw new ActionError("actions.input_invalid", "Missing record title or body", { text_key: "workbench.computer-record.error.content-required" });
      }
      const result = call
        ? await computerDoor.invoke(call, computerActions.receiveRecord.definition, { record_id: id, title: body.title, text: body.text })
        : await receiveComputerRecord(entry, { record_id: id, title: body.title, text: body.text }, {
          beforeEffect: () => control.assertCurrent(),
          checkCurrent: () => control.assertCurrent(),
        });
      control.assertCurrent();
      json(200, result);
    } catch (error) {
      fail(error);
    }
    return true;
  }
  const shotMatch = /^\/api\/computer\/records\/([a-z0-9-]{8,80})\/(\d+\.png)$/u.exec(url.pathname);
  if (shotMatch && request.method === "GET") {
    try {
      control.assertCurrent();
      const bytes = ports.records.shot(shotMatch[1]!, shotMatch[2]!);
      control.assertCurrent();
      if (!bytes) { fail(computerErrors.not_found("Computer record screenshot missing", { key: "workbench.computer-record.error.shot-missing" })); return true; }
      response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(bytes);
    } catch (error) { fail(error); }
    return true;
  }
  return false;
}

export async function handleComputerHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: ComputerHttpPorts): Promise<boolean> {
  if (!url.pathname.startsWith("/api/computer/")) return false;
  const json = (status: number, body: unknown) => writeLocalJson(response, status, body);
  const fail = (error: unknown) => {
    const failed = localizeActionErrorResponse(error);
    writeLocalJson(response, failed.status, failed.body);
  };
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  const entry: ComputerSettingsEntry = { settings: ports.settings, helper: ports.helper, desk: ports.desk, records: ports.records, shelf: ports.shelf, endRound: ports.endRound };
  const assertWorkbench = () => {
    control.assertCurrent();
    if (request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined) {
      throw new ActionError("actions.forbidden", "Computer settings belong to the person's own page", { text_key: "common.error.forbidden" });
    }
  };
  const call = ports.host ? { host: ports.host, request, entry, signal: responseAbortSignal(response), assertCurrent: assertWorkbench } : undefined;
  try {
    if (url.pathname === "/api/computer/settings") {
      if (request.method === "GET") {
        try {
          assertWorkbench();
          const result = call
            ? await computerDoor.invoke(call, computerActions.readSettings.definition, {})
            : readComputerSettings(entry);
          assertWorkbench();
          json(200, result);
        } catch (error) { fail(error); }
        return true;
      }
      if (request.method === "POST") {
        try {
          assertWorkbench();
          const body = await readNativePluginJsonBody(request, 2_000);
          assertWorkbench();
          if (typeof body.enabled !== "boolean") throw new ActionError("actions.input_invalid", "Expected a boolean computer setting", { text_key: "common.error.invalid" });
          const result = call
            ? await computerDoor.invoke(call, computerActions.writeSettings.definition, { enabled: body.enabled })
            : writeComputerSettings(entry, body.enabled);
          assertWorkbench();
          json(200, result);
        } catch (error) { fail(error); }
        return true;
      }
    }

    if (url.pathname === "/api/computer/apps" && request.method === "GET") {
      try {
        assertWorkbench();
        const apps = await (ports.listApps ?? listVerifiableComputerApps)(ports.settings.forbidden());
        assertWorkbench();
        json(200, { apps });
      } catch (error) { fail(error); }
      return true;
    }

    if (url.pathname === "/api/computer/forbidden" && request.method === "POST") {
      try {
        assertWorkbench();
        const body = await readNativePluginJsonBody(request, 4_000);
        assertWorkbench();
        const input: { remove?: string; bundle_id?: string; name?: string } = body.remove && typeof body.remove === "string"
          ? { remove: body.remove }
          : { ...(typeof body.bundle_id === "string" ? { bundle_id: body.bundle_id } : {}), ...(typeof body.name === "string" ? { name: body.name } : {}) };
        if (!input.remove) assertBundleId(input.bundle_id);
        const result = call
          ? await computerDoor.invoke(call, computerActions.setForbidden.definition, input)
          : updateComputerForbidden(entry, input);
        assertWorkbench();
        json(200, result);
      } catch (error) { fail(error); }
      return true;
    }

    if (url.pathname === "/api/computer/state" && request.method === "GET") {
      try {
        assertWorkbench();
        json(200, { state: ports.desk.state() });
      } catch (error) { fail(error); }
      return true;
    }

    if (url.pathname === "/api/computer/permissions") {
      if (request.method === "GET") {
        try {
          assertWorkbench();
          let status: Awaited<ReturnType<HelperConnection["ensure"]>>;
          try { status = await ports.helper.ensure({ by_person: true }); }
          catch (error) {
            assertWorkbench();
            const problem = localizeWebErrorMessage(error, "common.error.unavailable");
            json(200, { permissions: null, problem, ...(error instanceof ActionError ? { problem_code: error.code } : {}) });
            return true;
          }
          assertWorkbench();
          json(200, { permissions: status.permissions });
        } catch (error) { fail(error); }
        return true;
      }
      if (request.method === "POST") {
        try {
          assertWorkbench();
          const body = await readNativePluginJsonBody(request, 1_000);
          assertWorkbench();
          const kind = PERMISSIONS.find(name => name === body.kind);
          if (!kind) throw new ActionError("actions.input_invalid", "Invalid helper permission", { text_key: "common.error.invalid" });
          const result = call
            ? await computerDoor.invoke(call, computerActions.setPermissions.definition, { kind })
            : await requestComputerPermission(entry, kind);
          assertWorkbench();
          json(200, result);
        } catch (error) { fail(error); }
        return true;
      }
    }

    if (url.pathname === "/api/computer/control" && request.method === "POST") {
      try {
        const body = await readNativePluginJsonBody(request, 1_000);
        if (body.action === "panic") {
          // S-25: emergency panic stop stays direct and never routes through ActionService.
          ports.desk.panicStop();
          json(200, { state: ports.desk.state() });
          return true;
        }
        assertWorkbench();
        const asked = computerControl(body.action, body.waiting);
        const result = call
          ? await computerDoor.invoke(call, computerActions.setControl.definition, asked)
          : await runComputerControl(entry, asked);
        assertWorkbench();
        json(200, result);
      } catch (error) { fail(error); }
      return true;
    }

    return await handleComputerRecordsHttp(request, response, url, ports, entry, { ...control, assertCurrent: assertWorkbench }, call, json, fail);
  } finally {
    control.dispose();
  }
}

// ── Computer tab WebSocket channel (S-04, S-web-sessions) ────────────────────

const sendSocket = (ws: WebSocket, message: ComputerServerMessage) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); };

/** What the conversation a session is of is called; null when that cannot be said. */
type ConversationTitle = (session: string) => Promise<string | null>;

/** The rounds in the queue by the names of their conversations, read once each while the panel is open. `again`: a name has come. */
function queueTitles(titleOf: ConversationTitle | undefined, again: () => void) {
  const known = new Map<string, string>();
  return (state: ComputerState): ComputerState => {
    if (!titleOf || !state.queue.length) return state;
    for (const { session_id } of state.queue) if (!known.has(session_id)) {
      known.set(session_id, "");
      void titleOf(session_id).then(title => { if (title) { known.set(session_id, title); again(); } }, (error: unknown) => { known.delete(session_id); hostLog.warn("computer", "conversation_not_read", error); });
    }
    return { ...state, queue: state.queue.map(waiting => ({ ...waiting, ...(known.get(waiting.session_id) ? { title: known.get(waiting.session_id)! } : {}) })) };
  };
}

export function attachMolisWorkComputerSocket(core: WebCoreAttachments, controlToken: string, desk: () => ComputerDesk | null, titleOf?: ConversationTitle): void {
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
        const tell = () => sendSocket(ws, { type: "state", state: titled(current.state()) }), titled = queueTitles(titleOf, tell);
        tell();
        offState = current.onState(state => sendSocket(ws, { type: "state", state: titled(state) }));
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
    handleHttp: (request, response, url, options) => handleComputerHttp(request, response, url, {
      settings, helper, desk, records, shelf, endRound,
      ...(options?.host ? { host: options.host } : {}),
      ...(options?.assertAccountCurrent ? { assertAccountCurrent: options.assertAccountCurrent } : {}),
    }),
    attach: (core, controlToken, titleOf) => {
      attachMolisWorkComputerSocket(core, controlToken, () => desk, titleOf);
      core.closed.addEventListener("abort", () => { void dispose().catch(error => hostLog.warn("computer", "shutdown_failed", error)); }, { once: true });
    },
  };
}

export interface ComputerHttpRequestOptions {
  readonly host?: ComputerHttpPorts["host"];
  readonly assertAccountCurrent?: () => void;
}

export interface InstalledComputerDesk {
  readonly desk: ComputerDesk;
  close(): Promise<void>;
  handleHttp(request: IncomingMessage, response: ServerResponse, url: URL, options?: ComputerHttpRequestOptions): Promise<boolean>;
  attach(core: WebCoreAttachments, controlToken: string, titleOf?: ConversationTitle): void;
}
