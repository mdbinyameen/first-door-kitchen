import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('production requires HTTPS, forbids demo data and requires Stripe before connecting to the database', () => {
  const refused = (settings: NodeJS.ProcessEnv, reason: RegExp) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../src/main.ts', import.meta.url))], {
      env: { NODE_ENV: 'production', ...settings }, encoding: 'utf8', timeout: 10_000,
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, reason)
  }
  refused({}, /NEARMADE_BASE_URL/)
  refused({ NEARMADE_BASE_URL: 'http://example.com' }, /HTTPS/)
  refused({ NEARMADE_BASE_URL: 'https://example.com', NEARMADE_DEMO: '1' }, /NEARMADE_DEMO/)
  refused({ NEARMADE_BASE_URL: 'https://example.com' }, /STRIPE_SECRET_KEY/)
})
