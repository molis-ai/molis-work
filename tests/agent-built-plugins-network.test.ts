import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { pluginSecrets } from '../apps/local-host/src/installed-plugin-secrets.js';
import { hostNetwork, NETWORK_STAND_IN, publicAddress } from '../apps/local-host/src/installed-plugin-network.js';
import { ADDRESSES_NEVER_PUBLIC, ADDRESSES_PUBLIC } from './fixtures/public-address-policy.js';

const context = (namespace = 'installed') => ({ identity: { projectId: 'p', installationId: 'i', pluginId: 'weather', namespace }, signal: new AbortController().signal }) as never;
const approved = { domains: ['api.weather.example'], secretRefs: [] as string[] };
/** The response without the server's clock. */
const undated = (response: unknown) => { const { headers, ...rest } = response as { headers: Record<string, string> }; const { date: _date, ...kept } = headers; return { ...rest, headers: kept }; };
const lookupTo = (address: string) => (_host: string, callback: (error: Error | null, addresses: Array<{ address: string; family: number }>) => void) => callback(null, [{ address, family: 4 }]);

test('addresses a plugin may reach are public ones only', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.5', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '224.0.0.1']) assert.equal(publicAddress(address), false, address);
  for (const address of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(publicAddress(address), true, address);
  // A proxy in fake-IP mode answers every site's name from 198.18.0.0/15 (the development machine's proxy).
  for (const address of ['198.18.0.51', '198.19.255.1']) assert.equal(publicAddress(address), true, address);
});

// Security invariant S-10 (docs/system/SECURITY-INVARIANTS.md): the same table every address policy is held to; 198.18.0.0/15 is the one user-decided exception (above).
test('the network door refuses every address of the shared table that is not public, in every spelling', () => {
  for (const address of ADDRESSES_NEVER_PUBLIC) assert.equal(publicAddress(address), false, address);
  for (const address of ADDRESSES_PUBLIC) assert.equal(publicAddress(address), true, address);
});

// What the door took over from the sandbox proxy's policy (specs/archive/repository-anti-corruption §6): it used to refuse all of 192.0.0.0/16 (so public
// addresses such as 192.0.78.x were out of reach) and accepted any IPv6 outside a short list (a mapped public IPv4 address among them).
// Now only the special-purpose parts of 192.0.0.0/16 are refused, and IPv6 is accepted inside 2000::/3 only.
test('the network door reaches the public addresses of 192.0.0.0/16, refuses its special-purpose parts and every mapped IPv4 spelling', () => {
  for (const address of ['192.0.1.1', '192.0.3.1', '192.0.78.1', '192.0.255.255']) assert.equal(publicAddress(address), true, address);
  for (const address of ['192.0.0.1', '192.0.0.255', '192.0.2.1', '192.0.2.255', '198.51.100.7', '203.0.113.9', '192.88.99.1']) assert.equal(publicAddress(address), false, address);
  for (const address of ['::ffff:8.8.8.8', '::ffff:808:808', '0:0:0:0:0:ffff:808:808', '64:ff9b::808:808', '2002:808:808::1', '2001::1']) assert.equal(publicAddress(address), false, address);
  for (const address of ['2606:4700:4700::1111', '2a00:1450:4001:81b::200e']) assert.equal(publicAddress(address), true, address);
});

test('checks get a stand-in; a trial only reads; the address and scheme are the host\'s rules, any port is the site\'s (A-54)', async () => {
  const network = hostNetwork({ reach: identity => identity.namespace === 'installed' ? 'all' : identity.namespace === 'preview' ? 'read' : 'none', lookup: lookupTo('127.0.0.1') });
  assert.deepEqual(await network.request(context('checks'), { url: 'https://api.weather.example/today' }, approved), NETWORK_STAND_IN);
  assert.deepEqual(await network.request(context('preview'), { url: 'https://api.weather.example/today', method: 'POST', body: '{}' }, approved), NETWORK_STAND_IN, 'a trial never sends a write');
  await assert.rejects(network.request(context(), { url: 'http://api.weather.example/today' }, approved), /只能访问 https/);
  // A self-hosted service on its own port is reachable like any approved site: the port passes, the address check still runs.
  await assert.rejects(network.request(context(), { url: 'https://api.weather.example:8443/today' }, approved), /不能访问本机或内网地址/);
  await assert.rejects(network.request(context(), { url: 'https://other.example/today' }, approved), /没有批准访问 other\.example/);
  await assert.rejects(network.request(context(), { url: 'https://127.0.0.1/x' }, { domains: ['127.0.0.1'], secretRefs: [] }), /不能直接访问 IP/);
  await assert.rejects(network.request(context(), { url: 'https://api.weather.example/today' }, approved), /不能访问本机或内网地址/, 'an approved name that resolves to a private address is refused');
  await assert.rejects(network.request(context(), { url: 'https://api.weather.example/today' }, { ...approved, secretRefs: ['weather'] }), /还没有为这个插件保存密钥「weather」/);
});

