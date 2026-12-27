import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { ActionError, defineErrorCodes, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginOwnerFilesDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { homeBinding, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { canReachPersonalSpaceAsset, type PersonalSpaceAssetMode } from "@molis-ai/molis-work-service-permissions";
import { createAtomicFileDocument, ensureOwnerFilesBase, ensureStorageSpace } from "@molis-ai/molis-work-storage";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { syncDocumentFiles } from "./sync-owner-connections.js";

/**
 * The personal space (specs/archive/work-placement §3.1): where things go when they belong to no project. It is an ordinary
 * project partition with a reserved identity, so every plugin works in it unchanged; it is never listed, renamed or
 * deleted as a project, and it is kept like user data.
 */
export const PERSONAL_SPACE_TITLE = "Personal space";
export const personalSpaceTitle = (locale?: string | null) => readWorkbenchText("workbench.project-arrival-http.personal-space", locale);

export function isPersonalSpace(project: { project_id: string }): boolean {
  return project.project_id === PERSONAL_SPACE_PROJECT_ID;
}

/** What a space is called for a person: the personal space in their language, a project by the name they gave it. */
export const spaceName = (space: { readonly project_id: string; readonly display_name: string }): string => isPersonalSpace(space) ? personalSpaceTitle() : space.display_name;

export { PERSONAL_SPACE_PROJECT_ID };

/**
 * Delegates to the single authoritative UPS personal-space asset policy (`canReachPersonalSpaceAsset` in `horizontal/permissions`,
 * Decision 88 D4, user 2026-12-08): person and AI callers (assistant, workflow, external MCP) are exempt; only plugin callers are gated.
 * Defaults to `"tick_shared"` (reverse direction of the personal-space switch: Home-wide Skills and connected services).
 */
export function pluginReachesPersonalSpace(
  service: Pick<UnifiedPermissionService, "check"> | undefined,
  caller: ActionCallContext,
  capabilityId: string,
  mode: PersonalSpaceAssetMode = "tick_shared",
): boolean {
  return canReachPersonalSpaceAsset(service, caller, capabilityId, mode);
}

/** A live Host surface owns this admission. It is not an identity stored in a plugin or a database. */
const surfaces = homeBinding<{ spaceId: string; assertCurrent(): void }>("personal-space-authority");
export function bindPersonalSpaceAuthority(home: string, spaceId: string, assertCurrent: () => void): () => void {
  if (surfaces.get(home)) throw new ActionError("actions.forbidden", "Personal space authority already active", { text_key: "common.error.forbidden" });
  return surfaces.bind(home, { spaceId, assertCurrent });
}

/** Local retained snapshots are account content, even when cloud synchronization is not selected. */
export function assertPersonalSpaceAuthority(home: string, spaceId: string): void {
  const authority = surfaces.get(home);
  if (!authority || authority.spaceId !== spaceId) throw new ActionError("actions.forbidden", "No active account authority for personal space", { text_key: "common.error.forbidden" });
  authority.assertCurrent();
}

const syncDocErrors = defineErrorCodes("host", { sync_document_path: "invalid" });

/**
 * Trusted catalog supplies a fixed document relative to the plugin's own folder, `<Home>/plugin-files/<plugin_uuid>/` (S-64), never an HTTP path
 * or network value. `root` is that folder, the one the binding's `open` receives.
 */
export function personalDocumentOptions(home: string, pluginUuid: string, relative: string, authorize: () => void = () => {}, files?: { declaration: PluginOwnerFilesDeclaration; read(): void; write(): void }) {
  const space = ensureStorageSpace(home);
  if (space.kind !== "personal") return undefined;
  const root = ensureOwnerFilesBase(realpathSync(home), pluginUuid), filename = path.resolve(root, relative);
  if (!filename.startsWith(root + path.sep) || relative.includes("\\") || relative.split("/").some(part => !part || part === "." || part === "..")) {
    throw syncDocErrors.sync_document_path("Sync document outside the current space", { key: "common.error.invalid" });
  }
  const check = () => {
    authorize();
    let current = root;
    for (const part of relative.split("/")) {
      current = path.join(current, part);
      if (existsSync(current) && lstatSync(current).isSymbolicLink()) {
        throw syncDocErrors.sync_document_path("Sync document path contains a symlink", { key: "common.error.invalid" });
      }
    }
  };
  return {
    root, spaceId: space.spaceId, authorize: check,
    storage: { ...createAtomicFileDocument(filename, check), ...(files ? { files: syncDocumentFiles(root, files.declaration, () => { check(); files.read(); }, () => { check(); files.write(); }) } : {}) },
  };
}

/**
 * The outside clients waiting for the person to let them into the personal space (`S-mcp-personal-binding`, batch 110-3). The personal space is
 * never an outside client's default: its first call there is refused with `mcp.personal_confirmation_pending`, and the request waits here until
 * the person answers the card on the page they are on (allow, this conversation only, don't allow). Nothing here is a grant: the answer goes to
 * the permission service (`personal-access-http.ts`), and this list only says who is asking. An answer is taken for a waiting card only, once,
 * so a replayed or raced answer, or one naming another conversation, changes nothing. A new request or a taken one says `attentionChanged(null)`,
 * so every open page reads `/api/attention` again and shows (or drops) the card. It lives in memory and ends with the Host.
 */
export interface PersonalAccessRequest {
  /** A second request from the same client and conversation is still a different decision. */
  readonly request_id: string;
  readonly client_id: string;
  /** The Runtime session the request came from; the "this conversation only" answer holds for it. Null when the client names no session. */
  readonly conversation_id: string | null;
  readonly asked_at: string;
}

export interface PersonalAccessRequests {
  /** Records that this client asked. A client has one card at a time: asking again, from any conversation, keeps the waiting one. */
  ask(clientId: string, conversationId: string | null): void;
  /** The requests still waiting, oldest first; a request no one answered within `REQUEST_TTL_MS` is gone. */
  pending(): readonly PersonalAccessRequest[];
  /**
   * Takes this client's waiting request for the person's answer, or null when none is waiting. With `conversationId`, only a request from that
   * conversation is taken: "this conversation only" holds for the conversation the card named, never one the answer names on its own.
   */
  take(clientId: string, requestId: string, conversationId?: string): PersonalAccessRequest | null;
  /** Puts a taken request back when the answer could not be stored, so the card shows again. */
  restore(request: PersonalAccessRequest): void;
  close(): void;
}

/** Owner-bounded buffer (CODE-QUALITY §4, 110-3): keep at most 20 distinct clients waiting on the person. */
const MAX_WAITING = 20;
/** Same owner-bounded buffer: give an unanswered card 15 minutes on screen before the client must ask again. */
export const REQUEST_TTL_MS = 15 * 60_000;

export function createPersonalAccessRequests(now: () => Date = () => new Date()): PersonalAccessRequests {
  const waiting = new Map<string, PersonalAccessRequest>();
  let expiry: NodeJS.Timeout | undefined;
  const oldestFirst = () => [...waiting.values()].sort((a, b) => a.asked_at.localeCompare(b.asked_at));
  const prune = () => {
    const before = waiting.size, cutoff = now().getTime() - REQUEST_TTL_MS;
    for (const [clientId, request] of waiting) if (Date.parse(request.asked_at) <= cutoff) waiting.delete(clientId);
    if (before !== waiting.size) attentionChanged(null);
  };
  const scheduleExpiry = () => {
    clearTimeout(expiry);
    const first = oldestFirst()[0];
    if (first) expiry = setTimeout(() => { prune(); scheduleExpiry(); }, Math.max(0, Date.parse(first.asked_at) + REQUEST_TTL_MS - now().getTime())).unref();
  };
  const put = (request: PersonalAccessRequest) => {
    waiting.set(request.client_id, request);
    if (waiting.size > MAX_WAITING) waiting.delete(oldestFirst()[0]!.client_id);
    scheduleExpiry();
    attentionChanged(null);
  };
  return {
    ask(clientId, conversationId) {
      prune();
      if (!waiting.has(clientId)) put({ request_id: randomUUID(), client_id: clientId, conversation_id: conversationId, asked_at: now().toISOString() });
    },
    pending: () => { prune(); return oldestFirst(); },
    take(clientId, requestId, conversationId) {
      prune();
      const request = waiting.get(clientId);
      if (!request || request.request_id !== requestId || (conversationId !== undefined && request.conversation_id !== conversationId)) return null;
      waiting.delete(clientId);
      scheduleExpiry();
      attentionChanged(null);
      return request;
    },
    restore(request) {
      prune();
      if (!waiting.has(request.client_id) && Date.parse(request.asked_at) + REQUEST_TTL_MS > now().getTime()) put(request);
    },
    close() { clearTimeout(expiry); waiting.clear(); },
  };
}
