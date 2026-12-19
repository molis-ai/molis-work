import { AsyncLocalStorage } from "node:async_hooks";
import { TEXT_MODEL_API_FORMATS, isModelPrice, type ModelPrice, type ModelPriceChoice, type ModelProviderRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { ObservationModelBilling } from "@molis-ai/molis-work-contracts/services/observation";
import { prologueProtocolFor } from "@molis-ai/molis-work-service-agent-host";
import { openConfiguredModels } from "./configured-models.js";

/**
 * The product's one price table (75-A, decision 99 ⑥, M-05): a model costs what the person set on it in the model settings, and nothing
 * else holds a price. The Runtime reads it for each request a provider sent no cost for (`modelPriceEstimator`); a summary reads it to
 * tell a model on this machine and what the prompt cache saved (`modelBillingLookup`).
 */

/** A request as the Runtime and the work records name it: its protocol key, the model name it sent, and the service's origin when known. */
export interface ModelPriceTarget { readonly protocol: string; readonly model: string; readonly origin?: string }

/**
 * How the settings bill one model. Every text provider whose protocol, origin (when the request names one) and model name match answers;
 * a model on this machine reached with no key is free (D-30). No answer, or answers that differ, is `unknown`: a price is never picked.
 */
export function resolveModelPrice(providers: readonly ModelProviderRecord[], target: ModelPriceTarget): ObservationModelBilling {
  const answers = providers.flatMap((provider): ObservationModelBilling[] => {
    if (!TEXT_MODEL_API_FORMATS.includes(provider.api_format) || prologueProtocolFor(provider.api_format) !== target.protocol) return [];
    if (target.origin !== undefined && originOf(provider.base_url) !== target.origin) return [];
    const model = provider.models.find(entry => entry.model_id === target.model);
    if (!model) return [];
    if (provider.auth_mode === "none" && onThisMachine(provider.base_url)) return [{ kind: "local" }];
    return [isModelPrice(model.price) ? { kind: "priced", price: model.price } : { kind: "unpriced" }];
  });
  const [first] = answers;
  if (!first) return { kind: "unknown" };
  return answers.every(answer => sameBilling(answer, first)) ? first : { kind: "unknown" };
}

/** A row in the usage page can edit one uniquely identifiable model. No provider health check or key read. */
export function modelPriceChoices(providers: readonly ModelProviderRecord[]): ModelPriceChoice[] {
  return providers.filter(provider => TEXT_MODEL_API_FORMATS.includes(provider.api_format)).flatMap(provider => provider.models.map(model => ({
    provider_id: provider.provider_id, provider_name: provider.display_name, updated_at: provider.updated_at,
    protocol: prologueProtocolFor(provider.api_format), model_id: model.model_id,
    local: provider.auth_mode === "none" && onThisMachine(provider.base_url),
    ...(model.price === undefined ? {} : { price: model.price }),
  })));
}

/** One read of the person's model settings, answering for every model a summary names. */
export function modelBillingLookup(home: string): (target: ModelPriceTarget) => ObservationModelBilling {
  const providers = readProviders(home);
  return target => resolveModelPrice(providers, target);
}

// A one-shot inference already holds its catalog. Reuse the connection, never a snapshot of prices.
const callProviders = new AsyncLocalStorage<{ home: string; read: () => readonly ModelProviderRecord[] }>();

export function withModelPriceCatalog<T>(home: string, read: () => readonly ModelProviderRecord[], run: () => T): T {
  return callProviders.run({ home, read }, run);
}

/** The Runtime's estimator: the price as the settings say at the moment the request is settled, so a price changed meanwhile applies next time. */
export function modelPriceEstimator(home: string): (target: Required<ModelPriceTarget>) => ModelPrice | undefined {
  return target => {
    const catalog = callProviders.getStore();
    let providers: readonly ModelProviderRecord[];
    try { providers = catalog?.home === home ? catalog.read() : readProviders(home); } catch { return undefined; }
    const billing = resolveModelPrice(providers, target);
    return billing.kind === "priced" ? billing.price : undefined;
  };
}

/** The settings as they are now; a catalog that cannot be read prices nothing, which a summary shows as unknown, not as free. */
function readProviders(home: string): readonly ModelProviderRecord[] {
  let opened: ReturnType<typeof openConfiguredModels>;
  try { opened = openConfiguredModels(home); } catch { return []; }
  if (!opened) return [];
  try { return opened.store.list(); } catch { return []; } finally { opened.storage.close(); }
}

function onThisMachine(address: string): boolean {
  try { return isLoopbackHostname(new URL(address).hostname); } catch { return false; }
}

function originOf(address: string): string | undefined {
  try { return new URL(address).origin; } catch { return undefined; }
}

function sameBilling(one: ObservationModelBilling, other: ObservationModelBilling): boolean {
  if (one.kind !== "priced" || other.kind !== "priced") return one.kind === other.kind;
  const [a, b] = [one.price, other.price];
  return a.currency === b.currency && a.input === b.input && a.output === b.output
    && (a.cache_read ?? a.input) === (b.cache_read ?? b.input) && (a.cache_write ?? a.input) === (b.cache_write ?? b.input);
}