// S-10 S-15: what the sandbox proxy refused before a request was made, held by the door plugins use now. Each is refused before any
// name is resolved, so nothing leaves. A header value or body that is not text comes from the sandbox as parsed JSON, so it is written that way.
test('S-10 S-15 the network door refuses a look-alike name, an address written as IPv6, credentials, a bad header and an oversized body before it resolves anything', async () => {
  let asked = 0;
  const network = hostNetwork({ reach: () => 'all', lookup: (_host, callback) => { asked += 1; callback(null, [{ address: '93.184.216.34', family: 4 }]); } });
  for (const url of ['https://api.weather.example.evil.test/', 'https://evil-api.weather.example/', 'https://xapi.weather.example/', 'https://weather.example/', 'https://api.weather.example./']) {
    await assert.rejects(network.request(context(), { url }, approved), /没有批准访问/, url);
  }
  for (const literal of ['[::1]', '[::ffff:7f00:1]', '[2606:4700:4700::1111]']) {
    await assert.rejects(network.request(context(), { url: `https://${literal}/` }, { domains: [literal], secretRefs: [] }), /不能直接访问 IP/, literal);
  }
  for (const url of ['https://user:pass@api.weather.example/', 'https://user@api.weather.example/', 'https://:pass@api.weather.example/']) {
    await assert.rejects(network.request(context(), { url }, approved), /不能带用户名或密码/, url);
  }
  for (const headers of [{ 'x-note': 'a\r\nx-injected: 1' }, { 'x-note': 'a\nb' }, { 'bad name': 'x' }, JSON.parse('{"x-note":1}')]) {
    await assert.rejects(network.request(context(), { url: 'https://api.weather.example/', headers }, approved), /请求头无效/, JSON.stringify(headers));
  }
  for (const body of ['x'.repeat(256 * 1024 + 1), JSON.parse('{"not":"text"}')]) {
    await assert.rejects(network.request(context(), { url: 'https://api.weather.example/', method: 'POST', body }, approved), /请求内容太大/);
  }
  assert.equal(asked, 0, 'no refused request resolved a name');
});

