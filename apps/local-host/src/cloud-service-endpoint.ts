import { configuredAccountEnvironment, configuredSyncOrigin, localEnvironmentName } from './active-release-profile.js';
import { resolveSyncEndpoint } from "@molis-ai/molis-work-module-sync-replication";

export function cloudServiceEndpoint(){
  const managed = configuredAccountEnvironment({});
  const origin = configuredSyncOrigin();
  const local = localEnvironmentName() === 'dev' && Boolean(origin);
  return resolveSyncEndpoint(managed
    ? { origin: local ? undefined : origin, local }
    : { origin: process.env.MOLIS_WORK_SYNC_ORIGIN, local: process.env.MOLIS_WORK_SYNC_LOCAL === '1' });
}
