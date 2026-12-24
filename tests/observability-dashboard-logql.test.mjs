import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  dashboardResource,
  renewalLimit,
  validateDashboardQueries,
  validateLogqlQuery,
} from '../docs/observability/build-ai-gateway-dashboard.mjs'

test('generated dashboard queries extract every label used by filters, keep and unwrap', () => {
  assert.match(renewalLimit, /\| json schema="schema", event="event"/)
  const count = validateDashboardQueries(dashboardResource)
  assert.ok(count > 0)
  assert.doesNotThrow(() => validateLogqlQuery(renewalLimit, 'renewalLimit'))
})

test('build-time LogQL validation rejects a filter whose label was not extracted by | json', () => {
  const missingSchema = [
    '{service="molis-work-ai", env="$env"}',
    '| json event="event", request_id="request_id", attempt_id="attempt_id", billing_hold_id="billing_hold_id", renew_count="renew_count", created_at="created_at", occurred_at="occurred_at"',
    '| __error__="" | schema="1" | event="ai.gateway.hold.renewal_limit"',
  ].join('\n')
  assert.throws(
    () => validateLogqlQuery(missingSchema, 'missing-schema'),
    /LogQL query validation failed \(missing-schema\): label "schema" is used in a filter\/keep\/unwrap but not extracted by the preceding \| json stage/,
  )

  const badDashboard = structuredClone(dashboardResource)
  for (const panel of Object.values(badDashboard.spec.elements)) {
    for (const query of panel.spec.data.spec.queries) {
      if (query.spec.query.spec.expr.includes('ai.gateway.hold.renewal_limit')) {
        query.spec.query.spec.expr = query.spec.query.spec.expr.replace('schema="schema", ', '')
      }
    }
  }
  assert.throws(() => validateDashboardQueries(badDashboard), /label "schema"/)
})

test('README alert LogQL snippets pass the same extraction validation', () => {
  const readme = readFileSync(new URL('../docs/observability/README.md', import.meta.url), 'utf8')
  const blocks = [...readme.matchAll(/```logql\n([\s\S]*?)```/g)].map((match) => match[1])
  assert.ok(blocks.length >= 5, 'expected the five documented alert LogQL snippets')
  for (const [index, block] of blocks.entries()) validateLogqlQuery(block, `README alert block ${index + 1}`)
})
