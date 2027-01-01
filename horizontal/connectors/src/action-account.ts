import { connectionSettingsPath } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ARTIFACT_SUBJECT_KIND, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import {
  ActionError,
  SERVICE_REFUSAL_KEYS,
  type ActionAccount,
  type ActionCallContext,
  type ActionDefinition,
  type ActionInputAuthority,
  type ActionProvider,
  type ActionReference,
  type ActionView,
  defineErrorCodes,
  isSubjectReader,
  parseServiceSubjectId,
  serviceOutcomeUnknown,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorRequestServiceFrom } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { MATERIALS_PROVIDER_ID, type MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { canonicalJsonText, createExecutionLifetime, isRecord, pageCaller, pageCursor } from "@molis-ai/molis-work-plugin-sdk";
import { attachmentInfo, keepServiceMaterial, readConversationAttachment } from "@molis-ai/molis-work-service-materials";
import { matchesDeliveryPath } from "./access-transport.js";
import { actionAccountRequest } from "./access.js";
import { connectorHost } from "./connector-host.js";
import { CONNECTOR_RECORDS_READ_CAPABILITY_ID } from "./directory.js";
import { gatewayUrl } from "./oauth-declarations.js";
import { apiOAuthContext } from "./oauth-refresh.js";
import { pluginBindingScope } from "./store-connections.js";
import { connectionAccess, connectorBindingUseId, lastConnectorCheck, withConnectorConnections } from "./store-lifecycle.js";
import { shownState } from "./store.js";

// ---------------------------------------------------------------------------
// Selected upload & material owner resolution (merged from action-files.ts)
// ---------------------------------------------------------------------------

function denied(): never {
  throw new ActionError("service.forbidden", "Choose an available file for this delivery", { text_key: SERVICE_REFUSAL_KEYS.forbidden });
}

export function materialOwner(caller: ActionCallContext) {
  const plugin = caller.host_plugin;
  return caller.selected_files?.owner ?? { plugin_id: plugin?.plugin_id ?? MATERIALS_PROVIDER_ID,
    install_id: plugin?.install_id ?? caller.actor_id, project_id: caller.project_id ?? null };
}

function inlineUpload(name: string, data: Buffer, current: () => void) {
  return { name, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), current, async read() { return data; } };
}

/** Which saved file a delivery names: a version of the project's, or one file of that version. */
export interface SavedFileRequest {
  readonly project_id: string;
  readonly reference: ArtifactReference;
  /** The file inside a workspace version; `null` for the version itself. */
  readonly workspace_file: string | null;
  /** A file a plugin holds for one run, not one of the 成果库. */
  readonly snapshot: boolean;
}

/** A saved file as the project's owner reads it for this caller. `current` says whether it is still the version that was read. */
export type SavedFile = { readonly name: string; current(): boolean } & (
  | { readonly data: Buffer }
  | { readonly bytes: number; readonly sha256: string; read(signal: AbortSignal): Promise<Buffer> }
);

/** The files kept in the caller's open project, read under this caller's own rights; nothing when it may not be read or is not there. */
export type SavedFiles = (caller: ActionCallContext, request: SavedFileRequest) => SavedFile | undefined;

/**
 * Resolve only a held, immutable file. The worker has neither the bytes nor a path it can open. An imported 成果's file is read as any read of
 * that version is, for this caller (C-11): its body at once, for the card the person reviews, and an original over the inline size when sent.
 */
