import { Agent, globalAgent, request, type AgentOptions } from "node:https";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { isIP } from "node:net";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { isLocalOnlyHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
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

/** The Node global agent records the effective startup flag, including NODE_OPTIONS and NODE_USE_ENV_PROXY. */
function environmentProxy(): boolean {
  const env = (globalAgent.options as AgentOptions & { proxyEnv?: NodeJS.ProcessEnv }).proxyEnv;
  if (!env) return false;
  // Match fetch's lowercase-first lookup and its HTTPS → HTTP proxy fallback. No values leave this boundary.
  return Boolean((env.https_proxy ?? env.HTTPS_PROXY) || (env.http_proxy ?? env.HTTP_PROXY));
}

/** Consume a single fixed-address HTTPS response before releasing its request and agent. */
function readPinnedResponse(input: {
  url: URL; address: string; family: 4 | 6; headers: Record<string, string>; signal: AbortSignal; limit: number;
  consume(response: Response): Promise<string>;
}): Promise<{ response: Response; body: string }> {
  input.signal.throwIfAborted();
  const agent = new Agent({ keepAlive: false });
  return new Promise((resolve, reject) => {
    let received = false;
    const req = request({ hostname: input.url.hostname, servername: input.url.hostname, family: input.family,
      port: 443, path: input.url.pathname + input.url.search, method: "GET", signal: input.signal, agent,
      rejectUnauthorized: true, maxHeaderSize: 16_384,
      headers: { ...input.headers, Host: input.url.host, "Accept-Encoding": "identity" },
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, [{ address: input.address, family: input.family }]);
        else callback(null, input.address, input.family);
      },
    }, response => {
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
      const release = async () => { decoded.destroy(); response.destroy(); req.destroy(); agent.destroy(); await closed; };
      void consume().then(async value => { await release(); resolve(value); }, async error => {
        await release(); reject(input.signal.aborted ? input.signal.reason : error instanceof SourceError ? error : new SourceError("provider_unavailable"));
      }).catch(reject);
    });
    const closed = new Promise<void>(resolveClose => req.once("close", () => resolveClose()));
    req.once("error", () => {
      agent.destroy();
      if (!received) void closed.then(() => reject(input.signal.aborted ? input.signal.reason : new SourceError("provider_unavailable")));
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
  const proxy = environmentProxy();
  if (proxy && route === "typed") throw new SourceError("provider_not_configured", "启用环境代理时无法固定手填地址的解析结果");
  let url = address;
  const { signal } = call;
  for (let hop = 0; ; hop++) {
    await call.beforeEffect();
    const pinned = proxy || (ports.fetch && !ports.lookup) ? undefined : await checkedAddress(url.hostname, ports.lookup ?? lookupPublicAddresses, signal);
    call.current();
    const result = pinned && await readPinnedResponse({ url, ...pinned, headers, signal, limit: MAX_BYTES, consume: response => readBoundedResponse(response, MAX_BYTES) });
    const response = result?.response ?? await (ports.fetch ?? fetch)(url.href, { method: "GET", redirect: "manual", headers, signal });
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

async function checkedAddress(
  hostname: string,
  lookup: (hostname: string) => Promise<readonly string[]>,
  signal: AbortSignal,
): Promise<{ address: string; family: 4 | 6 }> {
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
  const address = addresses[0]!, family = isIP(address);
  if (family !== 4 && family !== 6) throw refusal();
  return { address, family };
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
