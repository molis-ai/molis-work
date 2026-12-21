import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readNativePluginJsonBody } from "../native-plugin-http.js";
import { localizeActionErrorResponse, localizeWebErrorMessage } from "@molis-ai/molis-work-host-base";
import { writeLocalJson } from "../web-http.js";
import type { ComputerDesk } from "./computer-desk.js";
import { computerErrors } from "./computer-errors.js";
import { presentComputerRecord, type ComputerRecords } from "./computer-records.js";
import type { ComputerSettings } from "./computer-settings.js";
import { listVerifiableComputerApps, type DiscoveredComputerApp } from "./computer-apps.js";
import type { HelperConnection, HelperPermission } from "./helper-connection.js";

/**
 * The computer tab's HTTP side (specs/computer-use): the master switch and forbidden apps, system-permission status and
 * guidance, and the per-round operation records with their redacted screenshots. Every mutation passes the Host's local
 * control check before it reaches here; the records hold screen content and never leave this Home over the network to
 * anywhere but the person's own panel.
 */
interface ComputerHttpPorts {
  readonly settings: ComputerSettings;
  readonly helper: HelperConnection;
  readonly desk: ComputerDesk;
  readonly records: ComputerRecords;
  /** Shelf's public actions as the person at this computer, one bound client per request (PG-057). */
  readonly shelf: () => ComputerShelf;
  /** Optional app discovery override for tests; defaults to read-only local `.app` bundle inspection. */
  readonly listApps?: (userForbidden: ReadonlyArray<{ readonly bundle_id: string; readonly name: string }>) => Promise<readonly DiscoveredComputerApp[]>;
}

/** What putting a record on the Shelf needs: `shelf.items.admit@1` and `shelf.items.delete@1`, found in the action directory. */
export interface ComputerShelf {
  admit(input: { title: string; text: string } | { filename: string; mime: string; bytes_base64: string }): Promise<{ item: { item_id: string } }>;
  remove(itemId: string): Promise<unknown>;
}

const PERMISSIONS: readonly HelperPermission[] = ["accessibility", "screen_recording", "input_monitoring"];
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/u;

export async function handleComputerHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: ComputerHttpPorts): Promise<boolean> {
  const json = (status: number, body: unknown) => writeLocalJson(response, status, body);
  const fail = (error: unknown) => {
    const failed = localizeActionErrorResponse(error);
    writeLocalJson(response, failed.status, failed.body);
  };

  if (url.pathname === "/api/computer/settings") {
    // The master switch (off by default) and the apps the person added to the forbidden tier.
    if (request.method === "GET") { json(200, { enabled: ports.settings.enabled, forbidden: ports.settings.forbidden() }); return true; }
    if (request.method === "POST") {
      try {
        const body = await readNativePluginJsonBody(request, 2_000);
        if (typeof body.enabled !== "boolean") throw new ActionError("actions.input_invalid", "Expected a boolean computer setting", { text_key: "common.error.invalid" });
        // Turning it off ends any round's hold on the computer at once, even when the setting cannot be saved (it then reads as off).
        try { ports.settings.setEnabled(body.enabled); }
        finally { if (!body.enabled) ports.desk.pause(); }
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
    // The person asks the helper to open the system prompt and the matching pane of System Settings; only the person can grant.
    if (request.method === "GET") {
      try { const status = await ports.helper.ensure(); json(200, { permissions: status.permissions }); }
      catch (error) {
        const problem = localizeWebErrorMessage(error, "common.error.unavailable");
        json(200, {
          permissions: null,
          problem,
          ...(error instanceof ActionError ? { problem_code: error.code } : {}),
        });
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
        default: throw new ActionError("actions.input_invalid", "Unknown computer operation", { text_key: "common.error.invalid" });
      }
      json(200, { state: ports.desk.state() });
    } catch (error) { fail(error); }
    return true;
  }

  // The per-round operation records and their screenshots.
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
    if (request.method === "GET") { const record = ports.records.get(id); record ? json(200, { record: presentComputerRecord(record) }) : fail(computerErrors.not_found("Computer record not found", { key: "workbench.computer-record.not-found" })); return true; }
    if (request.method === "DELETE") { json(200, { removed: ports.records.remove(id) }); return true; }
  }
  // 「放到…」 for the round's record (specs/computer-use §5, M4): the words the panel wrote, then the latest screenshot as a png, to the
  // platform's receiver (the Shelf, reached through its public actions); if the screenshot cannot follow, the text copy is taken back.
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
