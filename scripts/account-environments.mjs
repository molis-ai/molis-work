import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { id, loadProperties, oneOf } from './environment-properties.mjs';
import { isMainScript } from './script-paths.mjs';
import { DEFAULT_HOST_PORT, isLocalServiceOrigin, isLoopbackHostname, loopbackOrigin } from '@molis-ai/molis-work-contracts/platform/loopback';

const root = new URL('../', import.meta.url);
export const port = 4207;
const authOrigins = {
  dev: 'http://127.0.0.1:8787',
  test: 'https://auth.test.molis.ai',
  prod: 'https://molis-auth-production.sparkling-silence-0a49.workers.dev',
};

function isNonPublicIpLiteral(hostname) {
  const host = hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (ipv4) {
    const [a, b] = ipv4.slice(1).map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) return true;
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/u.exec(host);
  return mapped ? isNonPublicIpLiteral(mapped[1]) : false;
}

export function workSettings(name, configRoot = root, { publicOnly = false, installed = name === 'prod' } = {}) {
  const { config } = loadProperties(configRoot, name, {
    environmentId: id, applicationId: id, clientId: id,
    desktopClientId: name === 'test' ? id : oneOf(undefined),
    authOrigin: oneOf(authOrigins[name]),
    syncOrigin: name === 'dev' ? value => value === '' || (typeof value === 'string' && value !== authOrigins.dev && isLocalServiceOrigin(value)) : value => {
      if (value === '') return true;
      try {
        const url = new URL(value);
        const testDomain = url.hostname === 'test.molis.ai' || url.hostname.endsWith('.test.molis.ai');
        return url.origin === value && url.protocol === 'https:' &&
          !Object.values(authOrigins).includes(url.origin) && testDomain === (name === 'test') &&
          !isLoopbackHostname(url.hostname) && !url.hostname.endsWith('.localhost') && !isNonPublicIpLiteral(url.hostname);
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
