import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountManagementActions, matchAccountManagementRoute } from '@molis-ai/molis-work-service-account';

test('S-unified-account-billing WUA-26: the account gateway exposes no billing routes or capabilities', () => {
  for (const path of ['/entitlements/check', '/catalog/features', '/platform/subscriptions', '/tenants/t/seat-assignments']) {
    for (const method of ['GET', 'POST']) {
      assert.equal(matchAccountManagementRoute(method, new URL('http://127.0.0.1/api/account' + path)), null);
    }
  }
  for (const { definition } of accountManagementActions)
    assert.doesNotMatch(definition.capability_id, /entitlement|feature|catalog|subscription|seat|plan/);
  assert.ok(matchAccountManagementRoute('GET', new URL('http://127.0.0.1/api/account/tenants')));
});
