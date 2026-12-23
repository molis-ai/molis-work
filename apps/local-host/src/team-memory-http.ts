import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { containsSensitiveTeamKey, isSensitiveTeamKey } from "@molis-ai/molis-work-contracts/platform/sensitive-keys";
import { TEAM_ID_HEADER } from "@molis-ai/molis-work-contracts/platform/storage";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { readStorageSpace, withHomeDatabase, type HomeTables } from "@molis-ai/molis-work-storage";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import type { PersonalAccountLease } from "./personal-auth.js";
import { accountSpace, requestTeamJson } from "./team-spaces.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";

/** Device-local, inside the selected member's team replica. No personal-memory read or sync registration. */
export const TEAM_PUBLICATION_TABLES: HomeTables = {
  block: "home", owner: "apps/local-host",
  schema: `CREATE TABLE IF NOT EXISTS team_publications_pending (
    team TEXT NOT NULL, publisher TEXT NOT NULL, client TEXT NOT NULL, text TEXT NOT NULL,
    PRIMARY KEY(team,publisher,client)
  );`,
};

export function publications(home: string, lease: PersonalAccountLease, teamId: string) {
  const scope = [teamId, lease.userId];
  const check = () => {
    lease.assertCurrent();
    if (readStorageSpace(home)?.spaceId !== accountSpace(lease, teamId).spaceId) throw new Error("SPACE_OWNERSHIP_MISMATCH");
  };
  return {
    pending() {
      check();
      return withHomeDatabase(home, TEAM_PUBLICATION_TABLES, ({ reader }) =>
        reader.prepare("SELECT client AS clientId,text FROM team_publications_pending WHERE team=? AND publisher=? ORDER BY rowid").all(...scope));
    },
    /** A retry is lookup-only. It cannot replace the confirmed text or create another intent. */
    prepare(clientId: string, text?: string) {
      check();
      return withHomeDatabase(home, TEAM_PUBLICATION_TABLES, ({ writer }) => {
        if (text !== undefined) {
          writer.prepare(`INSERT INTO team_publications_pending VALUES(?,?,?,?)
          ON CONFLICT(team,publisher,client) DO NOTHING`).run(...scope, clientId, text);
        }
        const saved = writer.prepare("SELECT text FROM team_publications_pending WHERE team=? AND publisher=? AND client=?")
          .get(...scope, clientId)?.text;
        if (typeof saved !== "string" || (text !== undefined && text !== saved)) return null;
        return { teamId, clientId, confirmed: true, text: saved };
      });
    },
    settle(clientId: string, text: string) {
      check();
      withHomeDatabase(home, TEAM_PUBLICATION_TABLES, ({ writer }) => {
        writer.prepare("DELETE FROM team_publications_pending WHERE team=? AND publisher=? AND client=? AND text=?")
          .run(...scope, clientId, text);
      });
    },
  };
}

const memoryErrors = defineErrorCodes("team_memory", { unavailable: "unavailable", publication_changed: "conflict" });

function publicationChanged(response: ServerResponse) {
  const { status, body } = localizeActionErrorResponse(memoryErrors.publication_changed("Publication intent changed", { key: "workbench.team-memory.changed" }));
  // The team page uses this protocol code to refresh the list.
  writeLocalJson(response, status, { ...body, code: "TEAM_PUBLICATION_CHANGED" });
}

interface MemoryAuthority {
  home: string;
  lease: PersonalAccountLease;
  teamId: string;
  assertCurrent(): void;
}

const fields = new Map<string, readonly string[]>([
  ["retry", ["teamId", "clientId"]],
  ["publish", ["clientId", "confirmed", "teamId", "text"]],
  ["review", ["id", "teamId"]], ["edit", ["id", "teamId", "text"]],
  ["retract", ["id", "teamId"]], ["unpublish", ["id", "teamId"]],
]);

// This client deliberately has no reference to personal memory or the local sync catalog.
// Require explicit confirmation (C-08), block attached personal-memory/credential/spoofing keys,
// tolerantly ignore ordinary unknown forward-compatible fields, and preserve user text verbatim
// (Dec 91; no 15-word prefix, path regex, or JSON refusal per 3C #5).
function validWrite(action: string, body: Record<string, unknown>, team: string): Record<string, unknown> | null {
  const expected = fields.get(action);
  if (!expected || body.teamId !== team || !expected.every(key => Object.hasOwn(body, key))) return null;
  for (const key of Object.keys(body)) {
    if (!expected.includes(key) && (isSensitiveTeamKey(key) || containsSensitiveTeamKey(body[key]))) return null;
  }
  if (action === "publish" && body.confirmed !== true) return null;
  if ((action === "publish" || action === "retry") && (typeof body.clientId !== "string"
    || !/^[A-Za-z0-9._-]{1,160}$/u.test(body.clientId))) return null;
  if (action !== "publish" && action !== "retry" && (typeof body.id !== "string" || !/^[0-9a-f]{64}$/u.test(body.id))) return null;
  const projected: Record<string, unknown> = {};
  for (const key of expected) projected[key] = body[key];
  if (!expected.includes("text")) return projected;
  const text = body.text;
  // R8: L5 physical per-publication payload cap (16 KB UTF-8); HTTP envelope cap is 128 KiB.
  if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > 16_000) return null;
  return projected;
}