export function selectedUpload(home: string, caller: ActionCallContext, direct: boolean, input: unknown,
  files: SavedFiles) {
  if (!isRecord(input)) denied();
  const selected = caller.selected_files?.refs;
  const material = "subject" in input ? structuredClone(input) as unknown as MaterialRef : undefined;
  if (material?.range) denied();
  if (!direct || selected) {
    if (!selected?.some(ref => isDeepStrictEqual(ref, material) ||
      !ref.range && ref.pin.mode === "fixed" && isDeepStrictEqual(ref.pin.version, input))) denied();
  }
  if (material?.pin?.mode === "current") {
    const owner = materialOwner(caller);
    const info = attachmentInfo(home, owner, material);
    if (!info || info.ref.pin.mode !== "current" || !isDeepStrictEqual(info.ref, material)) denied();
    return {
      name: info.title, bytes: info.byte_length, sha256: info.ref.pin.read_revision,
      current() {
        const now = attachmentInfo(home, owner, material);
        if (!now || now.title !== info.title || now.byte_length !== info.byte_length) denied();
      },
      async read(signal: AbortSignal) {
        const result = await readConversationAttachment(home, owner, material, { as: "original", signal });
        return result.original ?? denied();
      },
    };
  }
  if (material && material.pin?.mode !== "fixed" && material.pin?.mode !== "snapshot") denied();
  const snapshot = material?.pin.mode === "snapshot";
  const reference = material ? material.pin.version : input as unknown as ArtifactReference;
  const project = caller.project_id;
  if (!project || !isUuid(reference?.version_uuid)) denied();
  if (snapshot ? !caller.permissions.includes("workspace:read") :
    !caller.permissions.includes("artifact:read") && !caller.permissions.includes("artifacts:read")) denied();
  const artifact = !material || material.subject?.kind === ARTIFACT_SUBJECT_KIND;
  if (artifact ? material && (snapshot || material.subject.id !== reference.version_uuid) : material.subject?.kind !== WORKSPACE_FILE_SUBJECT_KIND) denied();
  const file = files(caller, { project_id: project, reference, workspace_file: artifact ? null : material.subject.id, snapshot });
  if (!file) denied();
  const current = () => { if (!file.current()) denied(); };
  return "data" in file ? inlineUpload(file.name, file.data, current)
    : { name: file.name, bytes: file.bytes, sha256: file.sha256, current, read: (signal: AbortSignal) => file.read(signal) };
}

type SelectedUpload = ReturnType<typeof selectedUpload>;

// ---------------------------------------------------------------------------
// Action account selection & reviewed delivery validation
// ---------------------------------------------------------------------------

const serviceAccountErrors = defineErrorCodes("service", {
  account_required: "unavailable", account_choice: "conflict", account_unavailable: "unavailable", reauth_required: "forbidden",
  method_unsupported: "invalid", scope_required: "forbidden", review_required: "forbidden", forbidden: "forbidden", upstream: "upstream",
});

function refuse(reason: keyof typeof serviceAccountErrors, service: string, details?: Record<string, unknown>): never {
  throw serviceAccountErrors[reason]("Service account: " + reason, { key: SERVICE_REFUSAL_KEYS[reason] },
    { service_id: service, settings: connectionSettingsPath(service), ...details });
}

type Permissions = Pick<UnifiedPermissionService, "check"> | undefined;

