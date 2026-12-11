import { DEFAULT_LOCAL_SERVICE_PORTS, isLocalServiceOrigin, isLoopbackHostname, loopbackOrigin } from '@molis-ai/molis-work-contracts/platform/loopback';
import { syncError } from './sync-errors.js';

const defaultLocalOrigin = loopbackOrigin(DEFAULT_LOCAL_SERVICE_PORTS.sync);

/** S-125: HTTP is allowed only for the one numeric listener selected by trusted Host configuration. */
export function validateSyncEndpoint(input: string, localOrigin = defaultLocalOrigin): string {
  if (input === localOrigin && isLocalServiceOrigin(input)) return input;
  return cloudOrigin(input);
}

function cloudOrigin(input: string): string {
  const url = URL.parse(input);
  if (!url) throw syncError('invalid', 'sync.endpoint_invalid');
  if (input !== url.origin || url.protocol !== 'https:' || isLoopbackHostname(url.hostname))
    throw syncError('invalid', 'sync.endpoint_origin_required', {local_host: new URL(defaultLocalOrigin).host});
  return input;
}

/** Only a trusted Host configuration selects a destination; never a browser request. */
export function resolveSyncEndpoint(config: { origin?: string; local: boolean }): string | null {
  if (!config.local) return config.origin ? cloudOrigin(config.origin) : null;
  const origin = config.origin ?? defaultLocalOrigin;
  if (!isLocalServiceOrigin(origin)) throw syncError('invalid', 'sync.endpoint_origin_required', {local_host: new URL(defaultLocalOrigin).host});
  return origin;
}
