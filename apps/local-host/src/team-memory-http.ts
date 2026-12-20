import type { IncomingMessage, ServerResponse } from 'node:http';
import { ActionError, defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';
import { TEAM_ID_HEADER } from '@molis-ai/molis-work-contracts/platform/storage';
import { cloudServiceEndpoint } from './cloud-service-endpoint.js';
import type { PersonalAccountLease } from './personal-auth.js';
import { publications } from './team-memory-publications.js';
import { requestTeamJson } from './team-cloud-request.js';
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from './web-http.js';
import { localizeActionErrorResponse } from "./ui-error-words.js";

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
  ['retry', ['teamId','clientId']],
  ['publish', ['clientId', 'confirmed', 'teamId', 'text']],
  ['review', ['id', 'teamId']], ['edit', ['id', 'teamId', 'text']],
  ['retract', ['id', 'teamId']], ['unpublish', ['id', 'teamId']],
]);

const SENSITIVE_UNKNOWN_EXACT = new Set([
  'accesstoken', 'refreshtoken', 'idtoken', 'sessiontoken', 'authtoken',
  'apikey', 'clientsecret', 'secretkey', 'privatekey', 'password', 'passwd',
  'token', 'secret', 'authorization', 'authheader', 'cookie', 'setcookie',
  'bearer', 'credential', 'credentials', 'secretref', 'passcode', 'otp', 'codeverifier',
  'operationproof', 'resetproof', 'newidentityproof', 'verificationproof', 'initiatorproof', 'refreshproof',
  // Identity / authority spoofing & attachment keys
  'userid', 'actoruserid', 'owneruserid', 'subjectuserid', 'publisheruserid',
  'reviewedby', 'createdby', 'updatedby', 'changedby', 'tenantid', 'spaceid',
  'role', 'myrole', 'grants', 'permissions', 'attachments',
  // Personal memory / local-asset reference keys (3C #5 / 3C #15)
  'personalmemory', 'personalmemoryref', 'personalmemoryrefs', 'memory',
  'memoryref', 'memoryrefs', 'personalasset', 'personalkey',
  'directorygrant', 'localdirectorygrant', 'externalsession',
  'directory', 'localpath', 'filepath', 'appearance', 'promptoverrides',
  'blueprints', 'judgmentrules', 'personsettings', 'shelf', 'sourceref', 'sourcerefs',
]);
const SENSITIVE_UNKNOWN_SUBSTRINGS = [
  'accesstoken', 'refreshtoken', 'idtoken', 'apikey', 'clientsecret',
  'secretkey', 'privatekey', 'password', 'authorization',
];
const SENSITIVE_UNKNOWN_TOKENS = new Set([
  'token', 'secret', 'password', 'passwd', 'authorization', 'privatekey',
  'clientsecret', 'apikey', 'credential', 'credentials', 'cookie', 'bearer', 'passcode', 'otp',
]);

function isSensitiveUnknownKey(key: string): boolean {
  const compact = key.toLowerCase().replace(/[^a-z0-9]/gu, '');
  if (SENSITIVE_UNKNOWN_EXACT.has(compact) || compact.endsWith('proof')) return true;
  if (SENSITIVE_UNKNOWN_SUBSTRINGS.some(needle => compact.includes(needle))) return true;
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/gu);
  return tokens.some(token => SENSITIVE_UNKNOWN_TOKENS.has(token));
}

function containsSensitiveUnknownKey(value: unknown, depth = 0, seen = new Set<object>()): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth > 100 || seen.has(value)) return true; // R8: L5 physical recursion bound matching sync-journal depth cap.
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => containsSensitiveUnknownKey(item, depth + 1, seen));
  const record = value as Record<string, unknown>;
  return Object.keys(record).some(key => isSensitiveUnknownKey(key) || containsSensitiveUnknownKey(record[key], depth + 1, seen));
}

