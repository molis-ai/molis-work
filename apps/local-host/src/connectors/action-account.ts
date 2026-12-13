import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ActionError, SERVICE_REFUSAL_KEYS, defineErrorCodes, serviceOutcomeUnknown, type ActionAccount, type ActionCallContext, type ActionDefinition,
  type ActionInputAuthority, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorRequestServiceFrom } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { isRecord, canonicalJsonText, createExecutionLifetime, pageCaller, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { integrationRegistryFor } from "../integration-registry.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import { setOffByPluginPage } from "../plugin-page-commands.js";
import { actionAccountRequest, matchesDeliveryPath } from "./access.js";
import { apiOAuthContext, gatewayUrl } from "./oauth.js";
import { materialOwner, selectedUpload } from "./action-files.js";
import { keepServiceMaterial } from "../material-attachments.js";
import type { ProjectVersionStores } from "../project-version-stores.js";
import { CONNECTOR_RECORDS_READ_CAPABILITY_ID } from "./directory.js";
import { connectionAccess, connectionSettingsPath, connectorBindingUseId, lastConnectorCheck, pluginBindingScope, shownState,
  withConnectorConnections } from "./store.js";

const failures = defineErrorCodes("service", {
  account_required: "unavailable", account_choice: "conflict", account_unavailable: "unavailable", reauth_required: "forbidden",
  method_unsupported: "invalid", scope_required: "forbidden", review_required: "forbidden", forbidden: "forbidden", upstream: "upstream",
});

function refuse(reason: keyof typeof failures, service: string, details?: Record<string, unknown>): never {
  throw failures[reason]("Service account: " + reason, { service_id: service, settings: connectionSettingsPath(service), ...details },
    { key: SERVICE_REFUSAL_KEYS[reason] });
}

type Permissions = Pick<UnifiedPermissionService, "check"> | undefined;

function candidates(home: string, caller: ActionCallContext, use: ActionAccount, permissions: Permissions, selected?: string) {
  const service = integrationRegistryFor(home).connectionService(use.service_id);
  const profile = service && connectorRequestServiceFrom(service.declaration);
  if (!service || !profile) refuse("account_unavailable", use.service_id);
  const rows = withConnectorConnections(home, (store, readProtocol) => {
    const all = selected === undefined ? store.list(use.service_id) : [store.get(selected)];
    return all.flatMap(row => {
      if (!row || row.service_id !== use.service_id || caller.account_visible?.(row.connection_id) === false) return [];
      const bindings = connectionAccess(home, permissions, caller, row.connection_id, CONNECTOR_RECORDS_READ_CAPABILITY_ID);
      if (!bindings) return [];
      const uses = bindings.map(binding => connectorBindingUseId(home, row.connection_id, { ...binding, scope_id: pluginBindingScope(binding) }));
      const method = row.auth_method;
      const problem = !row.enabled || row.disconnected_at ? "account_unavailable" as const
        : (method !== "oauth" && method !== "token") || !use.methods.includes(method) || !profile.credential[method] ? "method_unsupported" as const
        : shownState(home, row, store.state(row), lastConnectorCheck(store, row.connection_id)) !== "connected" ? "reauth_required" as const : undefined;
      const protocol = readProtocol(row.connection_id);
      const granted = protocol?.protocol === method && protocol.serviceId === use.service_id ? protocol.grantedScopes : undefined;
      const upgraded = granted?.some(scope => service.declaration.additional_scopes?.includes(scope)) ?? false;
      const unknownScopes = method === "token" && granted === undefined;
      const missing = unknownScopes && use.send ? [] : use.scopes?.filter(scope => !granted?.includes(scope)) ?? [];
      const label = row.account_label && row.account_label !== row.display_name ? `${row.display_name} · ${row.account_label}` : row.display_name;
      return [{ row, uses, problem, missing, unknownScopes, upgraded, origin: use.send?.origin ?? use.post?.origin ?? store.targetOrigin(row.connection_id) ?? profile.origins[0],
        choice: { account: row.connection_id, label, method } }];
    });
  }, true) ?? [];
  return { service, rows, profile };
}

export function listActionAccounts(home: string, caller: ActionCallContext, use: ActionAccount, permissions: Permissions) {
  return candidates(home, caller, use, permissions).rows.filter(item => !item.problem).map(item => item.choice);
}

function checkPost(post: NonNullable<ActionAccount["post"]>, body: unknown, id: string, query: unknown) {
  if (typeof body !== "string") refuse("forbidden", id);
  let value: unknown;
  try { value = JSON.parse(body); } catch { refuse("forbidden", id); }
  if (!isRecord(value)) refuse("forbidden", id);
  if (post.graphql !== undefined) {
    if (!isRecord(value.variables) || !Object.keys(value.variables).every(key => post.parameters.includes(key)) ||
      !isDeepStrictEqual(value, { query: post.graphql, variables: value.variables })) refuse("forbidden", id);
  } else {
    if (post.parameters.includes("query")) {
      if (!isDeepStrictEqual(value.query, query)) refuse("forbidden", id);
      // C-08: veto operation documents even when a JSON API calls its search input "query".
      if (typeof query === "string" && query.includes("{") &&
        /(?:^[\s,]*(?:#[^\r\n]*[\r\n][\s,]*)*\{|\b(?:mutation|subscription|query|fragment)\b)/u.test(query)) refuse("forbidden", id);
    }
    const fixed = Object.fromEntries(Object.entries(value).filter(([name]) => !post.parameters.includes(name)));
    if (!isDeepStrictEqual(fixed, post.fixed)) refuse("forbidden", id);
  }
  // Send a single unambiguous JSON value even if the sender repeated a property.
  return JSON.stringify(value);
}

// A proposal is made before the worker runs. Only the declared arguments and the bound page position can enter it.
function postContent(post: Extract<NonNullable<ActionAccount["post"]>, { fixed: unknown }>, fields: Record<string, unknown>, position: string | null) {
  if (position && post.cursor_path) return JSON.stringify({ cursor: position });
  const [key, nested] = post.cursor_parameter?.split(".") ?? [];
  const parameters = Object.fromEntries(post.parameters.map(name => [name, name !== key ? fields[name] :
    position ? nested ? { [nested]: position } : position : undefined]));
  return JSON.stringify({ ...post.fixed, ...parameters });
}

function actionTarget(template: string, fields: Record<string, unknown>, origin: string, id: string) {
  const content = { ...fields };
  const path = template.replace(/\{(\w+)\}/gu, (_, key: string) => {
    const value = fields[key];
    if (typeof value !== "string" && !Number.isSafeInteger(value)) refuse("forbidden", id);
    const segment = String(value);
    if (!segment || segment === "." || segment === ".." || /[/\\\p{Cc}]/u.test(segment)) refuse("forbidden", id);
    delete content[key];
    return encodeURIComponent(segment);
  });
  return { url: new URL(path, origin), content };
}

// RFC 2047: each encoded word fits a 76-character header line and ends on a UTF-8 character boundary.
function encodedSubject(subject: string) {
  const words: string[] = [];
  let part = "";
  for (const character of subject) {
    if (Buffer.byteLength(part + character) > 39) {
      words.push(part);
      part = "";
    }
    part += character;
  }
  words.push(part);
  return words.map(word => "=?UTF-8?B?" + Buffer.from(word).toString("base64") + "?=").join("\r\n ");
}

function plainMessage(fields: Record<string, unknown>, id: string) {
  const { to, cc, subject, text, in_reply_to, ...envelope } = fields;
  if (typeof to !== "string" || typeof subject !== "string" || typeof text !== "string" ||
    [to, cc, subject, in_reply_to].some(value => value !== undefined && (typeof value !== "string" || /[\r\n]/u.test(value)))) refuse("forbidden", id);
  const headers = ["To: " + to];
  if (cc) headers.push("Cc: " + cc);
  headers.push("Subject: " + encodedSubject(subject));
  if (in_reply_to) headers.push("In-Reply-To: " + in_reply_to, "References: " + in_reply_to);
  headers.push("MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64");
  // RFC 2045: fold the transfer encoding, preserving the reviewed bytes including their line endings.
  const body = Buffer.from(text).toString("base64").replace(/.{76}(?=.)/gu, "$&\r\n");
  const raw = Buffer.from(headers.join("\r\n") + "\r\n\r\n" + body).toString("base64url");
  return JSON.stringify({ ...envelope, raw });
}

function jsonHeader(name: string, json: string) {
  // HTTP field values carry ASCII. Escape both halves of a surrogate pair as JSON code units.
  return { [name]: json.replace(/[^\x20-\x7e]/g, char => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0")) };
}

/** RFC 8288. A next link provides a value, never a destination or a header for the worker. */
function continuation(link: string | undefined, parameter?: string) {
  for (const part of link?.split(/,\s*(?=<)/u) ?? []) {
    const next = /<([^>]+)>\s*;.*?\brel\s*=\s*"?next"?(?:[;\s]|$)/iu.exec(part);
    if (!next) continue;
    if (!parameter) return { hasNext: true };
    const query = next[1]!.split("#", 1)[0]!;
    const cursor = query.includes("?") && new URLSearchParams(query.slice(query.indexOf("?") + 1)).get(parameter);
    if (cursor) return { hasNext: true, nextCursor: cursor };
  }
  return { hasNext: false };
}

export function resolveActionAccount(home: string, caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown, permissions: Permissions,
  stores: () => ProjectVersionStores | undefined): ActionInputAuthority {
  const use = definition.action.account!, id = use.service_id;
  const { account, ...fields } = input as Record<string, unknown>;
  if (account !== undefined && typeof account !== "string") refuse("account_unavailable", id);
  const resolve = () => {
    const { service, rows, profile } = candidates(home, caller, use, permissions, account);
    if (service.owner !== provider.plugin_id) refuse("forbidden", id);
    if (!rows.length) refuse(account === undefined ? "account_required" : "account_unavailable", id);
    const usable = rows.filter(item => !item.problem);
    if (!usable.length) refuse(rows[0]!.problem!, id);
    if (usable.length > 1) refuse("account_choice", id, { accounts: usable.map(({ choice, missing }) =>
      missing.length ? { ...choice, missing_scopes: missing } : choice) });
    const selected = usable[0]!;
    if (selected.missing.length) refuse("scope_required", id, { ...selected.choice, scopes: selected.missing,
      repair: selected.row.auth_method === "token" ? "replace_token" : service.declaration.scope_upgrade });
    if (!selected.origin) refuse("reauth_required", id);
    return { ...selected, origin: selected.origin, service, profile };
  };
  const first = resolve();
  const { row, service, origin } = first;
  const direct = caller.audience === "user" && isDirectHuman(caller) && !setOffByPluginPage(caller);
  const { send, post } = use;
  const { cursor, ...query } = fields;
  const current_action = { capability_id: definition.capability_id, provider_id: provider.provider_id };
  const page = pageCursor(["text"], pageCaller({ ...caller, current_action }), [row.connection_id, canonicalJsonText(query)]);
  const position = () => page.decode(cursor as string | null)?.[0] ?? null;
  const jsonPost = post && post.graphql === undefined ? post : undefined;
  const confirmedPost = first.upgraded || first.unknownScopes ? jsonPost : undefined;
  const nextPath = jsonPost?.cursor_path && position() ? jsonPost.cursor_path : undefined;
  const path = send?.path ?? nextPath ?? post?.path;
  const target = path ? actionTarget(path, fields, origin, id) : undefined;
  const file = send?.upload && selectedUpload(home, caller, direct, fields[send.upload.field], stores);
  if (target && send?.query) target.url.search = new URLSearchParams(send.query).toString();
  if (target && send?.upload && file) {
    delete target.content[send.upload.field];
    const part = send.upload.metadata_part;
    if (typeof part === "object") target.content[part.filename] = file.name;
  }
  const reviewed = confirmedPost ? postContent(confirmedPost, fields, position()) : send && target ? JSON.stringify(target.content) : undefined;
  const message = send?.encoding && target && plainMessage(target.content, id);
  const parameter = send?.upload?.json_header ?? jsonPost?.json_header;
  const reviewedHeaders = { ...use.headers, ...(parameter && reviewed && jsonHeader(parameter, reviewed)) };
  const destination = () => {
    if (!target || reviewed === undefined) return;
    const tenant = first.profile.tenant;
    return tenant?.gateway && row.auth_method === "oauth"
      ? gatewayUrl(tenant, id, target.url, origin, apiOAuthContext(home, row.connection_id))?.href ?? refuse("forbidden", id)
      : target.url.href;
  };
  const selection = { ...first.choice, ...(target && reviewed !== undefined ? { delivery: { method: send?.method ?? "POST", url: destination()!,
    ...(Object.keys(reviewedHeaders).length ? { headers: reviewedHeaders } : {}),
    content: file ? { name: file.name, bytes: file.bytes, sha256: file.sha256, content_type: send!.upload!.content_type,
      ...(Object.keys(target.content).length ? { metadata: target.content } : {}) } : parameter ? "" : reviewed } } : {}) };
  let lifetime: ReturnType<typeof createExecutionLifetime> | undefined;
  let requested = false, dispatched = false, scopeDenied = false;
  const scopeRefused = (): never => {
    scopeDenied = true;
    refuse("scope_required", id, { ...first.choice, scopes: use.scopes, repair: "replace_token" });
  };
  const assertCurrent = () => {
    lifetime?.assertActive();
    const now = resolve();
    file?.current();
    if (now.origin !== origin || now.upgraded !== first.upgraded || now.unknownScopes !== first.unknownScopes ||
        selection.delivery?.url !== destination() || now.row.connection_id !== row.connection_id ||
        now.row.updated_at !== row.updated_at || now.service.generation !== service.generation || !isDeepStrictEqual(now.uses, first.uses))
      refuse("account_unavailable", id);
  };
  return { selection, assertCurrent, dispose: () => lifetime?.dispose(),
    rethrow(error) {
      if (scopeDenied) scopeRefused();
      if (!dispatched) throw error;
      if (error instanceof ActionError && use.send) {
        const code = error.details?.provider_code, failures = use.send.definite_failures;
        if (typeof code === "string" && failures && Object.hasOwn(failures, code) && error.code === "service." + failures[code]) throw error;
      }
      throw serviceOutcomeUnknown();
    },
    open(execution) {
      if (selection.delivery && !direct) {
        if (caller.audience !== "agent") refuse("forbidden", id);
        if (!caller.reviewed_account) {
          if (confirmedPost) refuse("review_required", id, { account: selection.account });
          refuse("forbidden", id);
        }
        caller.reviewed_account(execution.current_action!, input, selection);
      }
      const current = () => execution.assert_authority_current!();
      lifetime = createExecutionLifetime({ signal: execution.execution_signal, watch: { check: current, subscribe: changed => onHomePermissionRevoked(home, changed) } });
      const control = { signal: lifetime.signal, current, beforeEffect: execution.beforeEffect };
      return {
        cursor: { read() { current(); return position(); }, next(value) { current(); return page.encode(value); } },
        async request(path, init = {}) {
          current();
          if (typeof path !== "string" || !/^\/(?!\/)/u.test(path) || /[\\#\u0000-\u001f]/u.test(path)) refuse("forbidden", id);
          const method = init.method ?? "GET";
          const url = target?.url ?? new URL(path, origin);
          if (url.origin !== origin) refuse("forbidden", id);
          let body = init.body, headers = init.headers;
          if (send) {
            const json = file || message ? undefined : { "content-type": "application/json" };
            if (method !== send.method || path !== send.path || !isDeepStrictEqual(headers, json) ||
              body !== (json ? reviewed : undefined)) refuse("forbidden", id);
            if (message) {
              headers = { "content-type": "application/json" };
              body = message;
            }
          } else if (post) {
            if (method !== "POST" || !isDeepStrictEqual(headers, { "content-type": "application/json" }) ||
              path !== (nextPath ?? post.path) ||
              post.graphql === undefined && service.sendRequests.some(request => request.method === "POST" && matchesDeliveryPath(request.path, url))) refuse("forbidden", id);
            if (nextPath) {
              if (body !== JSON.stringify({ cursor: position() })) refuse("forbidden", id);
            } else body = checkPost(post, body, id, fields.query);
            if (confirmedPost && body !== reviewed) refuse("forbidden", id);
            if (parameter) {
              headers = confirmedPost ? {} : jsonHeader(parameter, body!);
              body = undefined;
            }
          } else if (method !== "GET" && method !== "HEAD") refuse("forbidden", id);
          let upload = file && await file.read(control.signal);
          if (upload && send?.upload) {
            const { content_type, metadata_part, field } = send.upload;
            if (typeof metadata_part === "object") {
              const boundary = randomUUID();
              headers = { "content-type": "multipart/related; boundary=" + boundary };
              upload = Buffer.concat([
                Buffer.from("--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + reviewed +
                  "\r\n--" + boundary + "\r\nContent-Type: " + content_type + "\r\n\r\n"),
                upload, Buffer.from("\r\n--" + boundary + "--\r\n"),
              ]);
            } else if (metadata_part) {
              const form = new FormData();
              form.append(metadata_part, reviewed!);
              form.append(field, new Blob([new Uint8Array(upload)], { type: content_type }), file!.name);
              const encoded = new Response(form);
              headers = { "content-type": encoded.headers.get("content-type")! };
              upload = Buffer.from(await encoded.arrayBuffer());
            } else {
              headers = { "content-type": content_type };
            }
          }
          current();
          if (selection.delivery) {
            if (requested) refuse("forbidden", id);
            requested = true;
          }
          const format = use.response;
          try {
            const answer = await actionAccountRequest(home, service.declaration, row, first.profile, control,
              { url: url.href, method, headers: { ...headers, ...reviewedHeaders }, body },
              { declaration: use, upload,
                ...(selection.delivery && { onDelivery() { dispatched = Boolean(send); } }),
                ...(send && first.unknownScopes ? { scopeRefused } : {}),
                ...(typeof format === "object" ? {
                  material: (bytes: Buffer) => keepServiceMaterial(home, materialOwner(caller), format.material, bytes, control),
                } : {}) });
            current();
            const { link, location: _location, ...visible } = answer.headers;
            const nextCursor = use.cursor && "header" in use.cursor ? visible[use.cursor.header.toLowerCase()] : undefined;
            const more = use.cursor && "header" in use.cursor ? { nextCursor, hasNext: Boolean(nextCursor) } : continuation(link, use.cursor?.link);
            return { ...answer, headers: visible, ...more, header: use.response_header && visible[use.response_header.toLowerCase()] };
          } catch (error) {
            if (scopeDenied) throw error;
            if (dispatched) throw serviceOutcomeUnknown();
            current();
            if (error instanceof ActionError && (error.code === "actions.outcome_unknown" || error.code.startsWith("plugin."))) throw error;
            refuse("upstream", id);
          }
        },
      };
    },
  };
}
