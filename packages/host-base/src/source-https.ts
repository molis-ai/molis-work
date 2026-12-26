import { request, type RequestOptions } from "node:https";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isIP } from "node:net";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { isLocalOnlyHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { holdProxyTunnel, pinnedHttpOptions } from "./pinned-http.js";
import type { ConnectorCallControl, SourceResponse } from "@molis-ai/molis-work-contracts/services/connector-host";

class SourceError extends Error {
  constructor(readonly code: string, message = code) { super(message); }
}

const MAX_BYTES = 2 * 1024 * 1024;
const refusal = () => new SourceError("provider_protocol_invalid");

export function sourceUrl(address: string): URL {
  const url = URL.parse(address);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port) throw refusal();
  url.hostname = url.hostname.replace(/\.$/u, "");
  if (isLocalOnlyHostname(url.hostname) || isIP(url.hostname) || !url.hostname.includes(".")
    || !url.hostname.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(part))) throw refusal();
  url.hash = "";
  return url;
}

/** Consume a single fixed-address HTTPS response before releasing its request and agent. */
function readPinnedResponse(input: {
  url: URL; addresses: readonly string[]; headers: Record<string, string>; signal: AbortSignal; limit: number; current(): void;
  consume(response: Response): Promise<string>;
}): Promise<{ response: Response; body: string }> {
  input.signal.throwIfAborted();
  let route: RequestOptions;
  try { route = pinnedHttpOptions(input.url, input.addresses); }
  catch { throw new SourceError("provider_not_configured", "The system proxy cannot be used"); }
  const tunnel = holdProxyTunnel(route);
  return new Promise((resolve, reject) => {
    let received = false, withdrawn: { readonly error: unknown } | undefined;
    const req = request({ hostname: input.url.hostname, servername: input.url.hostname, port: 443, path: input.url.pathname + input.url.search, method: "GET",
      signal: input.signal, rejectUnauthorized: true, maxHeaderSize: 16_384, headers: { ...input.headers, Host: input.url.host, "Accept-Encoding": "identity" },
      ...route }, response => {
      received = true;
      const headers = new Headers();
      for (const [name, value] of Object.entries(response.headers)) {
        if (Array.isArray(value)) for (const entry of value) headers.append(name, entry);
        else if (value !== undefined) headers.set(name, value);
      }
      const status = response.statusCode ?? 0;
      let decoded: Readable = response;
      const consume = async () => {
        input.signal.throwIfAborted();
        if (status < 200 || status >= 300 || status === 204 || status === 205) return { response: new Response(null, { status, headers }), body: "" };
        if (Number(headers.get("content-length")) > input.limit) throw new SourceError("content_too_large");
        let bytes = 0;
        response.on("data", (chunk: Buffer) => { bytes += chunk.byteLength; if (bytes > input.limit) response.destroy(new SourceError("content_too_large")); });
        const encoding = (headers.get("content-encoding") ?? "").toLowerCase().trim() || "identity";
        if (encoding !== "identity") {
          const decompressor = encoding === "gzip" ? createGunzip() : encoding === "br" ? createBrotliDecompress() : encoding === "deflate" ? createInflate() : null;
          if (!decompressor) throw new SourceError("provider_protocol_invalid");
          decoded = decompressor;
          response.on("error", error => decoded.destroy(error));
          response.on("aborted", () => decoded.destroy(new SourceError("provider_unavailable")));
          response.pipe(decompressor);
        }
        const view = new Response(Readable.toWeb(decoded) as ReadableStream<Uint8Array>, { status, headers });
        return { response: view, body: await input.consume(view) };
      };
      const release = async () => { decoded.destroy(); response.destroy(); req.destroy(); await closed; };
      void consume().then(async value => { await release(); resolve(value); }, async error => {
        await release(); reject(input.signal.aborted ? input.signal.reason : error instanceof SourceError ? error : new SourceError("provider_unavailable"));
      }).catch(reject);
    });
    const closed = new Promise<void>(resolveClose => req.once("close", () => resolveClose()));
    // Cancelling while the proxy's tunnel is being made leaves that connection open and silent; ending it makes the request report.
    const abort = () => tunnel.close(new Error("Source read cancelled"));
    input.signal.addEventListener("abort", abort, { once: true });
    void closed.then(() => input.signal.removeEventListener("abort", abort));
    req.once("socket", () => {
      tunnel.handOver();
      // Making the tunnel took its time: whoever asked may not any more.
      try { input.current(); } catch (error) { withdrawn = { error }; req.destroy(); }
    });
    req.once("error", error => {
      tunnel.close(error);
      if (!received) void closed.then(() => reject(withdrawn ? withdrawn.error : input.signal.aborted ? input.signal.reason : new SourceError("provider_unavailable")));
    });
    req.end();
  });
}

