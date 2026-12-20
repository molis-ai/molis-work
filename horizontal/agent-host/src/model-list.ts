import type { LookupAddress } from "node:dns";
import { Agent as HttpAgent, request as httpRequest, type ClientRequest, type IncomingMessage, type RequestOptions as HttpRequestOptions } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest, type RequestOptions as HttpsRequestOptions } from "node:https";
import { isIP } from "node:net";
import type { Duplex, Readable, Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLocalOnlyHostname, isLoopbackHostname, isLoopbackHttpUrl } from "@molis-ai/molis-work-contracts/platform/loopback";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { anthropicApiUrl, anthropicHeaders, type ModelApiFormat } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { resolveModelHostname } from "./adapters/node-model-dns.js";

// Asking a model service which models it offers (spec assistant-service-connections §13.2, PF-A04): the settings page lists them to pick
// from instead of copying names by hand. It is not an inference call and Prologue has no such request, so it is built and sent here, by
// the one package that talks to model providers, to the same Base URL a Run uses and under the same rule (HTTPS, or HTTP on this
// machine). Which key may go to that address is the Host's decision, made before it calls. Nothing is kept: the list only feeds the picker.

export const modelListErrors = defineErrorCodes("agent.model_list", {
  invalid_url: "invalid", key_rejected: "forbidden", unsupported: "not_found", rate_limited: "rate_limited",
  provider_failed: "unavailable", unreachable: "unavailable", response_invalid: "invalid",
});

/** Sends one GET and gives back the status and body. The default is `fetchModelList`; tests pass their own. */
export type ModelListSend = (request: { url: URL; headers: Readonly<Record<string, string>> }, signal: AbortSignal) => Promise<{ status: number; body: string }>;
type ModelListResolveHost = (hostname: string) => Promise<readonly string[]>;
export interface ModelListTransport {
  readonly http?: typeof httpRequest;
  readonly https?: typeof httpsRequest;
}
export interface ListedModel { model_id: string; display_name?: string }

// R8 L5-16: host-owned bounded buffer. One page of a third party's answer is read whole into memory before parsing; past it the
// list is refused with `response_invalid` / `too_large` (the page asks for the name by hand), never cut short.
const MAX_BODY = 4 * 1024 * 1024;
// R8 L5: bound pagination depth and retained model count so a misbehaving server cannot loop or grow memory unboundedly.
const MAX_PAGES = 100;
const MAX_MODELS = 10_000;

const invalidUrl = () => modelListErrors.invalid_url("Model service base URL violates the endpoint policy", { key: "workbench.model-provider-list.base-url-must-use-https-http-machine-no" });
const bareHostname = (endpoint: URL) => endpoint.hostname.startsWith("[") && endpoint.hostname.endsWith("]") ? endpoint.hostname.slice(1, -1) : endpoint.hostname;
const hasModelProxy = () => ["https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"].some(name => Boolean(process.env[name]));

/** Enforces HTTPS (or loopback HTTP for local models) and blocks private, link-local, metadata, ULA and local-only literals (C-04). */
function assertModelListUrl(endpoint: URL, allowQuery = false): void {
  if ((endpoint.protocol !== "https:" && !isLoopbackHttpUrl(endpoint)) || endpoint.username || endpoint.password || (!allowQuery && endpoint.search) || endpoint.hash) {
    throw invalidUrl();
  }
  const host = bareHostname(endpoint);
  if (isLoopbackHostname(host)) return;
  if (isLocalOnlyHostname(host)) throw invalidUrl();
  if (isIP(host) !== 0 && !isPublicAddress(host)) throw invalidUrl();
}

