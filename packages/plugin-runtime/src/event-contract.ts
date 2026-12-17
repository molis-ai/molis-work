import { PluginEventError, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  eventTypeKey,
  type PluginDefinition,
  type PluginEventType,
  type PluginEventTypeDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin";

/** Keep the event error class the HTTP and validation boundaries recognize. */
export function eventRefusal(code: PluginEventError["code"], message: string, words: { text_key: string }) {
  return Object.assign(new PluginEventError(code, message), words);
}

/** The bus supplies its verified project to Host adapters. A plugin validator still takes just the payload. */
interface PublisherEventType extends PluginEventTypeDeclaration {
  validate(payload: unknown, projectId: string): unknown;
}

export interface PluginEventSubscription {
  event_type_id: string;
  type_version: number;
  from_plugin_ids: ReadonlySet<string>;
}

/** What a registered Plugin may publish and what it listens to, resolved once at registration. */
export interface PluginEventContract {
  plugin_id: string;
  publishes: ReadonlyMap<string, PublisherEventType>;
  subscribes: readonly PluginEventSubscription[];
}

/**
 * A declared event type must come with a validator, and a contributed validator
 * must be declared. Neither side can drift: the Host stores only payloads the
 * author's own validator accepted.
 */
export function buildEventContract(definition: PluginDefinition): PluginEventContract {
  const manifest = definition.manifest;
  const validators = new Map<string, PluginEventType>();
  for (const type of definition.event_types ?? []) {
    validators.set(eventTypeKey(type.event_type_id, type.type_version), type);
  }

  const publishes = new Map<string, PluginEventType>();
  for (const declared of manifest.events?.publishes ?? []) {
    const key = eventTypeKey(declared.event_type_id, declared.type_version);
    const validator = validators.get(key);
    if (!validator) {
      throw pluginErrors.event_type_missing(`Published event ${key} lacks a validator`, { key: "common.error.invalid" });
    }
    publishes.set(key, validator);
  }
  for (const key of validators.keys()) {
    if (!publishes.has(key)) {
      throw pluginErrors.event_type_undeclared(`Event validator ${key} has no declared publication`, { key: "common.error.invalid" });
    }
  }

  const subscribes = (manifest.events?.subscribes ?? []).map((item) => ({
    event_type_id: item.event_type_id,
    type_version: item.type_version,
    from_plugin_ids: new Set(item.from_plugin_ids),
  }));

  return { plugin_id: manifest.plugin_uuid, publishes, subscribes };
}