// This client deliberately has no reference to personal memory or the local sync catalog.
// Require explicit confirmation (C-08), block attached personal-memory/credential/spoofing keys,
// tolerantly ignore ordinary unknown forward-compatible fields, and preserve user text verbatim
// (Dec 91; no 15-word prefix, path regex, or JSON refusal per 3C #5).
function validWrite(action: string, body: Record<string, unknown>, team: string): Record<string, unknown> | null {
  const expected = fields.get(action);
  if (!expected || body.teamId !== team || !expected.every(key => Object.hasOwn(body, key))) return null;
  for (const key of Object.keys(body)) {
    if (!expected.includes(key) && (isSensitiveUnknownKey(key) || containsSensitiveUnknownKey(body[key]))) return null;
  }
  if (action === 'publish' && body.confirmed !== true) return null;
  if ((action === 'publish' || action === 'retry') && (typeof body.clientId !== 'string'
    || !/^[A-Za-z0-9._-]{1,160}$/u.test(body.clientId))) return null;
  if (action !== 'publish' && action !== 'retry' && (typeof body.id !== 'string' || !/^[0-9a-f]{64}$/u.test(body.id))) return null;
  const projected: Record<string, unknown> = {};
  for (const key of expected) projected[key] = body[key];
  if (!expected.includes('text')) return projected;
  const text = body.text;
  // R8: L5 physical per-publication payload cap (16 KB UTF-8); HTTP envelope cap is 128 KiB.
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 16_000) return null;
  return projected;
}

export async function handleTeamMemoryHttp(req: IncomingMessage, res: ServerResponse, url: URL, authority: MemoryAuthority) {
  const { lease, teamId, assertCurrent } = authority;
  const control = requestAbortSignal(req, res);
  try {
    assertCurrent();
    const origin = cloudServiceEndpoint()?.endpoint;
    if (!origin) throw memoryErrors.unavailable("Team service not configured", { key: "common.error.unavailable" });
    const action = url.pathname.slice('/api/team-memory/'.length);
    const read = req.method === 'GET' && url.pathname === '/api/team-memory';
    if (!read && (req.method !== 'POST' || !fields.has(action))) {
      sendLocalWebRefusal(res, new ActionError("actions.missing", "Unknown team memory route", { text_key: "common.error.endpoint-not-found" }));
      return;
    }
    const remote = action === 'retry' ? 'publish' : action;
    const dest = new URL('/v1/team-memory' + (read ? '' : '/' + remote), origin);
    const rawBody = read ? undefined : await readLocalWebBody(req, 128 * 1024);
    const body = rawBody ? validWrite(action, rawBody, teamId) : undefined;
    if (!read && !body) {
      sendLocalWebRefusal(res, new ActionError("actions.input_invalid", "Invalid team publication", { text_key: "common.error.invalid" }));
      return;
    }
    if (read) {
      if (url.searchParams.get('teamId') !== teamId) {
        sendLocalWebRefusal(res, new ActionError("actions.conflict", "Team space changed", { text_key: "common.error.account-changed" }));
        return;
      }
      const after = url.searchParams.get('after') ?? '0';
      if (!/^\d+$/u.test(after) || !Number.isSafeInteger(Number(after))) {
        sendLocalWebRefusal(res, new ActionError("actions.input_invalid", "Invalid team memory cursor", { text_key: "common.error.invalid" }));
        return;
      }
      dest.searchParams.set('after', after);
    }
    // Signal-driven only (D8): no wall-clock kill on user-confirmed team memory writes.
    const signal = AbortSignal.any([lease.signal, control.signal]);
    assertCurrent();
    signal.throwIfAborted();
    const store = publications(authority.home,lease,teamId);
    const intent = remote === 'publish' && typeof body?.clientId === 'string'
      ? store.prepare(body.clientId, typeof body.text === 'string' ? body.text : undefined) : undefined;
    if (intent === null) {
      publicationChanged(res);
      return;
    }
    const payload = body && JSON.stringify(intent ?? body);
    const response = await requestTeamJson(lease, signal, token => fetch(dest, {
      method: req.method, signal, redirect: 'error',
      headers: {Authorization:'Bearer ' + token, [TEAM_ID_HEADER]:teamId, 'Content-Type':'application/json'},
      ...(payload && {body:payload}),
    }), assertCurrent);
    if (!response.data) throw memoryErrors.unavailable("Invalid team memory response", { key: "common.error.unavailable" });
    if (read && response.ok) {
      if (response.data.viewerUserId !== lease.userId || response.data.teamId !== teamId) throw memoryErrors.unavailable("Team memory response outside current space", { key: "common.error.unavailable" });
      sendLocalWebJson(res, response.status, {...response.data,pending:store.pending()});
      return;
    }
    if (intent) {
      const changed = response.status === 409 && response.data.error === 'TEAM_PUBLICATION_CHANGED';
      if (response.ok && (typeof response.data.id !== 'string' || !/^[0-9a-f]{64}$/u.test(response.data.id))) throw memoryErrors.unavailable("Invalid team memory response", { key: "common.error.unavailable" });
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