async function assertModelListAddress(endpoint: URL, signal: AbortSignal, resolveHost: ModelListResolveHost): Promise<readonly LookupAddress[]> {
  // Built request URLs carry pagination/limit query params (`?limit=1000`, `?after=...`); base URLs forbid them in `modelListRequest`.
  assertModelListUrl(endpoint, true);
  signal.throwIfAborted();
  const host = bareHostname(endpoint);
  const literal = isIP(host);
  if (literal !== 0) return [{ address: host, family: literal as 4 | 6 }];
  let addresses: readonly string[];
  try { addresses = await resolveHost(host); }
  catch (error) {
    if (signal.aborted) throw signal.reason;
    const code = errorCode(error);
    const reason = code === "ENOTFOUND" || code === "EAI_AGAIN" ? "dns" : "unreachable";
    const key = reason === "dns" ? "workbench.model-provider-setup.host-address-could-not-be-found-check-base"
      : "workbench.model-provider-setup.could-not-connect-address-check-base-url-network";
    throw modelListErrors.unreachable(`Model list host resolution failed (${reason})`, { key }, { reason });
  }
  signal.throwIfAborted();
  const loopbackHost = isLoopbackHostname(host);
  const fakeIpProxy = !loopbackHost && hasModelProxy();
  const pinned: LookupAddress[] = [];
  for (const address of addresses) {
    const family = isIP(address);
    if (family === 0 || address.includes("%")
      || (loopbackHost ? !isLoopbackHostname(address, { numeric: true }) : !isPublicAddress(address, { fakeIpProxy }))) {
      throw invalidUrl();
    }
    pinned.push({ address, family: family as 4 | 6 });
  }
  if (!pinned.length) throw invalidUrl();
  return pinned;
}

/**
 * The request for one page of a format's list: Anthropic's `/v1/models` beside `/v1/messages`, OpenAI's `/models` beside
 * `/chat/completions`. `after` is the cursor the previous page gave: Anthropic names it `after_id`, OpenAI-style lists `after`.
 */
export function modelListRequest(baseUrl: string, format: ModelApiFormat, apiKey: string, after?: string): { url: URL; headers: Record<string, string> } {
  let endpoint: URL;
  try { endpoint = new URL(baseUrl); } catch { throw modelListErrors.invalid_url("Invalid model service base URL", { key: "workbench.model-provider-list.base-url-must-be-full-address" }); }
  assertModelListUrl(endpoint);
  const base = endpoint.href.replace(/\/+$/u, "");
  // An empty key is a model reached without one (D-30): the request names none.
  if (format === "anthropic-messages") {
    // R8: third-party fixed format. 1000 is the largest page Anthropic's list accepts; the rest comes by `after_id`.
    const url = new URL(anthropicApiUrl(base, "models"));
    url.searchParams.set("limit", "1000");
    if (after) url.searchParams.set("after_id", after);
    return { url, headers: { ...anthropicHeaders(apiKey), accept: "application/json" } };
  }
  const url = new URL(`${base}/models`);
  if (after) url.searchParams.set("after", after);
  return { url, headers: { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), accept: "application/json" } };
}

export interface ModelListPage { models: ListedModel[]; /** The cursor for the next page; absent on the last one. */ after?: string }

/**
 * Reads one page of `{ data: [{ id, display_name? }], has_more?, last_id? }`, the shape both formats answer with. A page that
 * says `has_more` names where the next one starts: its `last_id`, else the id of its last entry.
 */
export function readModelListPage(body: string): ModelListPage {
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { throw modelListErrors.response_invalid("Model list response is not JSON", { key: "workbench.model-provider-list.service-s-answer-not-model-list-check-base" }); }
  const data = parsed && typeof parsed === "object" && "data" in parsed && Array.isArray(parsed.data) ? parsed.data as unknown[] : null;
  if (!data) throw modelListErrors.response_invalid("Model list response has no data array", { key: "workbench.model-provider-list.service-s-answer-not-model-list-check-base" });
  const models: ListedModel[] = [];
  let lastId = "";
  for (const entry of data) {
    if (!entry || typeof entry !== "object" || !("id" in entry) || typeof entry.id !== "string") continue;
    lastId = entry.id;
    const id = entry.id.trim();
    if (!id) continue;
    const name = "display_name" in entry && typeof entry.display_name === "string" ? entry.display_name.trim() : "";
    models.push({ model_id: id, ...(name && name !== id ? { display_name: name } : {}) });
  }
  const paging = parsed as { has_more?: unknown; last_id?: unknown };
  if (paging.has_more !== true) return { models };
  const after = typeof paging.last_id === "string" && paging.last_id ? paging.last_id : lastId;
  if (!after) throw modelListErrors.response_invalid("Model list response has no next page cursor", { key: "workbench.model-provider-list.error.paging" }, { reason: "paging" });
  return { models, after };
}