test('an approved https request goes out with the saved secret, comes back bounded, and a redirect is followed only to an approved domain, handed back otherwise', { timeout: 30_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-network-'));
  try {
    try { execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=api.weather.example', '-addext', 'subjectAltName=DNS:api.weather.example,DNS:cdn.weather.example',
      '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' }); }
    catch { t.skip('openssl is not available'); return; }
    const [key, cert] = await Promise.all([readFile(join(dir, 'key.pem')), readFile(join(dir, 'cert.pem'))]);
    const seen: Array<Record<string, unknown>> = [], hops: Array<Record<string, unknown>> = [];
    const server = createServer({ key, cert }, (request, response) => {
      seen.push({ path: request.url, method: request.method, authorization: request.headers.authorization, cookie: request.headers.cookie, accept: request.headers.accept, encodings: request.headers['accept-encoding'] });
      hops.push({ host: request.headers.host, path: request.url, method: request.method, authorization: request.headers.authorization, key: request.headers['x-api-key'], length: request.headers['content-length'], type: request.headers['content-type'],
        connection: request.headers.connection, expect: request.headers.expect, te: request.headers.te });
      if (request.url === '/moved') { response.writeHead(302, { location: 'https://elsewhere.example/', 'set-cookie': 'a=b' }); response.end(); return; }
      if (request.url === '/to-cdn') { response.writeHead(302, { location: 'https://cdn.weather.example/today' }); response.end(); return; }
      if (request.url === '/see-other') { response.writeHead(303, { location: '/today' }); response.end(); return; }
      if (request.url === '/posted') { response.writeHead(303, { location: 'https://elsewhere.example/' }); response.end(); return; }
      if (request.url === '/to-port') { response.writeHead(302, { location: 'https://api.weather.example:8443/today' }); response.end(); return; }
      if (request.url === '/to-ip') { response.writeHead(302, { location: 'https://93.184.216.34/today' }); response.end(); return; }
      if (request.url === '/to-cdn-and-back') { response.writeHead(302, { location: 'https://cdn.weather.example/back' }); response.end(); return; }
      if (request.url === '/back') { response.writeHead(302, { location: 'https://api.weather.example/today' }); response.end(); return; }
      if (request.url === '/huge') { response.writeHead(200); response.end(Buffer.alloc(1024 * 1024 + 10, 97)); return; }
      if (request.url === '/gzip') { response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }); response.end(gzipSync('晴，21 度')); return; }
      if (request.url === '/br') { response.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'br' }); response.end(brotliCompressSync('多云')); return; }
      if (request.url === '/bomb') { response.writeHead(200, { 'content-encoding': 'gzip' }); response.end(gzipSync(Buffer.alloc(4 * 1024 * 1024))); return; }
      if (request.url === '/zstd') { response.writeHead(200, { 'content-encoding': 'zstd' }); response.end('x'); return; }
      response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'secret=1' }); response.end('{"temperature":21}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      // Reach the local test server as if it were the approved site: its port and certificate, on a connection of its own that still asks our lookup.
      const testServer = { port, ca: cert };
      // W2-18-UPGRADE-SECRETS-01: the same sealed-store staging used by a version switch feeds the actual HTTPS header.
      // The secret is the installation's (`context().identity.installationId`), not the project's or the plugin id's (batch 109-3).
      const secrets = pluginSecrets(dir), installId = 'i';
      secrets.save(installId, { name: 'weather', header: 'Authorization', value: 'Bearer previous' });
      const changed = secrets.stage!(installId, [{ name: 'weather', header: 'Authorization', value: 'Bearer s3cret' }]); changed.apply();
      const network = hostNetwork({ reach: () => 'all', lookup: lookupTo('127.0.0.1'), allowAddress: () => true, testServer,
        secret: (installation, reference) => secrets.resolve(installation, reference) });
      const ok = await network.request(context(), { url: 'https://api.weather.example/today', headers: { Accept: 'application/json', Cookie: 'x=1', Authorization: 'forged' }, secretRefs: ['weather'] }, { ...approved, secretRefs: ['weather'] });
      assert.deepEqual(undated(ok), { status: 200, headers: { 'content-type': 'application/json' }, body: '{"temperature":21}' }, 'no cookies come back');
      assert.deepEqual(seen[0], { path: '/today', method: 'GET', authorization: 'Bearer s3cret', cookie: undefined, accept: 'application/json', encodings: 'gzip, br' }, 'the saved secret replaces what the plugin wrote; cookies never leave');
      // A redirect to a domain the person did not approve is not followed: it comes back as it is (A-54, S-10).
      assert.deepEqual(undated(await network.request(context(), { url: 'https://api.weather.example/moved' }, approved)), { status: 302, headers: { location: 'https://elsewhere.example/' }, body: '' });
      assert.equal(seen.length, 2, 'nothing was sent to the unapproved domain');
      await assert.rejects(network.request(context(), { url: 'https://api.weather.example/huge' }, approved), /超过 1MB/);
      // The same connection path refuses a private address when the address policy is the real one.
      const strict = hostNetwork({ reach: () => 'all', lookup: lookupTo('127.0.0.1'), testServer });
      await assert.rejects(strict.request(context(), { url: 'https://api.weather.example/today' }, approved), /不能访问本机或内网地址/);
      assert.equal(seen.length, 3, 'nothing reached the server for the refused request');
      for (const phase of ['secret', 'dns'] as const) {
        const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let allowed = true;
        const guarded = hostNetwork({ reach: () => 'all', allowAddress: () => true, testServer,
          secret: async () => { if (phase === 'secret') { entered.resolve(); await release.promise; } return { header: 'Authorization', value: 'Bearer s3cret' }; },
          lookup: (_host, callback) => { entered.resolve(); void release.promise.then(() => callback(null, [{ address: '127.0.0.1', family: 4 }])); } });
        const pending = guarded.request({ identity: { projectId: 'p', installationId: 'i', pluginId: 'plugin', namespace: 'installed' }, operationId: 'request',
          signal: new AbortController().signal, beforeEffect: async () => { if (!allowed) throw new Error('Original authority revoked'); } },
          { url: 'https://api.weather.example/today', secretRefs: ['weather'] }, { ...approved, secretRefs: ['weather'] });
        // Either way the call's own recheck refuses it, with the call's own error: once the address is known it runs before the connection
        // opens (FI-C-02), not inside the socket's lookup.
        const rejected = assert.rejects(pending, /Original authority revoked/);
        await entered.promise; allowed = false; release.resolve(); await rejected;
        assert.equal(seen.length, 3, `revocation during ${phase} resolution prevents the outgoing request`);
      }
      // A-54: a compressed answer is decoded by the door, which asks for the encodings it decodes whatever the plugin wrote, and is bounded once decoded.
      const zipped = await network.request(context(), { url: 'https://api.weather.example/gzip', headers: { 'Accept-Encoding': 'zstd' } }, approved);
      assert.deepEqual(undated(zipped), { status: 200, headers: { 'content-type': 'text/plain' }, body: '晴，21 度' });
      assert.equal(seen.at(-1)!.encodings, 'gzip, br', "the plugin's own accept-encoding is the host's");
      assert.equal((await network.request(context(), { url: 'https://api.weather.example/br' }, approved)).body, '多云');
      await assert.rejects(network.request(context(), { url: 'https://api.weather.example/bomb' }, approved), /解压后太大（超过 1MB）/, 'a small compressed answer cannot unfold past the limit');
      await assert.rejects(network.request(context(), { url: 'https://api.weather.example/zstd' }, approved), /读不了的压缩格式（zstd）/);
      // S-10 S-15: the headers that say where and how much are the host's. What a plugin writes for them never goes out; the host's own do.
      hops.length = 0;
      assert.equal((await network.request(context(), { url: 'https://api.weather.example/today', method: 'POST', body: '{"q":1}',
        headers: { Host: 'internal.example', 'Content-Length': '999', Connection: 'upgrade', Expect: '100-continue', TE: 'trailers', 'Transfer-Encoding': 'chunked' } }, approved)).status, 200);
      assert.deepEqual(hops.map(hop => [hop.host, hop.length, hop.connection, hop.expect, hop.te]), [[`api.weather.example:${port}`, '7', 'close', undefined, undefined]]);
      // A redirect to another approved domain is followed, the saved secret left behind with the origin it was saved for.
      hops.length = 0;
      const both = { domains: ['api.weather.example', 'cdn.weather.example'], secretRefs: ['weather'] };
      assert.equal((await network.request(context(), { url: 'https://api.weather.example/to-cdn' }, both)).status, 200);
      assert.deepEqual(hops.map(hop => [hop.host, hop.path, hop.authorization]), [[`api.weather.example:${port}`, '/to-cdn', 'Bearer s3cret'], [`cdn.weather.example:${port}`, '/today', undefined]]);
      // A 303 turns a POST into a GET and leaves the body and its headers behind.
      hops.length = 0;
      assert.equal((await network.request(context(), { url: 'https://api.weather.example/see-other', method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"q":1}' }, approved)).status, 200);
      assert.deepEqual(hops.map(hop => [hop.method, hop.path, hop.length, hop.type]), [['POST', '/see-other', '7', 'application/json'], ['GET', '/today', undefined, undefined]]);
      // A write the site took before redirecting to a domain nobody approved: the plugin gets that 303 itself, sent once, so it knows the write was taken.
      hops.length = 0;
      assert.deepEqual(undated(await network.request(context(), { url: 'https://api.weather.example/posted', method: 'POST', body: '{}' }, approved)), { status: 303, headers: { location: 'https://elsewhere.example/' }, body: '' });
      assert.deepEqual(hops.map(hop => [hop.method, hop.path]), [['POST', '/posted']]);
      // Every hop meets the first request's rules: an address is not followed. An approved name on another port is (A-54), as another
      // origin: the saved secret stays behind.
      hops.length = 0;
      assert.deepEqual(undated(await network.request(context(), { url: 'https://api.weather.example/to-ip' }, both)), { status: 302, headers: { location: 'https://93.184.216.34/today' }, body: '' });
      assert.deepEqual(hops.map(hop => hop.path), ['/to-ip'], 'the redirect to an address was not followed');
      hops.length = 0;
      assert.equal((await network.request(context(), { url: 'https://api.weather.example/to-port' }, both)).status, 200);
      assert.deepEqual(hops.map(hop => [hop.path, hop.authorization]), [['/to-port', 'Bearer s3cret'], ['/today', undefined]], 'followed to the other port without the secret');
      // A secret saved for a header of the plugin's own naming is left behind on another origin too, and not added back on the way back.
      secrets.save(installId, { name: 'keyed', header: 'X-Api-Key', value: 'key-1' });
      hops.length = 0;
      assert.equal((await network.request(context(), { url: 'https://api.weather.example/to-cdn-and-back', secretRefs: ['keyed'] }, { ...both, secretRefs: ['keyed'] })).status, 200);
      assert.deepEqual(hops.map(hop => [hop.host, hop.path, hop.key]), [[`api.weather.example:${port}`, '/to-cdn-and-back', 'key-1'], [`cdn.weather.example:${port}`, '/back', undefined], [`api.weather.example:${port}`, '/today', undefined]]);
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('an installation\'s saved secrets: listed without values, one installation cannot read another\'s, the host\'s headers are off limits, uninstall forgets them', async () => {
  const values = new Map<string, string>();
  const sealed = { put: (ref: string, value: string) => { values.set(ref, value); }, get: (ref: string) => values.get(ref) ?? null, delete: (ref: string) => { values.delete(ref); } } as never;
  const secrets = pluginSecrets(undefined, sealed);
  // Two installations, keyed by install id rather than by project or plugin id (batch 109-3).
  const a = 'install-a', b = 'install-b';
  secrets.save(a, { name: 'weather', header: 'X-Api-Key', value: 'k-123' });
  assert.deepEqual(secrets.list(a), [{ name: 'weather', header: 'X-Api-Key' }]);
  assert.deepEqual(await secrets.resolve(a, 'weather'), { header: 'X-Api-Key', value: 'k-123' });
  assert.equal(await secrets.resolve(b, 'weather'), null, 'another installation naming the same secret gets nothing');
  assert.throws(() => secrets.save('../x', { name: 'x', header: 'X-Api-Key', value: 'v' }), /安装编号无效/);
  assert.throws(() => secrets.save(a, { name: 'x', header: 'Cookie', value: 'v' }), /不能用来放密钥/);
  assert.throws(() => secrets.save(a, { name: 'x', header: 'Authorization', value: 'a\r\nHost: evil' }), /不能换行/);
  assert.ok([...values.keys()].every(key => key.startsWith('plugin-secret')), 'names, headers and values all stay in the sealed store');
  secrets.remove(a);
  assert.deepEqual(secrets.list(a), []); assert.equal(values.size, 0);
});

// W2-18-UPGRADE-SECRETS-01: prevalidation and selective restoration never erase a later direct edit.
test('staged secret values reject malformed batches before writing and restore only their own keys', async () => {
  const values = new Map<string, string>();
  const sealed = { put: (ref: string, value: string) => { values.set(ref, value); }, get: (ref: string) => values.get(ref) ?? null, delete: (ref: string) => { values.delete(ref); } } as never;
  const secrets = pluginSecrets(undefined, sealed), id = 'install';
  secrets.save(id, { name: 'original', header: 'Authorization', value: 'old' });
  assert.throws(() => secrets.stage!(id, [{ name: 'original', header: 'Authorization', value: 'new' }, { name: 'bad', header: 'Cookie', value: 'bad' }]), /不能用来放密钥/);
  assert.deepEqual(await secrets.resolve(id, 'original'), { header: 'Authorization', value: 'old' });
  const attempt = secrets.stage!(id, [{ name: 'original', header: 'Authorization', value: 'new' }, { name: 'extra', header: 'X-Api-Key', value: 'temporary' }]); attempt.apply();
  secrets.save(id, { name: 'original', header: 'X-Later', value: 'later user edit' }); attempt.restore();
  assert.deepEqual(await secrets.resolve(id, 'original'), { header: 'X-Later', value: 'later user edit' }); assert.equal(await secrets.resolve(id, 'extra'), null);
});
