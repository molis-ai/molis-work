import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { ActionError, defineErrorCodes, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION, type SourceConfiguration, type SourceValues } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorCallControl, ConnectorPollResult } from "@molis-ai/molis-work-contracts/services/connector-host";
import { checkedAddress, readSource, sourceUrl, untilAborted } from "@molis-ai/molis-work-host-base";
import { inPluginWords, type PluginConnectorPort, refusingActivation } from "@molis-ai/molis-work-plugin-runtime";
import { evidenceContentRef } from "@molis-ai/molis-work-storage";
import { type ConnectorIntegrations, assertProviderEvents } from "@molis-ai/molis-work-service-connectors";
import { GIT, spawnVcsProcess, vcsEnvironment } from "./plugin-vcs-service.js";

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
/** What the source itself said about the input, in its own words; a failure without any says only that the input is not valid. */
function refusedInput(error: unknown) {
  const source = refusingActivation(error);
  // Words that are not its own arrive as a shared sentence, such as "try again later": about an input that would mislead.
  return source && error instanceof ActionError && error.text_key && !isSharedRefusalTextKey(error.text_key)
    ? inPluginWords(source, errors.configuration("Source refused the configuration", { key: error.text_key, args: error.text_args })) : invalid();
}
const unavailable = () => errors.unavailable("Source provider unavailable", { key: "common.error.unavailable" });

interface ConfiguredSourcesOptions {
  home: string;
  git?: SnapshotGit;
  registry(): Promise<ConnectorIntegrations>;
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
  } catch (error) {
    // A source turned off or replaced while it looked has not judged the input.
    current();
    throw refusedInput(error);
  }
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
