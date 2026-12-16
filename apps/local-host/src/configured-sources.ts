import { randomUUID } from "node:crypto";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_SOURCE_PULL_REPOSITORY_PERMISSION, PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, type SourceConfiguration, type SourceValues } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorCallControl, ConnectorPollResult } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { PluginConnectorPort } from "@molis-ai/molis-work-plugin-runtime";
import { evidenceContentRef } from "@molis-ai/molis-work-storage";
import { assertProviderEvents, untilAborted } from "./connectors/access.js";
import type { IntegrationRegistry } from "./integration-registry.js";
import { gitSnapshot, type SnapshotGit } from "./source-git-snapshot.js";
import { readSource, sourceUrl } from "./source-https.js";

const errors = defineErrorCodes("host.source", { configuration: "invalid", unavailable: "unavailable", provider_failed: "unavailable" });
const invalid = () => errors.configuration("Invalid source configuration", { key: "common.error.invalid" });
const unavailable = () => errors.unavailable("Source provider unavailable", { key: "common.error.unavailable" });

export function configuredSources(options: {
  home: string;
  git?: SnapshotGit;
  registry(): Promise<IntegrationRegistry>;
  partitionId?: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  requireKey(): void;
  write(text: string): void;
}): Pick<PluginConnectorPort, "configure" | "pullConfigured"> {
  const { partitionId } = options;
  async function resolve(request: SourceConfiguration, retain: (validate: () => void) => void, record?: string, authorize?: (permission: string) => void) {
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
    const source = await registry.bind(id, "source", { source_id: record ?? "-", connection_id: null, credential_ref: null,
      config: { values: input, preset_id } }, retain, partitionId);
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
  return {
    async configure(request, retain) { return (await resolve(request, retain)).config; },
    async pullConfigured(request, run) {
      const { source, url, route, current: active, ceilings, title } = await resolve(request, run.retainProvider, request.record_key, run.authorize);
      const limits = { ...request.limits };
      for (const key of ["deadline_ms", "max_bytes", "max_items"] as const) {
        const ceiling = ceilings?.[key];
        if (ceiling !== undefined) limits[key] = Math.min(limits[key] ?? ceiling, ceiling);
      }
      const controller = new AbortController();
      const signal = AbortSignal.any([run.signal, controller.signal]);
      const timer = limits.deadline_ms && limits.deadline_ms <= 2147483647 ? setTimeout(() => controller.abort(), limits.deadline_ms) : undefined;
      const current = () => { signal.throwIfAborted(); run.current(); active(); };
      const beforeEffect = async () => { current(); await run.beforeEffect(); current(); };
      const driver = source.connector_driver, started_at = new Date().toISOString();
      let requested = false;
      const call = { current, signal, beforeEffect, limits };
      const repository = route === "git" ? gitSnapshot(options.home, url, call, options.git) : undefined;
      const requireKey = () => { if (!repository) options.requireKey(); };
      const control: ConnectorCallControl = route === "git" ? { ...call, async snapshot() {
        if (requested) throw invalid();
        requested = true;
        return repository!.snapshot();
      } } : { ...call, async request(validators) {
        if (requested) throw invalid();
        requested = true;
        await beforeEffect();
        requireKey();
        return readSource(url, route, validators, call, { fetch: options.fetch });
      } };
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
          const shorter = request.limits?.deadline_ms !== undefined && limits.deadline_ms! < request.limits.deadline_ms;
          if (details && (capped || shorter) && !details.warnings.includes("provider_limit_applied")) {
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
            event.evidence = { id: request.record_key + ":" + event.raw_event_id, candidate_id: event.provider_dedupe_id, canonical_url: payload.url,
              title: payload.title, source_name: title, published_at: material.published_at, preview: payload.summary, content_ref: ref,
              content_hash: "sha256:" + ref.slice(ref.lastIndexOf("/") + 1), content_type: material.content_type,
              character_count: material.text.length, captured_at: event.observed_at, provenance: material.provenance, content_available: true };
            delete event.material;
          }
        }
        return { receipt_id: "connector-receipt-" + randomUUID(), driver_id: driver.driver_id, started_at, completed_at: new Date().toISOString(), result };
      } finally {
        clearTimeout(timer);
        controller.abort();
        await repository?.close();
      }
    },
  };
}