class OneHttpConnection extends HttpAgent {
  readonly #onError: (error: Error) => void;
  constructor(onError: (error: Error) => void) {
    super({ keepAlive: false });
    this.#onError = onError;
  }
  createConnection(options: HttpRequestOptions, callback?: (error: Error | null, stream: Duplex) => void): Duplex {
    const connection = (HttpAgent.prototype as unknown as {
      createConnection(opts: HttpRequestOptions, cb?: (error: Error | null, stream: Duplex) => void): Duplex;
    }).createConnection.call(this, options, callback);
    connection?.on("error", this.#onError);
    return connection;
  }
}

class OneHttpsConnection extends HttpsAgent {
  readonly #onError: (error: Error) => void;
  constructor(onError: (error: Error) => void) {
    super({ keepAlive: false });
    this.#onError = onError;
  }
  override createConnection(options: HttpsRequestOptions, callback?: (error: Error | null, stream: Duplex) => void): Duplex | null | undefined {
    const connection = super.createConnection(options, callback);
    connection?.on("error", this.#onError);
    return connection;
  }
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("code" in error && typeof error.code === "string" && error.code) return error.code;
  if ("cause" in error) {
    const nested = errorCode(error.cause);
    if (nested) return nested;
  }
  if ("errors" in error && Array.isArray(error.errors)) {
    for (const item of error.errors) {
      const nested = errorCode(item);
      if (nested) return nested;
    }
  }
  return undefined;
}

function unreachableError(error: unknown): Error {
  const code = errorCode(error);
  const reason = code === "ENOTFOUND" || code === "EAI_AGAIN" ? "dns" : code === "ECONNREFUSED" ? "refused" : "unreachable";
  const key = reason === "dns" ? "workbench.model-provider-setup.host-address-could-not-be-found-check-base"
    : reason === "refused" ? "workbench.model-provider-setup.could-not-connect-nothing-listening-there-check-base"
    : "workbench.model-provider-setup.could-not-connect-address-check-base-url-network";
  return modelListErrors.unreachable(`Model list connection failed (${reason})`, { key }, { reason });
}

function decoderOf(encoding: string, source: Readable): Readable | null {
  if (!encoding || encoding === "identity") return source;
  if (encoding === "gzip" || encoding === "x-gzip") return createGunzip();
  if (encoding === "br") return createBrotliDecompress();
  if (encoding === "deflate") return createInflate();
  return null;
}

/** Opens one unpooled HTTP(S) GET pinned to the verified lookup addresses (C-04 / S-10), never following redirects. */
async function openPinnedModelList(
  request: { url: URL; headers: Readonly<Record<string, string>> },
  pinned: readonly LookupAddress[],
  signal: AbortSignal,
  transport?: ModelListTransport,
): Promise<IncomingMessage> {
  signal.throwIfAborted();
  const host = bareHostname(request.url);
  const isHttps = request.url.protocol === "https:";
  const literal = isIP(host) !== 0;
  const port = request.url.port ? Number(request.url.port) : (isHttps ? 443 : 80);
  const path = request.url.pathname + request.url.search;
  const headers: Record<string, string> = { "accept-encoding": "gzip, br" };
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.toLowerCase() !== "accept-encoding") headers[name] = value;
  }
  // Pin DNS to the addresses verified by `assertModelListAddress`; never query the resolver a second time.
  const lookup = (
    _hostname: string,
    lookupOptions: { all?: boolean } | number | undefined,
    callback: (error: Error | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    process.nextTick(() => {
      if (signal.aborted) {
        callback(Object.assign(new Error("Model list request aborted"), { code: "ABORT_ERR" }), []);
        return;
      }
      if (typeof lookupOptions === "object" && lookupOptions?.all) callback(null, [...pinned]);
      else callback(null, pinned[0]!.address, pinned[0]!.family);
    });
  };
  return await new Promise<IncomingMessage>((resolve, reject) => {
    let settled = false;
    let outgoing: ClientRequest | undefined;
    let early: Error | undefined;
    const done = (response: IncomingMessage) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(response);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      reject(signal.aborted ? signal.reason : error);
    };
    const onAbort = () => {
      outgoing?.destroy();
      fail(signal.reason);
    };
    const onSocketError = (error: Error) => {
      if (outgoing) outgoing.destroy(error);
      else early ??= error;
    };
    const onResponse = (response: IncomingMessage) => {
      if (signal.aborted) {
        response.destroy();
        fail(signal.reason);
        return;
      }
      done(response);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      if (isHttps) {
        const send = transport?.https ?? httpsRequest;
        const agent = new OneHttpsConnection(onSocketError);
        outgoing = send({
          protocol: "https:",
          hostname: host,
          port,
          path,
          method: "GET",
          headers,
          lookup: lookup as never,
          servername: literal ? undefined : host,
          signal,
          agent,
        }, onResponse);
      } else {
        const send = transport?.http ?? httpRequest;
        const agent = new OneHttpConnection(onSocketError);
        outgoing = send({
          protocol: "http:",
          hostname: host,
          port,
          path,
          method: "GET",
          headers,
          lookup: lookup as never,
          signal,
          agent,
        }, onResponse);
      }
    } catch (error) {
      fail(error);
      return;
    }
    outgoing.once("socket", () => {
      if (outgoing?.reusedSocket) outgoing.destroy(new Error("Reused socket bypassed DNS pinning"));
    });
    outgoing.on("error", error => fail(error));
    if (early) {
      outgoing.destroy(early);
      return;
    }
    outgoing.end();
  });
}

