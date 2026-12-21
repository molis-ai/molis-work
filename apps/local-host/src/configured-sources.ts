import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { Agent, globalAgent, request as httpsRequest, type AgentOptions } from "node:https";
import { isIP } from "node:net";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLocalOnlyHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION, type SourceConfiguration, type SourceValues } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import type { ConnectorCallControl, ConnectorPollResult, SourceResponse } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginConnectorPort } from "@molis-ai/molis-work-plugin-runtime";
import { evidenceContentRef } from "@molis-ai/molis-work-storage";
import { assertProviderEvents, untilAborted } from "./connectors/access.js";
import type { IntegrationRegistry } from "./integration-registry.js";
import { GIT, spawnVcsProcess, vcsEnvironment } from "./plugin-vcs-service.js";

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
  url: URL;
  address: string;
  family: 4 | 6;
  headers: Record<string, string>;
  signal: AbortSignal;
  limit: number;
  consume(response: Response): Promise<string>;
}): Promise<{ response: Response; body: string }> {
  input.signal.throwIfAborted();
  const agent = new Agent({ keepAlive: false });
  return new Promise((resolve, reject) => {
    let received = false;
    const req = httpsRequest({
      hostname: input.url.hostname,
      servername: input.url.hostname,
      family: input.family,
      port: 443,
      path: input.url.pathname + input.url.search,
      method: "GET",
      signal: input.signal,
      agent,
      rejectUnauthorized: true,
      maxHeaderSize: 16_384,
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
type SourceFetch = (address: string, init: RequestInit) => Promise<Response>;

export async function readSource(
  address: URL,
  route: "typed" | "preset" | "template",
  validators: Validators,
  call: Pick<ConnectorCallControl, "signal" | "beforeEffect" | "current">,
  ports: { lookup?: typeof lookupPublicAddresses; fetch?: SourceFetch } = {},
): Promise<SourceResponse> {
  const headers: Record<string, string> = { "User-Agent": "Molis Work", Accept: "*/*" };
  if (validators !== undefined) {
    if (!validators || typeof validators !== "object" || Array.isArray(validators)) throw refusal();
    for (const [name, value] of Object.entries(validators)) {
      if ((name !== "etag" && name !== "last_modified") || typeof value !== "string" || value.length > 1024 || /[\x00-\x1f\x7f]/u.test(value)) throw refusal();
      headers[name === "etag" ? "If-None-Match" : "If-Modified-Since"] = value;
    }
  }
  const proxy = environmentProxy();
  if (proxy && route === "typed") throw new SourceError("provider_not_configured", "Cannot pin a typed address through an environment proxy");
  let url = address;
  const { signal } = call;
  for (let hop = 0; ; hop++) {
    await call.beforeEffect();
    const pinned = proxy || (ports.fetch && !ports.lookup) ? undefined : await checkedAddress(url.hostname, signal, ports.lookup);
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
    return {
      status,
      body,
      final_url: url.href,
      etag: response.headers.get("etag") ?? undefined,
      last_modified: response.headers.get("last-modified") ?? undefined,
      content_type: response.headers.get("content-type") ?? undefined,
    };
  }
}

async function lookupPublicAddresses(hostname: string): Promise<readonly string[]> {
  const dns = await import("node:dns/promises");
  return (await dns.lookup(hostname, { all: true, verbatim: true })).map((record) => record.address);
}

export async function checkedAddress(
  hostname: string,
  signal: AbortSignal,
  lookup = lookupPublicAddresses,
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

export type SnapshotGit = (directory: string, args: readonly string[], signal: AbortSignal, resolve: string) => Promise<string>;
const OUTPUT_LIMIT = 16 * 1024 * 1024;
const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

const hostGit: SnapshotGit = async (directory, args, signal, resolve) => {
  const env = vcsEnvironment(process.env, {
    ceiling: directory,
    configuration: [
      ["core.hooksPath", "/dev/null"], ["http.followRedirects", "false"], ["fetch.recurseSubmodules", "false"],
      ["http.curloptResolve", resolve], ["protocol.allow", "never"], ["protocol.https.allow", "always"],
    ],
  });
  const result = await spawnVcsProcess({
    program: GIT,
    argv: ["-C", directory, ...args],
    cwd: directory,
    purpose: "probe",
    env,
    signal,
    output_limit: OUTPUT_LIMIT,
  });
  if (result.exit_code !== 0) throw new Error("Repository read failed");
  return result.stdout;
};

/** Each pull owns its bare directory. No checkout, shared FETCH_HEAD, or caller-selected revision. */
export function gitSnapshot(home: string, url: URL, call: Pick<ConnectorCallControl, "current" | "beforeEffect" | "signal">, git = hostGit) {
  let directory: string, resolve: string;
  let creating: Promise<string> | undefined;
  let pending: Promise<string> | undefined;
  async function run(...args: string[]) {
    await call.beforeEffect();
    call.current();
    if (pending) throw new Error("Another snapshot operation is running");
    try {
      pending = git(directory, args, call.signal, resolve);
      const output = await pending;
      call.current();
      return output;
    } finally { pending = undefined; }
  }
  return {
    async snapshot() {
      await call.beforeEffect();
      const { address, family } = await checkedAddress(url.hostname, call.signal);
      call.current();
      resolve = url.hostname + ":" + (url.port || "443") + ":" + (family === 6 ? "[" + address + "]" : address);
      const root = join(home, "cache", "temp");
      creating = mkdir(root, { recursive: true }).then(() => mkdtemp(join(root, "source-")));
      directory = await creating;
      await run("init", "--bare", "--template=");
      await run("fetch", "--depth=1", "--no-tags", url.href, "main");
      const revision = (await run("rev-parse", "FETCH_HEAD")).trim();
      if (!REVISION.test(revision)) throw new Error("Invalid snapshot revision");
      const files = new Map<string, number>();
      for (const row of (await run("ls-tree", "-rlz", revision)).split("\0")) {
        const match = /^100(?:644|755) blob [0-9a-f]+ +(\d+)\t(.+)$/u.exec(row);
        if (match) files.set(match[2]!, Number(match[1]));
      }
      return {
        revision,
        async readText(name: string) {
          call.current();
          if (typeof name !== "string" || !files.has(name) || name.includes("\\") || name.split("/").some(part => !part || part === "." || part === "..")) {
            throw new Error("Expected a regular file in this snapshot");
          }
          if (files.get(name)! > OUTPUT_LIMIT) throw new Error("Snapshot file too large");
          return run("cat-file", "blob", revision + ":" + name);
        },
      };
    },
    async close() {
      await pending?.catch(() => undefined);
      const dir = await creating?.catch(() => undefined);
      if (dir) await rm(dir, { recursive: true, force: true });
    },
  };
}

const errors = defineErrorCodes("host.source", { configuration: "invalid", unavailable: "unavailable", provider_failed: "unavailable" });
const invalid = () => errors.configuration("Invalid source configuration", { key: "common.error.invalid" });
const unavailable = () => errors.unavailable("Source provider unavailable", { key: "common.error.unavailable" });

interface ConfiguredSourcesOptions {
  home: string;
  git?: SnapshotGit;
  registry(): Promise<IntegrationRegistry>;
  partitionId?: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  requireKey(): void;
  write(text: string): void;
}

async function resolveConfiguredSource(
  options: Pick<ConfiguredSourcesOptions, "registry" | "partitionId">,
  request: SourceConfiguration,
  retain: (validate: () => void) => void,
  record?: string,
  authorize?: (permission: string) => void,
) {
  const { partitionId } = options;
  const { integration_id: id, preset_id, values } = request;
  const registry = await options.registry(), entry = registry.integration(id);
  const setup = entry?.declaration.setup;
  if (!entry || entry.declaration.kind !== "source" || !setup) throw unavailable();
  const service = registry.connectionService(entry.declaration.service_id);
  const scope = registry.sourceAccount(id, partitionId);
  if (!service || service.owner !== entry.plugin_id || !scope || service.declaration.auth_kind !== "none") throw unavailable();
  const { target, fields, presets } = setup;
  const permission = target.transport === "git" ? PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION : PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION;
  authorize?.(permission);
  const current = () => {
    if (!scope.granted(permission) || registry.connectionService(scope.service_id)?.generation !== service.generation) throw unavailable();
  };
  current();
  retain(current);
  const preset = presets?.find(item => item.id === preset_id);
  if (preset_id !== undefined && !preset) throw invalid();
  if (preset && Object.keys(values).some(key => preset.values[key] !== values[key])) throw invalid();
  if (!preset && Object.keys(values).some(key => !fields.some(field => field.key === key))) throw invalid();
  const input = preset?.values ?? Object.fromEntries(fields.map(field => [field.key, values[field.key] ?? ""]));
  if (fields.some(field => !input[field.key])) throw invalid();
  const source = await registry.bind(id, "source", {
    source_id: record ?? "-",
    connection_id: null,
    credential_ref: null,
    config: { values: input, preset_id },
  }, retain, partitionId);
  current();
  let canonical: SourceValues;
  try {
    canonical = !preset && source.normalize ? await source.normalize(structuredClone(input)) : input;
  } catch { throw invalid(); }
  current();
  if (!canonical || Object.keys(canonical).length !== fields.length) throw invalid();
  for (const { key, pattern } of fields) {
    const value = canonical[key];
    if (typeof value !== "string" || !value.trim() || value.length > 2048 || pattern && !new RegExp(pattern, "u").test(value)
      || record && value !== values[key]) throw invalid();
  }
  const config = { integration_id: id, values: canonical, ...(preset ? { preset_id: preset.id } : {}) };
  const origins = service.facts?.origins;
  const common = { source, config, current, ceilings: entry.limits?.source_pull, title: service.word(entry.declaration.title ?? service.declaration.title) };
  if (target.transport === "git") {
    const name = canonical[target.repository_field]!, typed = values[target.repository_field]!;
    // Only the two forms of the person's repository. A normalizer cannot substitute another repository.
    if (!origins?.includes(target.origin) || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/u.test(name)
      || name.includes("..") || ![name, target.origin + "/" + name].includes(typed.replace(/\/$/u, ""))) throw invalid();
    return { ...common, route: "git", url: sourceUrl(target.origin + "/" + name + ".git") } as const;
  }
  const route = "url_template" in target ? "template" : preset ? "preset" : "typed";
  const url = sourceUrl("url_template" in target ? target.url_template.replace(/\{(\w+)\}/gu, (_, key) => {
    const part = canonical[key]!;
    if (part === "." || part === "..") throw invalid();
    return encodeURIComponent(part);
  }) : canonical[target.url_field]!);
  if (route !== "typed" && !origins?.includes(url.origin)) throw invalid();
  if ("url_field" in target && !preset && (url.href !== sourceUrl(values[target.url_field]!).href
    || presets?.some(item => sourceUrl(item.values[target.url_field]!).href === url.href))) throw invalid();
  return { ...common, url, route } as const;
}

export function configuredSources(options: ConfiguredSourcesOptions): Pick<PluginConnectorPort, "configure" | "pullConfigured"> {
  return {
    async configure(request, retain) { return (await resolveConfiguredSource(options, request, retain)).config; },
    async pullConfigured(request, run) {
      const { source, url, route, current: active, ceilings, title } = await resolveConfiguredSource(options, request, run.retainProvider, request.record_key, run.authorize);
      const limits = { ...request.limits };
      for (const key of ["max_bytes", "max_items"] as const) {
        const ceiling = ceilings?.[key];
        if (ceiling !== undefined) limits[key] = Math.min(limits[key] ?? ceiling, ceiling);
      }
      // Pulls stop on the caller's AbortSignal, never on a wall-clock timer (D8 / 3C #44).
      const signal = run.signal;
      const current = () => { signal.throwIfAborted(); run.current(); active(); };
      const beforeEffect = async () => { current(); await run.beforeEffect(); current(); };
      const driver = source.connector_driver, started_at = new Date().toISOString();
      let requested = false;
      const call = { current, signal, beforeEffect, limits };
      const repository = route === "git" ? gitSnapshot(options.home, url, call, options.git) : undefined;
      const requireKey = () => { if (!repository) options.requireKey(); };
      const control: ConnectorCallControl = route === "git" ? {
        ...call,
        async snapshot() {
          if (requested) throw invalid();
          requested = true;
          return repository!.snapshot();
        },
      } : {
        ...call,
        async request(validators) {
          if (requested) throw invalid();
          requested = true;
          await beforeEffect();
          requireKey();
          return readSource(url, route, validators, call, { fetch: options.fetch });
        },
      };
      try {
        await beforeEffect();
        requireKey();
        let result: ConnectorPollResult;
        try {
          result = structuredClone(await untilAborted(driver.poll({ cursor: request.cursor }, control), signal));
        } catch (error) {
          current();
          requireKey();
          throw errors.provider_failed("Source poll failed", { key: "common.error.unavailable" }, error instanceof ActionError ? { reason: error.code } : undefined);
        }
        await beforeEffect();
        requireKey();
        assertProviderEvents(result);
        if (result.ok) {
          let bytes = 0;
          if (limits.max_items && result.events.length > limits.max_items) throw invalid();
          // The provider sees the whole response and knows whether it omitted a tail. Only the Host knows which limit came from its declaration.
          const details = result.details;
          const capped = details?.outcome === "partial" && result.events.length === ceilings?.max_items
            && (request.limits?.max_items ?? Infinity) > result.events.length;
          if (details && capped && !details.warnings.includes("provider_limit_applied")) {
            result.details = { ...details, warnings: [...details.warnings, "provider_limit_applied"] };
          }
          for (const event of result.events) {
            if (event.evidence !== undefined) throw invalid();
            const { material, payload } = event;
            if (!material) continue;
            if (typeof material.text !== "string" || typeof payload.url !== "string" || typeof payload.title !== "string" || typeof payload.summary !== "string") throw invalid();
            bytes += Buffer.byteLength(material.text);
            if (limits.max_bytes && bytes > limits.max_bytes) throw invalid();
            if (repository) continue;
            const ref = evidenceContentRef(material.text);
            await beforeEffect();
            await run.hold([ref]);
            await beforeEffect();
            current();
            options.write(material.text);
            event.evidence = {
              id: request.record_key + ":" + event.raw_event_id,
              candidate_id: event.provider_dedupe_id,
              canonical_url: payload.url,
              title: payload.title,
              source_name: title,
              published_at: material.published_at,
              preview: payload.summary,
              content_ref: ref,
              content_hash: "sha256:" + ref.slice(ref.lastIndexOf("/") + 1),
              content_type: material.content_type,
              character_count: material.text.length,
              captured_at: event.observed_at,
              provenance: material.provenance,
              content_available: true,
            };
            delete event.material;
          }
        }
        return { receipt_id: "connector-receipt-" + randomUUID(), driver_id: driver.driver_id, started_at, completed_at: new Date().toISOString(), result };
      } finally {
        await repository?.close();
      }
    },
  };
}
