import { isIP } from "node:net";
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

async function assertModelListAddress(endpoint: URL, signal: AbortSignal, resolveHost: ModelListResolveHost): Promise<void> {
  // Built request URLs carry pagination/limit query params (`?limit=1000`, `?after=...`); base URLs forbid them in `modelListRequest`.
  assertModelListUrl(endpoint, true);
  const host = bareHostname(endpoint);
  if (isIP(host) !== 0) return;
  signal.throwIfAborted();
  let addresses: readonly string[];
  try { addresses = await resolveHost(host); }
  catch (error) {
    if (signal.aborted) throw signal.reason;
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    const reason = code === "ENOTFOUND" || code === "EAI_AGAIN" ? "dns" : "unreachable";
    const key = reason === "dns" ? "workbench.model-provider-setup.host-address-could-not-be-found-check-base"
      : "workbench.model-provider-setup.could-not-connect-address-check-base-url-network";
    throw modelListErrors.unreachable(`Model list host resolution failed (${reason})`, { key }, { reason });
  }
  signal.throwIfAborted();
  const loopbackHost = isLoopbackHostname(host);
  const fakeIpProxy = !loopbackHost && hasModelProxy();
  if (!addresses.length || addresses.some(address => isIP(address) === 0 || address.includes("%")
    || (loopbackHost ? !isLoopbackHostname(address, { numeric: true }) : !isPublicAddress(address, { fakeIpProxy })))) {
    throw invalidUrl();
  }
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

/** One GET: verifies endpoint and resolved addresses (C-04), no redirect followed (the key would go along), caller cancellation, at most 4 MiB read per page. */
export async function fetchModelList(
  request: { url: URL; headers: Readonly<Record<string, string>> },
  signal: AbortSignal,
  resolveHost: ModelListResolveHost = resolveModelHostname,
): Promise<{ status: number; body: string }> {
  await assertModelListAddress(request.url, signal, resolveHost);
  let response: Response;
  try { response = await fetch(request.url, { headers: request.headers, redirect: "manual", signal }); }
  catch (error) {
    if (signal.aborted) throw signal.reason;
    const cause = error instanceof Error ? error.cause : undefined;
    const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
    const reason = code === "ENOTFOUND" || code === "EAI_AGAIN" ? "dns" : code === "ECONNREFUSED" ? "refused" : "unreachable";
    const key = reason === "dns" ? "workbench.model-provider-setup.host-address-could-not-be-found-check-base"
      : reason === "refused" ? "workbench.model-provider-setup.could-not-connect-nothing-listening-there-check-base"
      : "workbench.model-provider-setup.could-not-connect-address-check-base-url-network";
    throw modelListErrors.unreachable(`Model list connection failed (${reason})`, { key }, { reason });
  }
  if (response.status < 200 || response.status >= 300 || !response.body) {
    await response.body?.cancel();
    return { status: response.status, body: "" };
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) { await reader.cancel(); throw modelListErrors.response_invalid("Model list response exceeds the page limit", { key: "workbench.model-provider-list.model-list-service-too-large-type-model-name" }, { reason: "too_large" }); }
      chunks.push(value);
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error;
  }
  return { status: response.status, body: Buffer.concat(chunks).toString("utf8") };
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