function readModelListBody(response: IncomingMessage, signal: AbortSignal): Promise<string> {
  if (signal.aborted) {
    response.destroy();
    return Promise.reject(signal.reason);
  }
  const encoding = String(response.headers["content-encoding"] ?? "").trim().toLowerCase();
  const decoded = decoderOf(encoding, response);
  if (!decoded) {
    response.destroy();
    return Promise.reject(modelListErrors.response_invalid(
      "Model list response uses an unsupported encoding",
      { key: "workbench.model-provider-list.service-s-answer-not-model-list-check-base" },
    ));
  }
  const tooLarge = () => modelListErrors.response_invalid(
    "Model list response exceeds the page limit",
    { key: "workbench.model-provider-list.model-list-service-too-large-type-model-name" },
    { reason: "too_large" },
  );
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let wireBytes = 0;
    let decodedBytes = 0;
    const chunks: Uint8Array[] = [];
    const settle = (error: unknown, result: string) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (error !== undefined) {
        response.destroy();
        if (decoded !== response) decoded.destroy();
        reject(error);
      } else {
        resolve(result);
      }
    };
    const onAbort = () => settle(signal.reason, "");
    signal.addEventListener("abort", onAbort, { once: true });
    response.on("error", error => settle(signal.aborted ? signal.reason : unreachableError(error), ""));
    response.on("aborted", () => settle(signal.aborted ? signal.reason : unreachableError(new Error("Response aborted")), ""));
    response.on("close", () => {
      if (!settled && response.complete === false) {
        settle(signal.aborted ? signal.reason : unreachableError(new Error("Response closed before completion")), "");
      }
    });
    response.on("data", (chunk: Uint8Array | string) => {
      wireBytes += Buffer.byteLength(chunk);
      if (wireBytes > MAX_BODY) settle(tooLarge(), "");
    });
    if (decoded !== response) {
      response.on("end", () => {
        if (wireBytes === 0) settle(undefined, "");
      });
      decoded.on("error", () => settle(
        signal.aborted ? signal.reason : modelListErrors.response_invalid(
          "Model list response decompression failed",
          { key: "workbench.model-provider-list.service-s-answer-not-model-list-check-base" },
        ),
        "",
      ));
    }
    decoded.on("data", (chunk: Uint8Array | string) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      decodedBytes += bytes.byteLength;
      if (decodedBytes > MAX_BODY) settle(tooLarge(), "");
      else chunks.push(bytes);
    });
    decoded.on("end", () => settle(undefined, Buffer.concat(chunks).toString("utf8")));
    if (decoded !== response) response.pipe(decoded as Transform);
  });
}

