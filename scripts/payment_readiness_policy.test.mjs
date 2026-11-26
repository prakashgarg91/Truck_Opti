import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const webhook = fs.readFileSync('supabase/functions/razorpay-webhook/index.ts', 'utf8')

test('Razorpay webhook verification uses a dedicated webhook secret and fails closed when absent', () => {
  assert.match(webhook, /RAZORPAY_WEBHOOK_SECRET/)
  assert.doesNotMatch(webhook, /const secret = Deno\.env\.get\('RAZORPAY_KEY_SECRET'\)/)
  // Fail-closed contract of the TO-152 S3 rewrite: a missing secret logs the
  // configured-name message and answers 500 { error: 'not_configured' } —
  // never the payment-provider secret name, never a 200.
  assert.match(webhook, /RAZORPAY_WEBHOOK_SECRET is not configured/)
  assert.match(webhook, /error: 'not_configured'/)
})