type Validators = Parameters<NonNullable<ConnectorCallControl["request"]>>[0];
type Fetch = (address: string, init: RequestInit) => Promise<Response>;

export async function readSource(address: URL, route: "typed" | "preset" | "template", validators: Validators,
  call: Pick<ConnectorCallControl, "signal" | "beforeEffect" | "current">, ports: { lookup?: typeof lookupPublicAddresses; fetch?: Fetch } = {}): Promise<SourceResponse> {
  const headers: Record<string, string> = { "User-Agent": "Molis Work", Accept: "*/*" };
  if (validators !== undefined) {
    if (!validators || typeof validators !== "object" || Array.isArray(validators)) throw refusal();
    for (const [name, value] of Object.entries(validators)) {
      if ((name !== "etag" && name !== "last_modified") || typeof value !== "string" || value.length > 1024 || /[\x00-\x1f\x7f]/u.test(value)) throw refusal();
      headers[name === "etag" ? "If-None-Match" : "If-Modified-Since"] = value;
    }
  }
  let url = address;
  const { signal } = call;
  for (let hop = 0; ; hop++) {
    await call.beforeEffect();
    const checked = ports.fetch && !ports.lookup ? undefined : await checkedAddresses(url.hostname, signal, ports.lookup);
    call.current();
    const result = checked && await readPinnedResponse({ url, addresses: checked, headers, signal, limit: MAX_BYTES, current: () => call.current(), consume: response => readBoundedResponse(response, MAX_BYTES) });
    const response = result?.response ?? await ports.fetch!(url.href, { method: "GET", redirect: "manual", headers, signal });
    const { status } = response;
    if (!response.ok) await response.body?.cancel();
    call.current();
    const location = response.headers.get("location");
    if ([301, 302, 303, 307, 308].includes(status) && location && hop < 2) {
      url = sourceUrl(new URL(location, url).href);
      if (url.origin !== address.origin || route === "template" && url.href !== address.href) throw refusal();
      continue;
    }
    const body = result?.body ?? (response.ok ? await readBoundedResponse(response, MAX_BYTES) : "");
    call.current();
    return { status, body, final_url: url.href, etag: response.headers.get("etag") ?? undefined,
      last_modified: response.headers.get("last-modified") ?? undefined, content_type: response.headers.get("content-type") ?? undefined };
  }
}

async function lookupPublicAddresses(hostname: string): Promise<readonly string[]> {
  const dns = await import("node:dns/promises");
  return (await dns.lookup(hostname, { all: true, verbatim: true })).map((record) => record.address);
}

/** The first of them, for a program that is told one (Git). */
export async function checkedAddress(hostname: string, signal: AbortSignal): Promise<{ address: string; family: 4 | 6 }> {
  const [address] = await checkedAddresses(hostname, signal);
  return { address: address!, family: isIP(address!) as 4 | 6 };
}

/** Every address of the name, each of them public; one that is not refuses the name. */
async function checkedAddresses(
  hostname: string,
  signal: AbortSignal,
  lookup = lookupPublicAddresses,
): Promise<readonly string[]> {
  signal.throwIfAborted();
  let addresses: readonly string[];
  try {
    addresses = await new Promise<readonly string[]>((resolve, reject) => {
      const finish = (error: unknown, value?: readonly string[]) => {
        signal.removeEventListener("abort", abort);
        if (error !== undefined) reject(error); else resolve(value!);
      };
      const abort = () => finish(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      void Promise.resolve().then(() => { signal.throwIfAborted(); return lookup(hostname); })
        .then(value => finish(undefined, value), error => finish(error)).catch(reject);
      if (signal.aborted) abort();
    });
  } catch {
    if (signal.aborted) throw signal.reason;
    throw new SourceError("provider_unavailable");
  }
  signal.throwIfAborted();
  if (addresses.length === 0 || addresses.some(address => !isPublicAddress(address, { fakeIpProxy: true }))) {
    throw refusal();
  }
  if (!addresses.every(address => isIP(address))) throw refusal();
  return addresses;
}

async function readBoundedResponse(response: Response, limit: number): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    await response.body?.cancel();
    throw new SourceError("content_too_large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new SourceError("content_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}