/** One GET: verifies endpoint and pins resolved addresses (C-04 / S-10), no redirect followed (the key would go along), caller cancellation, at most 4 MiB read per page. */
export async function fetchModelList(
  request: { url: URL; headers: Readonly<Record<string, string>> },
  signal: AbortSignal,
  resolveHost: ModelListResolveHost = resolveModelHostname,
  transport?: ModelListTransport,
): Promise<{ status: number; body: string }> {
  const pinned = await assertModelListAddress(request.url, signal, resolveHost);
  let response: IncomingMessage;
  try { response = await openPinnedModelList(request, pinned, signal, transport); }
  catch (error) {
    if (signal.aborted) throw signal.reason;
    throw unreachableError(error);
  }
  const status = response.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    response.destroy();
    return { status, body: "" };
  }
  return { status, body: await readModelListBody(response, signal) };
}

/**
 * Every model a service offers to this key, page after page until the service says there is no more; each once, sorted by
 * id. A refusal says why in words the page can show; the key is never in it.
 */
export async function listProviderModels(
  input: { base_url: string; api_format: ModelApiFormat; api_key: string },
  options: { signal?: AbortSignal; send?: ModelListSend; resolveHost?: ModelListResolveHost } = {},
): Promise<ListedModel[]> {
  const signal = options.signal ?? new AbortController().signal;
  const send = options.send ?? ((request, abortSignal) => fetchModelList(request, abortSignal, options.resolveHost));
  const models = new Map<string, ListedModel>(), asked = new Set<string>();
  let after: string | undefined;
  let pages = 0;
  do {
    if (++pages > MAX_PAGES) throw modelListErrors.response_invalid("Model list exceeds the page count limit", { key: "workbench.model-provider-list.error.paging" }, { reason: "paging" });
    const page = readModelListPage(await askPage(send, modelListRequest(input.base_url, input.api_format, input.api_key, after), signal));
    for (const model of page.models) {
      if (!models.has(model.model_id)) {
        if (models.size >= MAX_MODELS) throw modelListErrors.response_invalid("Model list exceeds the total model limit", { key: "workbench.model-provider-list.model-list-service-too-large-type-model-name" }, { reason: "too_large" });
        models.set(model.model_id, model);
      }
    }
    // A cursor that comes back again would ask for the same page forever.
    if (page.after && asked.has(page.after)) throw modelListErrors.response_invalid("Model list cursor repeated", { key: "workbench.model-provider-list.error.paging" }, { reason: "paging" });
    after = page.after;
    if (after) asked.add(after);
  } while (after);
  return [...models.values()].sort((a, b) => compareCodeUnits(a.model_id, b.model_id));
}

async function askPage(send: ModelListSend, request: { url: URL; headers: Readonly<Record<string, string>> }, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const answer = await send(request, signal);
  signal.throwIfAborted();
  if (answer.status === 401 || answer.status === 403) throw modelListErrors.key_rejected("Model service rejected list credentials", { key: "workbench.model-provider-list.service-rejected-api-key-status-check-key-correct", args: { status: answer.status } }, { status: answer.status });
  if (answer.status === 404 || answer.status === 405) throw modelListErrors.unsupported("Model service has no list endpoint", { key: "workbench.model-provider-list.service-does-not-list-its-models-type-model" });
  // The answer carries the status only, so a throttle and an exhausted account read the same (the 11-05 decision on 429).
  if (answer.status === 429) throw modelListErrors.rate_limited("Model service returned 429 for the list", { key: "workbench.model-provider-list.service-says-there-too-many-requests-quota-used" });
  if (answer.status < 200 || answer.status >= 300) throw modelListErrors.provider_failed("Model list request failed", { key: "workbench.model-provider-list.service-did-not-return-model-list-status-try", args: { status: answer.status } }, { status: answer.status });
  return answer.body;
}
