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

// This client deliberately has no reference to personal memory or the local sync
// catalog. Validate the publication before forwarding even to the Work service.
function validWrite(action: string, body: Record<string, unknown>, team: string) {
  const expected = fields.get(action);
  if (!expected || body.teamId !== team || Object.keys(body).length !== expected.length
    || !expected.every(key => Object.hasOwn(body, key))) return false;
  if (action === 'publish' && body.confirmed !== true) return false;
  if ((action === 'publish' || action === 'retry') && (typeof body.clientId !== 'string'
    || !/^[A-Za-z0-9._-]{1,160}$/u.test(body.clientId))) return false;
  if (action !== 'publish' && action !== 'retry' && (typeof body.id !== 'string' || !/^[0-9a-f]{64}$/u.test(body.id))) return false;
  if (!expected.includes('text')) return true;
  const text = body.text;
  if (typeof text !== 'string' || !text || text.trim() !== text || Buffer.byteLength(text) > 16_000
    || /^(?:\/users\/|\/home\/|~\/|\/projects\/personal\/|[a-z]:\\)/iu.test(text)) return false;
  const handle = text.slice(0, text.indexOf(':')).toLowerCase().replace(/^system\./u, '').replace(/[-_]/gu, '');
  if (text.includes(':') && ['appearance','promptoverrides','blueprints','judgmentrules','personsettings','shelf',
    'memory','personalmemory','directorygrant','localdirectorygrant','personalkey','apikey','credential','externalsession','file'].includes(handle)) return false;
  try { const value: unknown = JSON.parse(text); return value === null || typeof value !== 'object'; }
  catch { return true; }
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
    const body = read ? undefined : await readLocalWebBody(req, 128 * 1024);
    if (body && !validWrite(action, body, teamId)) {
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
    const signal = AbortSignal.any([lease.signal, control.signal, AbortSignal.timeout(15000)]);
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