function candidates(home: string, caller: ActionCallContext, use: ActionAccount, permissions: Permissions, selected?: string, action?: ActionReference) {
  const service = connectorHost().integrations.of(home).connectionService(use.service_id);
  const profile = service && connectorRequestServiceFrom(service.declaration);
  if (!service || !profile) refuse("account_unavailable", use.service_id);
  const rows = withConnectorConnections(home, (store, readProtocol) => {
    const all = selected === undefined ? store.list(use.service_id) : [store.get(selected)];
    return all.flatMap(row => {
      if (!row || row.service_id !== use.service_id || caller.account_visible?.(row.connection_id, action) === false) return [];
      const bindings = connectionAccess(home, permissions, caller, row.connection_id, CONNECTOR_RECORDS_READ_CAPABILITY_ID);
      if (!bindings) return [];
      const uses = bindings.map(binding => connectorBindingUseId(home, row.connection_id, { ...binding, scope_id: pluginBindingScope(binding) }));
      const method = row.auth_method;
      const problem = !row.enabled || row.disconnected_at ? "account_unavailable" as const
        : (method !== "oauth" && method !== "token") || !use.methods.includes(method) || !profile.credential[method] ? "method_unsupported" as const
        : shownState(home, row, store.state(row), lastConnectorCheck(store, row.connection_id)) !== "connected" ? "reauth_required" as const : undefined;
      const protocol = readProtocol(row.connection_id);
      const granted = protocol?.protocol === method && protocol.serviceId === use.service_id ? protocol.grantedScopes : undefined;
      // Only what the service itself named is known. A 403 may still say that one is missing.
      const mayLack = method === "token" ? granted === undefined : protocol?.scopesAssumed === true;
      const upgraded = granted?.some(scope => service.declaration.additional_scopes?.includes(scope)) ?? false;
      const unknownScopes = method === "token" && granted === undefined;
      const missing = unknownScopes ? [] : use.scopes?.filter(scope => !granted?.includes(scope)) ?? [];
      const label = row.account_label && row.account_label !== row.display_name ? `${row.display_name} · ${row.account_label}` : row.display_name;
      // The person chose this account for the plugin itself; one bound to a single record of it says nothing of its other calls.
      const chosen = bindings.some(binding => binding.project_id === undefined);
      return [{ row, uses, chosen, problem, missing, unknownScopes, mayLack, upgraded, origin: use.send?.origin ?? use.post?.origin ?? store.targetOrigin(row.connection_id) ?? profile.origins[0],
        choice: { account: row.connection_id, label, method } }];
    });
  }, true) ?? [];
  return { service, rows, profile };
}

/** The accounts that can be used now: of one service, or of every service that has any. The one the person chose for the calling plugin is first. */
export function listActionAccounts(home: string, caller: ActionCallContext, use: Partial<Pick<ActionAccount, "service_id" | "methods">>, permissions: Permissions) {
  const { methods = ["oauth", "token"] } = use, { integrations } = connectorHost();
  const services = use.service_id !== undefined ? [use.service_id] : [...new Set(withConnectorConnections(home, store => store.list().map(row => row.service_id), true) ?? [])]
    .filter(id => { const service = integrations.of(home).connectionService(id); return service && connectorRequestServiceFrom(service.declaration); });
  return services.flatMap(service_id => candidates(home, caller, { service_id, methods }, permissions).rows.filter(item => !item.problem)
    .sort((one, other) => Number(other.chosen) - Number(one.chosen)).map(item => ({ service_id, ...item.choice })));
}

function selectActionCandidate(home: string, caller: ActionCallContext, use: ActionAccount, provider: ActionProvider, permissions: Permissions, account: string | undefined, action: ActionReference) {
  const id = use.service_id;
  const { service, rows: reachable, profile } = candidates(home, caller, use, permissions, account, action);
  // What the person chose for the calling plugin comes before the other accounts it may reach, and also when it cannot be used now.
  const chosen = account === undefined ? reachable.filter(item => item.chosen) : [], rows = chosen.length ? chosen : reachable;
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
}

/** The account a call of this action would go out from now, with nothing sent yet; none where there is no usable one, or the caller would have to name it. */
export function chosenActionAccount(home: string, caller: ActionCallContext, use: ActionAccount, provider: ActionProvider, permissions: Permissions, action: ActionReference): string | undefined {
  try { return selectActionCandidate(home, caller, use, provider, permissions, undefined, action).choice.account; }
  catch (error) { if (error instanceof ActionError) return undefined; throw error; }
}

/**
 * The account one of a service's things is waited for with by this caller (S-97): the one it names, or else the one it would be read with. Refused as reading it with
 * `reader` would be now, and for what the account is not granted though hearing of it needs it (`scopes`).
 */
