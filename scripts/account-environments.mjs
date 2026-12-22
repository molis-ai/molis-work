import { isIP } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { id, loadProperties, oneOf } from './environment-properties.mjs';
import { isMainScript } from './script-paths.mjs';
import { DEFAULT_HOST_PORT, isLocalOnlyHostname, isLocalServiceOrigin, loopbackOrigin } from '@molis-ai/molis-work-contracts/platform/loopback';
import { isPublicAddress } from '@molis-ai/molis-work-contracts/platform/public-address';

const root = new URL('../', import.meta.url);
export const port = 4207;
const authOrigins = {
  dev: 'http://127.0.0.1:8787',
  test: 'https://auth.test.molis.ai',
  prod: 'https://molis-auth-production.sparkling-silence-0a49.workers.dev',
};

export function workSettings(name, configRoot = root, { publicOnly = false, installed = name === 'prod' } = {}) {
  const { config } = loadProperties(configRoot, name, {
    environmentId: id, applicationId: id, clientId: id,
    desktopClientId: name === 'test' ? id : oneOf(undefined),
    authOrigin: oneOf(authOrigins[name]),
    syncOrigin: name === 'dev' ? value => value === '' || (typeof value === 'string' && value !== authOrigins.dev && isLocalServiceOrigin(value)) : value => {
      if (value === '') return true;
      try {
        const url = new URL(value);
        const bareHost = url.hostname.replace(/^\[|\]$/gu, '').replace(/\.+$/u, '');
        const nonPublicIp = isIP(bareHost) !== 0 && !isPublicAddress(bareHost);
        const testDomain = bareHost === 'test.molis.ai' || bareHost.endsWith('.test.molis.ai');
        return url.origin === value && url.protocol === 'https:' && !url.hostname.endsWith('.') &&
          !Object.values(authOrigins).includes(url.origin) && testDomain === (name === 'test') &&
          !isLocalOnlyHostname(bareHost) && !nonPublicIp;
      } catch { return false; }
    },
  }, publicOnly ? null : {});
  const { syncOrigin, desktopClientId, ...identity } = config;
  if (name === 'test' && desktopClientId === identity.clientId)
    throw new Error('Work test needs distinct source and installed registrations');
  const productOrigin = loopbackOrigin(installed ? DEFAULT_HOST_PORT : port);
  const account = Object.freeze({
    ...identity,
    clientId: installed && name === 'test' ? desktopClientId : identity.clientId,
    environmentKind: { dev: 'LOCAL', test: 'TEST', prod: 'PRODUCTION' }[name],
    productOrigin,
    redirectAllowlist: Object.freeze([productOrigin + '/account/callback']),
    providerMode: 'LIVE', deliveryMode: 'LIVE',
  });
  return Object.freeze({ account, syncOrigin });
}

export function workEnvironment(...args) {
  return workSettings(...args).account;
}

if (isMainScript(import.meta.url)) {
  const [name, sourceDirectory] = process.argv.slice(2);
  if (!name || !sourceDirectory) throw new Error('Usage: account-environments.mjs <env-name> <source-directory>');
  process.stdout.write(JSON.stringify(workSettings(name, pathToFileURL(path.resolve(sourceDirectory) + '/'), { publicOnly: true, installed: true })));
}