export async function handleTeamMemoryHttp(req: IncomingMessage, res: ServerResponse, url: URL, authority: MemoryAuthority) {
  const { lease, teamId, assertCurrent } = authority;
  const control = requestAbortSignal(req, res);
  try {
    assertCurrent();
    const origin = cloudServiceEndpoint()?.endpoint;
    if (!origin) throw memoryErrors.unavailable("Team service not configured", { key: "common.error.unavailable" });
    const action = url.pathname.slice("/api/team-memory/".length);
    const read = req.method === "GET" && url.pathname === "/api/team-memory";
    if (!read && (req.method !== "POST" || !fields.has(action))) {
      sendLocalWebRefusal(res, new ActionError("actions.missing", "Unknown team memory route", { text_key: "common.error.endpoint-not-found" }));
      return;
    }
    const remote = action === "retry" ? "publish" : action;
    const dest = new URL("/v1/team-memory" + (read ? "" : "/" + remote), origin);
    const rawBody = read ? undefined : await readLocalWebBody(req, 128 * 1024);
    const body = rawBody ? validWrite(action, rawBody, teamId) : undefined;
    if (!read && !body) {
      sendLocalWebRefusal(res, new ActionError("actions.input_invalid", "Invalid team publication", { text_key: "common.error.invalid" }));
      return;
    }
    if (read) {
      if (url.searchParams.get("teamId") !== teamId) {
        sendLocalWebRefusal(res, new ActionError("actions.conflict", "Team space changed", { text_key: "common.error.account-changed" }));
        return;
      }
      const after = url.searchParams.get("after") ?? "0";
      if (!/^\d+$/u.test(after) || !Number.isSafeInteger(Number(after))) {
        sendLocalWebRefusal(res, new ActionError("actions.input_invalid", "Invalid team memory cursor", { text_key: "common.error.invalid" }));
        return;
      }
      dest.searchParams.set("after", after);
    }
    // Signal-driven only (D8): no wall-clock kill on user-confirmed team memory writes.
    const signal = AbortSignal.any([lease.signal, control.signal]);
    assertCurrent();
    signal.throwIfAborted();
    const store = publications(authority.home, lease, teamId);
    const intent = remote === "publish" && typeof body?.clientId === "string"
      ? store.prepare(body.clientId, typeof body.text === "string" ? body.text : undefined) : undefined;
    if (intent === null) {
      publicationChanged(res);
      return;
    }
    const payload = body && JSON.stringify(intent ?? body);
    const response = await requestTeamJson(lease, signal, token => fetch(dest, {
      method: req.method, signal, redirect: "error",
      headers: { Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json" },
      ...(payload && { body: payload }),
    }), assertCurrent);
    if (!response.data) throw memoryErrors.unavailable("Invalid team memory response", { key: "common.error.unavailable" });
    if (read && response.ok) {
      if (response.data.viewerUserId !== lease.userId || response.data.teamId !== teamId) throw memoryErrors.unavailable("Team memory response outside current space", { key: "common.error.unavailable" });
      sendLocalWebJson(res, response.status, { ...response.data, pending: store.pending() });
      return;
    }
    if (intent) {
      const changed = response.status === 409 && response.data.error === "TEAM_PUBLICATION_CHANGED";
      if (response.ok && (typeof response.data.id !== "string" || !/^[0-9a-f]{64}$/u.test(response.data.id))) throw memoryErrors.unavailable("Invalid team memory response", { key: "common.error.unavailable" });
      // A refusal now says nothing about whether an earlier attempt committed.
      if (response.ok || changed) store.settle(intent.clientId, intent.text);
      if (changed) {
        publicationChanged(res);
        return;
      }
    }
    sendLocalWebJson(res, response.status, response.data);
  } catch (error) {
    if (error instanceof ActionError) sendLocalWebRefusal(res, error);
    else sendLocalWebRefusal(res, memoryErrors.unavailable("Team memory request failed", { key: "common.error.unavailable" }));
  } finally { control.dispose(); }
}
