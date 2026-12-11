import { configuredAccountEnvironment, configuredSyncOrigin, localEnvironmentName } from './active-release-profile.js';
import { resolveSyncEndpoint } from "@molis-ai/molis-work-module-sync-replication";

export function cloudServiceEndpoint(){
  const managed = configuredAccountEnvironment({});
  const origin = configuredSyncOrigin();
  const config = managed
    ? { origin, local: localEnvironmentName() === 'dev' && Boolean(origin) }
    : { origin: process.env.MOLIS_WORK_SYNC_ORIGIN, local: process.env.MOLIS_WORK_SYNC_LOCAL === '1' };
  const endpoint = resolveSyncEndpoint(config);
  return endpoint ? { endpoint, localOrigin: config.local ? endpoint : undefined } : null;
}
