import assert from 'node:assert/strict';
import test from 'node:test';
import { publicAddress } from '../apps/local-host/src/public-https.js';
import { ADDRESSES_NEVER_PUBLIC, ADDRESSES_PUBLIC } from './fixtures/public-address-policy.js';

// The Host's public-address check (`public-https.ts`), which the connections service sends plugins' requests through.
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