export function accountToHear(home: string, caller: ActionCallContext, reader: Pick<ActionView, "capability_id" | "action" | "provider">, permissions: Permissions, account: string | undefined, scopes: readonly string[] = []): string {
  const use = reader.action.account;
  if (!use) throw new ActionError("actions.forbidden", "Nothing of a service is read with this", { text_key: "common.error.forbidden" });
  return selectActionCandidate(home, caller, { ...use, scopes: [...new Set([...use.scopes ?? [], ...scopes])] }, reader.provider, permissions, account, { capability_id: reader.capability_id, provider_id: reader.provider.provider_id }).choice.account;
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

/** The reviewed content as the service must receive it, with its own markup characters escaped in the one text field that has them. */
function escapedContent(content: Record<string, unknown>, { field, prefix, characters, before_word = "" }: NonNullable<NonNullable<ActionAccount["send"]>["escape"]>) {
  const value = content[field];
  if (typeof value !== "string") return JSON.stringify(content);
  const letters = [...value];
  return JSON.stringify({ ...content, [field]: letters.map((letter, index) => characters.includes(letter)
    || before_word.includes(letter) && !/^[\p{L}\p{N}]$/u.test(letters[index + 1] ?? "") ? prefix + letter : letter).join("") });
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

interface ActionRequestContext {
  readonly use: ActionAccount;
  readonly sendRequests: ReadonlyArray<{ method: string; path: string }>;
  readonly fields: Record<string, unknown>;
  readonly target: { url: URL; content: Record<string, unknown> } | undefined;
  readonly nextPath: string | undefined;
  readonly origin: string;
  readonly reviewed: string | undefined;
  readonly message: string | false | undefined;
  readonly file: SelectedUpload | undefined;
  readonly confirmedPost: Extract<NonNullable<ActionAccount["post"]>, { fixed: unknown }> | undefined;
  readonly parameter: string | undefined;
  position(): string | null;
}

function validateActionRequest(
  ctx: ActionRequestContext,
  path: string,
  init: { method?: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE"; headers?: Record<string, string>; body?: string },
) {
  const { use, sendRequests, fields, target, nextPath, origin, reviewed, message, file, confirmedPost, parameter, position } = ctx;
  const id = use.service_id, { send, post } = use;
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
    } else if (send.escape) body = escapedContent(target!.content, send.escape);
  } else if (post) {
    if (method !== "POST" || !isDeepStrictEqual(headers, { "content-type": "application/json" }) ||
      path !== (nextPath ?? post.path) ||
      post.graphql === undefined && sendRequests.some(request => request.method === "POST" && matchesDeliveryPath(request.path, url))) refuse("forbidden", id);
    if (nextPath) {
      if (body !== JSON.stringify({ cursor: position() })) refuse("forbidden", id);
    } else body = checkPost(post, body, id, fields.query);
    if (confirmedPost && body !== reviewed) refuse("forbidden", id);
    if (parameter) {
      headers = confirmedPost ? {} : jsonHeader(parameter, body!);
      body = undefined;
    }
  } else if (method !== "GET" && method !== "HEAD") refuse("forbidden", id);
  return { method, url, headers, body };
}

async function encodeActionUpload(
  uploadSpec: NonNullable<NonNullable<ActionAccount["send"]>["upload"]>,
  file: SelectedUpload,
  reviewed: string | undefined,
  signal: AbortSignal,
): Promise<{ headers: Record<string, string>; upload: Uint8Array }> {
  let upload: Uint8Array = await file.read(signal);
  const { content_type, metadata_part, field } = uploadSpec;
  if (typeof metadata_part === "object") {
    const boundary = randomUUID();
    const headers = { "content-type": "multipart/related; boundary=" + boundary };
    upload = Buffer.concat([
      Buffer.from("--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + reviewed +
        "\r\n--" + boundary + "\r\nContent-Type: " + content_type + "\r\n\r\n"),
      upload, Buffer.from("\r\n--" + boundary + "--\r\n"),
    ]);
    return { headers, upload };
  }
  if (metadata_part) {
    const form = new FormData();
    form.append(metadata_part, reviewed!);
    form.append(field, new Blob([new Uint8Array(upload)], { type: content_type }), file.name);
    const encoded = new Response(form);
    return { headers: { "content-type": encoded.headers.get("content-type")! }, upload: Buffer.from(await encoded.arrayBuffer()) };
  }
  return { headers: { "content-type": content_type }, upload };
}

export function resolveActionAccount(home: string, caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown, permissions: Permissions,
  files: SavedFiles): ActionInputAuthority {
  const use = definition.action.account!, id = use.service_id;
  const { account: asked, ...fields } = input as Record<string, unknown>;
  // A thing of the service is read with the account its id names, and with no other.
  const named = isSubjectReader(definition.action) && typeof fields.subject_id === "string" ? parseServiceSubjectId(fields.subject_id)?.account : undefined, account = asked ?? named;
  if (account !== undefined && typeof account !== "string" || named !== undefined && account !== named) refuse("account_unavailable", id);
  const current_action = { capability_id: definition.capability_id, provider_id: provider.provider_id };
  const resolve = () => selectActionCandidate(home, caller, use, provider, permissions, account, current_action);
  const first = resolve();
  const { row, service, origin } = first;
  const direct = caller.audience === "user" && isDirectHuman(caller) && !connectorHost().setOffByPluginPage(caller);
  const { send, post } = use;
  const { cursor, ...query } = fields;
  const page = pageCursor(["text"], pageCaller({ ...caller, current_action }), [row.connection_id, canonicalJsonText(query)]);
  const position = () => page.decode(cursor as string | null)?.[0] ?? null;
  const jsonPost = post && post.graphql === undefined ? post : undefined;
  const confirmedPost = first.upgraded || first.unknownScopes ? jsonPost : undefined;
  const nextPath = jsonPost?.cursor_path && position() ? jsonPost.cursor_path : undefined;
  const path = send?.path ?? nextPath ?? post?.path;
  const target = path ? actionTarget(path, fields, origin, id) : undefined;
  const file = send?.upload && selectedUpload(home, caller, direct, fields[send.upload.field], files);
  if (target && send?.upload && file) {
    delete target.content[send.upload.field];
    const part = send.upload.metadata_part;
    if (typeof part === "object") target.content[part.filename] = file.name;
  }
  if (target && send?.graphql) target.content = { query: send.graphql, variables: target.content };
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
    refuse("scope_required", id, { ...first.choice, scopes: use.scopes, repair: row.auth_method === "token" ? "replace_token" : service.declaration.scope_upgrade });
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
  const requestCtx: ActionRequestContext = { use, sendRequests: service.sendRequests, fields, target, nextPath, origin, reviewed, message, file, confirmedPost, parameter, position };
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
        // A plugin's step sends only with the Host's proof of the person's decision about this very send (`approvedSend`).
        if (caller.audience !== "agent" && !(caller.audience === "workflow" && caller.reviewed_account)) refuse("forbidden", id);
        if (!caller.reviewed_account) {
          if (confirmedPost) refuse("review_required", id, { account: selection.account });
          refuse("forbidden", id);
        }
        caller.reviewed_account(execution.current_action!, input, selection);
      }
      const current = () => execution.assert_authority_current!();
      lifetime = createExecutionLifetime({ signal: execution.execution_signal, watch: { check: current, subscribe: changed => connectorHost().onPermissionRevoked(home, changed) } });
      const control = { signal: lifetime.signal, current, beforeEffect: execution.beforeEffect };
      return {
        cursor: { read() { current(); return position(); }, next(value) { current(); return page.encode(value); } },
        async request(reqPath, init = {}) {
          current();
          let { method, url, headers, body } = validateActionRequest(requestCtx, reqPath, init);
          let upload: Uint8Array | undefined;
          if (file && send?.upload) {
            ({ headers, upload } = await encodeActionUpload(send.upload, file, reviewed, control.signal));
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
                ...(send && first.mayLack ? { scopeRefused } : {}),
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
